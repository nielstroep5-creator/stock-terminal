"""AI Overview backend for Stock Terminal (Google AI Studio / Gemini API).

Uses Google AI Studio's OpenAI-compatible endpoint directly:
  https://generativelanguage.googleapis.com/v1beta/openai/chat/completions
with `Authorization: Bearer <API_KEY>`. Works with a free, unbilled Google AI Studio key
(aistudio.google.com) without touching any Google Cloud billing account.

Your API key stays strictly in `data/ai.json` on this machine (`0600` on Linux/macOS,
git-ignored, never sent back to the browser). Generated overviews are cached locally in
`ai_cache` (`data/terminal.db`) so revisiting a stock is instant and costs zero requests.
"""
import json
import os
import re
import threading
import time

import requests

from . import ai_context, db
from .config import DATA_DIR

PATH = DATA_DIR / "ai.json"

GEMINI_STUDIO_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
GEMINI_STUDIO_CHAT_URL = f"{GEMINI_STUDIO_BASE_URL}/chat/completions"
GEMINI_STUDIO_MODELS_URL = f"{GEMINI_STUDIO_BASE_URL}/models"
GEMINI_STUDIO_DEFAULT_MODEL = "gemini-4-hydrogen"
# Ranked clean text/reasoning models verified on Google AI Studio Free Tier (best first).
GEMINI_STUDIO_MODELS = [
    "gemini-4-hydrogen",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemma-4-31b-it",
    "gemma-4-26b-a4b-it",
]
_CURATED_SET = set(GEMINI_STUDIO_MODELS)

HEALTH_TIMEOUT = 20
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


def _read() -> dict:
    try:
        data = json.loads(PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(data: dict) -> None:
    PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = PATH.with_suffix(f".{os.getpid()}.tmp")
    text = json.dumps(data, indent=2)
    # Create with 0600 from the start on Linux/macOS so the API key is never world-readable.
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
    except Exception:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    tmp.replace(PATH)


def _headers(api_key: str) -> dict:
    return {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }


def _clean_model_id(raw: str) -> str:
    s = (raw or "").strip()
    if s.startswith("models/"):
        s = s[7:]
    return s


def status() -> dict:
    """Safe connection summary for the UI (never exposes the API key)."""
    cfg = _read()
    api_key = (cfg.get("api_key") or "").strip()
    connected = bool(api_key)
    model = _clean_model_id(cfg.get("model") or "") or (GEMINI_STUDIO_DEFAULT_MODEL if connected else "")
    raw_models = cfg.get("models") if isinstance(cfg.get("models"), list) else []
    available = {_clean_model_id(str(m or "")) for m in raw_models if m}
    models = []
    if connected:
        # Keep only the clean ranked models (strips legacy, audio/TTS, image, robotics, and preview clutter).
        models = [m for m in GEMINI_STUDIO_MODELS if not available or m in available] or list(GEMINI_STUDIO_MODELS)
        if model and model not in models:
            models.insert(0, model)

    return {
        "connected": connected,
        "model": model if connected else "",
        "models": models if connected else [],
        "key_last4": api_key[-4:] if len(api_key) >= 4 else ("****" if api_key else ""),
        "checked_at": cfg.get("checked_at") if connected else None,
    }


def _probe(api_key: str, model: str = "") -> tuple[str, list[str]]:
    """Verify a Google AI Studio key against /v1beta/openai/models and return (model, ranked_models)."""
    key = (api_key or "").strip()
    if not key or len(key) < 12 or any(ch.isspace() for ch in key):
        raise AIError("Paste your Google AI Studio API key (free at aistudio.google.com).")

    try:
        r = requests.get(GEMINI_STUDIO_MODELS_URL, headers=_headers(key), timeout=HEALTH_TIMEOUT)
    except requests.Timeout:
        raise AIError("Timed out reaching Google AI Studio. Check your internet connection.")
    except requests.RequestException:
        raise AIError("Could not reach Google AI Studio (generativelanguage.googleapis.com). Check your internet connection.")

    if r.status_code in (400, 401, 403):
        raise AIError("Google AI Studio rejected this API key. Check that you copied the full key from aistudio.google.com.")
    if r.status_code == 429:
        raise AIError("Google AI Studio rate-limited the connection check. Wait a moment and try again.")
    if r.status_code != 200:
        raise AIError(f"Google AI Studio returned HTTP {r.status_code}. Try again in a moment.")

    discovered = set()
    try:
        data = r.json().get("data") or []
        for item in data if isinstance(data, list) else []:
            if isinstance(item, dict):
                mid = _clean_model_id(str(item.get("id") or ""))
                if mid:
                    discovered.add(mid)
    except (ValueError, AttributeError):
        pass

    # Strictly filter to our curated ranked list of verified text/reasoning models present on this account.
    models = [m for m in GEMINI_STUDIO_MODELS if not discovered or m in discovered] or list(GEMINI_STUDIO_MODELS)

    chosen = _clean_model_id(model) or models[0]
    if chosen not in models:
        models.insert(0, chosen)
    return chosen, models


def connect(api_key: str = "", model: str = "", keep_key: bool = False) -> dict:
    """Validate and save a Google AI Studio API key in data/ai.json."""
    key = (api_key or "").strip()
    prev = _read()
    if not key and keep_key:
        key = (prev.get("api_key") or "").strip()
    chosen_model, models = _probe(key, model or (prev.get("model") if keep_key else ""))
    with _lock:
        _write({
            "api_key": key,
            "model": chosen_model,
            "models": models,
            "checked_at": time.time(),
        })
    return status()


def set_model(model: str) -> dict:
    """Switch the active Gemini model."""
    clean = _clean_model_id(model)
    if not clean or len(clean) > 120:
        raise AIError("Choose or enter a valid Gemini model name.")
    with _lock:
        cfg = _read()
        if not (cfg.get("api_key") or "").strip():
            raise AIError("Connect Google AI Studio first.")
        cfg["model"] = clean
        models = list(cfg.get("models") or [])
        if clean not in models:
            models.append(clean)
        cfg["models"] = models
        _write(cfg)
    return status()


def refresh_models() -> dict:
    """Re-query Google AI Studio's /v1beta/openai/models list."""
    cfg = _read()
    key = (cfg.get("api_key") or "").strip()
    if not key:
        raise AIError("Connect Google AI Studio first.")
    _, models = _probe(key, cfg.get("model") or "")
    with _lock:
        cur = _read()
        if not (cur.get("api_key") or "").strip():
            return status()
        cur["models"] = models
        cur["checked_at"] = time.time()
        _write(cur)
    return status()


def disconnect() -> dict:
    """Remove the saved Google AI Studio key from this machine."""
    with _lock:
        try:
            PATH.unlink()
        except OSError:
            pass
    return status()


def chat(
    messages: list[dict],
    model: str = "",
    temperature: float = 0.25,
    max_tokens: int = 8192,
    json_mode: bool = True,
    reasoning_effort: str = "low",
) -> tuple[str, str]:
    """Call Google AI Studio directly at https://generativelanguage.googleapis.com/v1beta/openai/chat/completions."""
    cfg = _read()
    api_key = (cfg.get("api_key") or "").strip()
    if not api_key:
        raise AIError("No Google AI Studio API key is saved yet. Add your free key in Settings -> AI.")
    use_model = _clean_model_id(model or cfg.get("model") or GEMINI_STUDIO_DEFAULT_MODEL)

    # Google's OpenAI-compatible endpoint counts internal thinking tokens + visible output together
    # inside max_tokens, so reasoning models (gemini-4-hydrogen) need generous headroom.
    # reasoning_effort="low" cuts gemini-4-hydrogen overview latency from ~39s down to ~7s.
    payload = {
        "model": use_model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max(int(max_tokens or 0), 8192),
        "stream": False,
    }
    if reasoning_effort and use_model.startswith("gemini-4"):
        payload["reasoning_effort"] = reasoning_effort
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    def _post(body):
        try:
            return requests.post(GEMINI_STUDIO_CHAT_URL, headers=_headers(api_key), json=body, timeout=CHAT_TIMEOUT)
        except requests.Timeout:
            raise AIError("Google AI Studio took too long to reply. Try again in a moment.")
        except requests.RequestException:
            raise AIError("Could not reach Google AI Studio. Check your internet connection.")

    r = _post(payload)
    if r.status_code in (400, 422) and "reasoning_effort" in payload:
        payload = {k: v for k, v in payload.items() if k != "reasoning_effort"}
        r = _post(payload)
    if r.status_code in (400, 422) and "response_format" in payload:
        payload = {k: v for k, v in payload.items() if k != "response_format"}
        r = _post(payload)

    if r.status_code in (401, 403):
        raise AIError("Google AI Studio rejected the saved API key. Update it in Settings -> AI.")
    if r.status_code == 404:
        raise AIError(f"Model '{use_model}' was not found on Google AI Studio. Pick another model in Settings -> AI.")
    if r.status_code == 429:
        raise AIError("Google AI Studio Free Tier is rate-limited right now. Wait a moment and try again.")
    if r.status_code != 200:
        detail = ""
        try:
            j = r.json()
            if isinstance(j, list) and j and isinstance(j[0], dict):
                j = j[0]
            err = j.get("error") if isinstance(j, dict) else None
            detail = str((err.get("message") if isinstance(err, dict) else err) or (j.get("detail") if isinstance(j, dict) else "") or "").strip()
        except ValueError:
            detail = r.text.strip()
        detail = detail[:180]
        raise AIError(f"Google AI Studio returned HTTP {r.status_code}" + (f": {detail}" if detail else "."))

    try:
        data = r.json()
        choices = data.get("choices") or []
        text = ((choices[0] or {}).get("message") or {}).get("content")
        model_used = _clean_model_id(str(data.get("model") or use_model))
    except (ValueError, IndexError, AttributeError, TypeError):
        raise AIError("Google AI Studio returned an unexpected response format.")

    if not isinstance(text, str) or not text.strip():
        raise AIError("Gemini returned an empty reply. Try generating again.")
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
    """Parse structured JSON overview from Gemini output; gracefully fall back to plain text."""
    cleaned = _THINK_RE.sub("", text or "").strip()
    cleaned = _FENCE_RE.sub("", cleaned).strip()

    obj = None
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            obj = parsed
    except ValueError:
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
    """Return cached overview from ai_cache (offline, never contacts Google AI Studio)."""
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
    """Build verified local context, call Google AI Studio, and store in ai_cache."""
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
