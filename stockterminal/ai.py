"""AI Overview backend for Stock Terminal (Google Colab / OpenAI-compatible server).

Designed first and foremost for the companion Google Colab notebook (`colab/stock_terminal_ai.ipynb`),
which exposes an authenticated OpenAI-compatible `/v1/chat/completions` endpoint over a Cloudflare
Tunnel using your Google Colab CCUs (Ollama on GPU) or `google.colab.ai` — with zero Google Cloud
billing or Gemini API keys required. Also works with local Ollama or LM Studio.

Connection details (URL, model, and optional access token) stay in `data/ai.json` on this PC only
(`data/` is never committed to git) and the access token is never sent back to the browser.
Generated overviews are cached in `ai_cache` (in `data/terminal.db`) so previously generated
stocks load instantly even when Colab is turned off.
"""
import json
import os
import re
import threading
import time
from urllib.parse import urlsplit

import requests

from . import ai_context, db
from .config import DATA_DIR

PATH = DATA_DIR / "ai.json"
HEALTH_TIMEOUT = 15
CHAT_TIMEOUT = 240
_lock = threading.Lock()
_inflight: dict[str, threading.Lock] = {}
_inflight_guard = threading.Lock()


class AIError(Exception):
    """A plain-English error message safe to display directly in the UI."""


SYSTEM_PROMPT = """You are a concise, objective equity research analyst inside Stock Terminal.
Summarize the stock using ONLY the verified financial data provided in the JSON packet.

Strict rules:
- NEVER invent, estimate, or recall prices, multiples, revenue, margins, dates, or news not present in the packet.
- If a metric or SEC financial history is missing, acknowledge the gap briefly rather than guessing.
- Keep language crisp, plain English, and investor-focused (no hype, no exclamation marks, no buy/sell advice).
- Cite concrete numbers from the packet (revenue, growth, margins, multiples, cash vs debt, analyst target) whenever relevant.

Respond with a single valid JSON object matching this exact schema (no extra keys, no markdown around the JSON):
{
  "headline": "One crisp sentence capturing the company's current business quality and valuation setup.",
  "snapshot": "2-3 sentences on the business model, multi-year growth trajectory, profitability, and balance sheet.",
  "valuation": "2-3 sentences putting current multiples (P/E, EV/EBITDA, P/FCF, etc.) in context of growth, margins, and analyst price targets.",
  "strengths": ["2 to 4 short, specific strengths backed by numbers from the packet"],
  "risks": ["2 to 4 short, specific risks or watch items backed by numbers or data notes"],
  "catalysts": ["2 to 3 recent news developments or near-term watch items from recent_news / earnings"]
}"""


def normalize_url(value) -> str:
    """Validate and normalize an http(s) AI server base URL (strips trailing slash or /v1/...)."""
    if not isinstance(value, str):
        raise AIError("Enter the Server URL printed by your Colab notebook (for example https://example.trycloudflare.com).")
    s = value.strip().rstrip("/")
    if not s or len(s) > 300 or any(ch.isspace() for ch in s):
        raise AIError("Enter a valid http:// or https:// Server URL with no spaces.")
    for suffix in ("/v1/chat/completions", "/v1/models", "/v1", "/health"):
        if s.lower().endswith(suffix):
            s = s[: -len(suffix)].rstrip("/")
            break
    try:
        u = urlsplit(s)
    except ValueError:
        raise AIError("That does not look like a valid http:// or https:// URL.")
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise AIError("Enter a clean http:// or https:// address (for example https://example.trycloudflare.com).")
    return s


def _read() -> dict:
    try:
        data = json.loads(PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(data: dict) -> None:
    PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = PATH.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    tmp.replace(PATH)


def _headers(token: str) -> dict:
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def status() -> dict:
    """Safe connection summary for the UI (never exposes the access token)."""
    cfg = _read()
    url = (cfg.get("url") or "").strip()
    token = (cfg.get("token") or "").strip()
    model = (cfg.get("model") or "").strip()
    raw_models = cfg.get("models") if isinstance(cfg.get("models"), list) else []
    models = []
    for m in raw_models:
        s = str(m or "").strip()
        if s and s not in models:
            models.append(s)
    if model and model not in models:
        models.insert(0, model)
    return {
        "connected": bool(url),
        "url": url,
        "model": model,
        "models": models,
        "backend": (cfg.get("backend") or "").strip(),
        "has_token": bool(token),
        "token_last4": token[-4:] if len(token) >= 4 else ("****" if token else ""),
        "checked_at": cfg.get("checked_at"),
    }


def _fetch_models(url: str, token: str) -> list[str]:
    """Query GET {url}/v1/models (OpenAI standard). Returns [] if unsupported or unreachable."""
    try:
        r = requests.get(f"{url}/v1/models", headers=_headers(token), timeout=HEALTH_TIMEOUT)
    except requests.RequestException:
        return []
    if r.status_code != 200:
        return []
    try:
        data = r.json().get("data") or []
    except (ValueError, AttributeError):
        return []
    out = []
    for item in data if isinstance(data, list) else []:
        if isinstance(item, dict):
            mid = str(item.get("id") or "").strip()
            if mid and mid not in out:
                out.append(mid)
    return out


def _probe(url: str, token: str, model: str) -> tuple[str, str, list[str]]:
    """Verify reachability and auth via /health (Colab bridge) or /v1/models (Ollama / OpenAI-compatible).
    Returns (resolved_model, backend, available_models)."""
    hdrs = _headers(token)
    backend = ""
    detected_model = ""

    # 1. Try Stock Terminal Colab bridge /health first
    try:
        r = requests.get(f"{url}/health", headers=hdrs, timeout=HEALTH_TIMEOUT)
    except requests.Timeout:
        raise AIError("The AI server timed out. Make sure your Colab notebook is running and not asleep.")
    except requests.RequestException:
        raise AIError("Could not reach the AI server. If you use Google Colab, check that the notebook is running and paste the current tunnel URL.")

    if r.status_code in (401, 403):
        raise AIError("The AI server rejected this access token. Copy the Access Token printed by your Colab notebook.")

    if r.status_code == 200:
        try:
            body = r.json()
        except ValueError:
            body = {}
        if isinstance(body, dict) and body.get("ok"):
            backend = str(body.get("backend") or "colab").strip()
            detected_model = str(body.get("model") or "").strip()
            models = _fetch_models(url, token)
            chosen = model or detected_model or (models[0] if models else "")
            if chosen and chosen not in models:
                models.insert(0, chosen)
            return (chosen, backend, models)

    # 2. Fallback: standard OpenAI-compatible /v1/models (works with local Ollama, LM Studio, vLLM, etc.)
    try:
        r2 = requests.get(f"{url}/v1/models", headers=hdrs, timeout=HEALTH_TIMEOUT)
    except requests.Timeout:
        raise AIError("The AI server timed out while checking available models.")
    except requests.RequestException:
        raise AIError("Could not reach the AI server. Check the URL and make sure the server is running.")

    if r2.status_code in (401, 403):
        raise AIError("The AI server rejected this access token.")
    if r2.status_code != 200:
        raise AIError(f"The AI server answered with HTTP {r2.status_code}. Check that the Colab bridge cell and tunnel are both running.")

    models = []
    try:
        data = r2.json().get("data") or []
        for item in data if isinstance(data, list) else []:
            if isinstance(item, dict):
                mid = str(item.get("id") or "").strip()
                if mid and mid not in models:
                    models.append(mid)
    except (ValueError, AttributeError):
        pass
    chosen = model or (models[0] if models else "")
    if chosen and chosen not in models:
        models.insert(0, chosen)
    return (chosen, backend or "openai-compatible", models)


def connect(url: str, token: str = "", model: str = "", keep_token: bool = False) -> dict:
    """Validate, test live reachability, fetch available models, and save connection config to data/ai.json."""
    clean_url = normalize_url(url)
    clean_model = (model or "").strip()
    clean_token = (token or "").strip()
    if not clean_token and keep_token:
        clean_token = (_read().get("token") or "").strip()

    resolved_model, backend, models = _probe(clean_url, clean_token, clean_model)
    with _lock:
        _write({
            "url": clean_url,
            "token": clean_token,
            "model": resolved_model,
            "models": models,
            "backend": backend,
            "checked_at": time.time(),
        })
    return status()


def set_model(model: str) -> dict:
    """Switch the active model for the currently connected AI server."""
    clean = (model or "").strip()
    if not clean or len(clean) > 120:
        raise AIError("Choose or enter a valid model name.")
    with _lock:
        cfg = _read()
        if not (cfg.get("url") or "").strip():
            raise AIError("Connect an AI server first.")
        cfg["model"] = clean
        models = list(cfg.get("models") or [])
        if clean not in models:
            models.append(clean)
        cfg["models"] = models
        _write(cfg)
    return status()


def refresh_models() -> dict:
    """Re-query GET /v1/models on the connected AI server and update the available model list."""
    cfg = _read()
    url = (cfg.get("url") or "").strip()
    if not url:
        raise AIError("Connect an AI server first.")
    token = (cfg.get("token") or "").strip()
    detected_model, backend, models = _probe(url, token, "")
    with _lock:
        cfg = _read()
        if not (cfg.get("url") or "").strip():
            raise AIError("Connect an AI server first.")
        cur = (cfg.get("model") or "").strip()
        if not cur or (models and cur not in models):
            cfg["model"] = detected_model
        cfg["models"] = models
        if backend:
            cfg["backend"] = backend
        cfg["checked_at"] = time.time()
        _write(cfg)
    return status()


def disconnect() -> dict:
    """Remove saved AI server configuration from this PC."""
    with _lock:
        try:
            PATH.unlink()
        except OSError:
            pass
    return status()


def chat(messages: list[dict], model: str = "", temperature: float = 0.25, max_tokens: int = 1100, json_mode: bool = True) -> tuple[str, str]:
    """Call POST {url}/v1/chat/completions on the configured AI server. Returns (text, model_used)."""
    cfg = _read()
    url = (cfg.get("url") or "").strip()
    if not url:
        raise AIError("No AI server is connected yet. Connect your Google Colab server in Settings -> AI.")
    token = (cfg.get("token") or "").strip()
    use_model = (model or cfg.get("model") or "").strip()

    payload = {
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    if use_model:
        payload["model"] = use_model
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    def _post(body):
        try:
            return requests.post(f"{url}/v1/chat/completions", headers=_headers(token), json=body, timeout=CHAT_TIMEOUT)
        except requests.Timeout:
            raise AIError("The AI server took too long to reply. If Colab just loaded a large model, try again in a moment.")
        except requests.RequestException:
            raise AIError("Could not reach your AI server. Make sure your Google Colab notebook and tunnel are running.")

    r = _post(payload)
    # Some OpenAI-compatible servers or models reject response_format: json_object; retry cleanly without it.
    if r.status_code in (400, 422) and "response_format" in payload:
        payload_plain = {k: v for k, v in payload.items() if k != "response_format"}
        r = _post(payload_plain)

    if r.status_code in (401, 403):
        raise AIError("The AI server rejected the saved access token. Update it in Settings -> AI.")
    if r.status_code == 404:
        raise AIError("The AI server endpoint was not found (404). Make sure you pasted the Colab tunnel URL and the server cell is running.")
    if r.status_code == 429:
        raise AIError("The AI model is rate-limited right now. Wait a moment and try again.")
    if r.status_code != 200:
        detail = ""
        try:
            j = r.json()
            detail = str(j.get("detail") or (j.get("error") or {}).get("message") or "").strip()
        except ValueError:
            detail = r.text.strip()
        detail = detail[:180]
        raise AIError(f"The AI server returned HTTP {r.status_code}" + (f": {detail}" if detail else "."))

    try:
        data = r.json()
        choices = data.get("choices") or []
        text = ((choices[0] or {}).get("message") or {}).get("content")
        model_used = str(data.get("model") or use_model or "colab-ai").strip()
    except (ValueError, IndexError, AttributeError, TypeError):
        raise AIError("The AI server returned an unexpected response format.")

    if not isinstance(text, str) or not text.strip():
        raise AIError("The AI model returned an empty reply. Try generating again.")
    return text.strip(), model_used


_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _clean_bullets(items) -> list[str]:
    if not isinstance(items, list):
        return []
    out = []
    for x in items:
        s = str(x or "").strip()
        if s:
            out.append(s[:400])
        if len(out) >= 5:
            break
    return out


def parse_overview(text: str) -> dict:
    """Parse structured JSON overview from model output; gracefully fall back to plain text."""
    cleaned = _THINK_RE.sub("", text or "").strip()
    cleaned = _FENCE_RE.sub("", cleaned).strip()

    obj = None
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            obj = parsed
    except ValueError:
        # Try extracting the outermost JSON object if the model added prose before/after it.
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(cleaned[start : end + 1])
                if isinstance(parsed, dict):
                    obj = parsed
            except ValueError:
                obj = None

    if obj and any(obj.get(k) for k in ("headline", "snapshot", "valuation", "strengths", "risks", "catalysts")):
        return {
            "headline": str(obj.get("headline") or "").strip()[:500],
            "snapshot": str(obj.get("snapshot") or "").strip()[:1800],
            "valuation": str(obj.get("valuation") or "").strip()[:1800],
            "strengths": _clean_bullets(obj.get("strengths")),
            "risks": _clean_bullets(obj.get("risks")),
            "catalysts": _clean_bullets(obj.get("catalysts")),
            "raw": False,
        }

    return {
        "headline": "",
        "snapshot": cleaned[:3500],
        "valuation": "",
        "strengths": [],
        "risks": [],
        "catalysts": [],
        "raw": True,
    }


def _ticker_lock(ticker: str) -> threading.Lock:
    with _inflight_guard:
        lk = _inflight.get(ticker)
        if lk is None:
            lk = threading.Lock()
            _inflight[ticker] = lk
        return lk


def get_overview(ticker: str, conn=None) -> dict:
    """Return cached overview from ai_cache (offline, never contacts the AI server)."""
    t = (ticker or "").strip().upper()
    st = status()
    if not t:
        return {"ticker": t, "connected": st["connected"], "cached": False, "overview": None}

    own_conn = conn is None
    conn = conn or db.connect()
    try:
        row = conn.execute(
            "SELECT model, data_hash, content, created_at FROM ai_cache WHERE ticker=? AND kind='overview'",
            (t,),
        ).fetchone()
        if not row:
            return {
                "ticker": t,
                "connected": st["connected"],
                "cached": False,
                "model": st["model"],
                "overview": None,
                "created_at": None,
                "data_changed": False,
            }
        model, saved_hash, content_json, created_at = row
        try:
            overview = json.loads(content_json)
        except ValueError:
            overview = None
        ctx = ai_context.build(conn, t)
        return {
            "ticker": t,
            "connected": st["connected"],
            "cached": overview is not None,
            "model": model,
            "overview": overview,
            "created_at": created_at,
            "data_changed": bool(saved_hash and ctx["data_hash"] and saved_hash != ctx["data_hash"]),
        }
    finally:
        if own_conn:
            conn.close()


def generate_overview(ticker: str, conn=None) -> dict:
    """Build verified local context, call the configured Colab/AI server, and store in ai_cache."""
    t = (ticker or "").strip().upper()
    if not t:
        raise AIError("Give a valid stock ticker.")

    lk = _ticker_lock(t)
    with lk:
        own_conn = conn is None
        conn = conn or db.connect()
        try:
            ctx = ai_context.build(conn, t)
            if not ctx["has_data"]:
                raise AIError(f"{t} is not loaded in your database yet.")

            user_prompt = (
                f"Generate a grounded AI overview for {t} using ONLY the verified Stock Terminal data below.\n\n"
                f"```json\n{ctx['prompt_text']}\n```"
            )
            text, model_used = chat(
                [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
                json_mode=True,
            )
            overview = parse_overview(text)
            now = time.time()
            conn.execute(
                "INSERT OR REPLACE INTO ai_cache (ticker, kind, model, data_hash, content, created_at) "
                "VALUES (?, 'overview', ?, ?, ?, ?)",
                (t, model_used, ctx["data_hash"], json.dumps(overview, ensure_ascii=False), now),
            )
            conn.commit()
            return {
                "ticker": t,
                "connected": True,
                "cached": True,
                "model": model_used,
                "overview": overview,
                "created_at": now,
                "data_changed": False,
            }
        finally:
            if own_conn:
                conn.close()
