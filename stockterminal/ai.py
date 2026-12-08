"""AI Overview backend for Stock Terminal (Google Colab Headless MCP + OpenAI-compatible server).

Supports two connection modes behind one uniform interface — zero Google Cloud billing or paid
Gemini API keys required:

1. **Google Colab Headless API (`provider = "colab_mcp"`)**:
   Uses Google's official hosted Colab MCP endpoint (`https://colaboratory.googleapis.com/mcp`)
   with a personal OAuth refresh token (`https://www.googleapis.com/auth/colaboratory` scope).
   On click, automatically refreshes the OAuth access token and runs
   `create_runtime` -> `execute_code` (`google.colab.ai.generate_text()`) -> `delete_runtime`
   with no open browser tab and no tunnel needed. Works on both a local PC and a 24/7 cloud server.

2. **Colab Tunnel / Local OpenAI-compatible server (`provider = "openai"`)**:
   Talks to the companion Google Colab notebook (`colab/stock_terminal_ai.ipynb`, via Cloudflare
   Tunnel using Ollama on GPU or `google.colab.ai`) or any local Ollama / LM Studio server.

Credentials stay strictly in `data/ai.json` on this machine (`data/` is never committed to git)
and secrets are never sent back to the browser. Generated overviews are cached in `ai_cache`
(`data/terminal.db`) so previously generated stocks load instantaneously.
"""
import base64
import json
import os
import re
import threading
import time
import uuid
from urllib.parse import urlsplit

import requests

from . import ai_context, db
from .config import DATA_DIR

PATH = DATA_DIR / "ai.json"
COLAB_MCP_URL = "https://colaboratory.googleapis.com/mcp"
GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
COLAB_OAUTH_SCOPE = "https://www.googleapis.com/auth/colaboratory"
DEFAULT_CPU_SPEC = {"variant": "VARIANT_CPU", "accelerator": "NONE", "shape": "SHAPE_STANDARD"}
MCP_PROTOCOL_VERSION = "2025-03-26"

HEALTH_TIMEOUT = 20
MCP_RUNTIME_TIMEOUT = 120
CHAT_TIMEOUT = 240
_RESULT_MARKER = "__ST_AI_RESULT__"

_lock = threading.Lock()
_inflight: dict[str, threading.Lock] = {}
_inflight_guard = threading.Lock()
_oauth_cache: dict[tuple[str, str], tuple[str, float]] = {}
_oauth_guard = threading.Lock()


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
    text = json.dumps(data, indent=2)
    # Create with 0600 from the start on Linux/macOS so secrets are never world-readable even briefly.
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    fd = os.open(tmp, flags, 0o600)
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


def _headers(token: str) -> dict:
    h = {"Accept": "application/json", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def _provider_of(cfg: dict) -> str:
    p = (cfg.get("provider") or "").strip().lower()
    if p == "colab_mcp":
        return "colab_mcp"
    return "openai"


def _is_connected(cfg: dict) -> bool:
    if _provider_of(cfg) == "colab_mcp":
        return bool((cfg.get("client_id") or "").strip() and (cfg.get("refresh_token") or "").strip())
    return bool((cfg.get("url") or "").strip())


def status() -> dict:
    """Safe connection summary for the UI (never exposes secrets or refresh/access tokens)."""
    cfg = _read()
    provider = _provider_of(cfg)
    connected = _is_connected(cfg)
    model = (cfg.get("model") or "").strip()
    raw_models = cfg.get("models") if isinstance(cfg.get("models"), list) else []
    models = []
    for m in raw_models:
        s = str(m or "").strip()
        if s and s not in models:
            models.append(s)
    if model and model not in models:
        models.insert(0, model)

    if provider == "colab_mcp":
        secret_tok = (cfg.get("refresh_token") or "").strip()
        url = (cfg.get("url") or COLAB_MCP_URL).strip()
        client_id = (cfg.get("client_id") or "").strip()
        client_hint = f"{client_id[:12]}…{client_id[-8:]}" if len(client_id) > 24 else client_id
    else:
        secret_tok = (cfg.get("token") or "").strip()
        url = (cfg.get("url") or "").strip()
        client_hint = ""

    return {
        "connected": connected,
        "provider": provider if connected else "",
        "url": url if connected else "",
        "model": model,
        "models": models,
        "backend": (cfg.get("backend") or ("colab_mcp" if provider == "colab_mcp" else "")).strip() if connected else "",
        "has_token": bool(secret_tok),
        "token_last4": secret_tok[-4:] if len(secret_tok) >= 4 else ("****" if secret_tok else ""),
        "client_id_hint": client_hint if connected else "",
        "quota_project": (cfg.get("quota_project") or "").strip() if connected else "",
        "checked_at": cfg.get("checked_at") if connected else None,
    }


# ------------------------------------------------------------------ Google Colab Headless API (MCP)
def parse_oauth_json(raw: str) -> dict:
    """Extract OAuth refresh credentials from a pasted JSON blob (google-colab-cli token.json or gcloud ADC)."""
    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        obj = json.loads(raw)
    except ValueError:
        raise AIError("The pasted OAuth credentials are not valid JSON.")
    if not isinstance(obj, dict):
        raise AIError("The pasted OAuth credentials must be a JSON object.")
    # Support nested {"installed": {...}} desktop client wrappers if present alongside refresh_token
    nested = obj.get("installed") if isinstance(obj.get("installed"), dict) else (obj.get("web") if isinstance(obj.get("web"), dict) else {})
    return {
        "client_id": str(obj.get("client_id") or nested.get("client_id") or "").strip(),
        "client_secret": str(obj.get("client_secret") or nested.get("client_secret") or "").strip(),
        "refresh_token": str(obj.get("refresh_token") or "").strip(),
        "quota_project": str(obj.get("quota_project_id") or obj.get("quota_project") or "").strip(),
    }


def _refresh_oauth_token(client_id: str, client_secret: str, refresh_token: str, force: bool = False) -> str:
    """Exchange a Google OAuth refresh token for a short-lived Bearer access token (cached in memory)."""
    if not client_id or not refresh_token:
        raise AIError("Enter your OAuth Client ID and Refresh Token (scope: https://www.googleapis.com/auth/colaboratory).")

    cache_key = (client_id, refresh_token)
    now = time.time()
    if not force:
        with _oauth_guard:
            cached = _oauth_cache.get(cache_key)
            if cached and cached[1] - 60 > now:
                return cached[0]

    form = {
        "client_id": client_id,
        "refresh_token": refresh_token,
        "grant_type": "refresh_token",
    }
    if client_secret:
        form["client_secret"] = client_secret

    try:
        r = requests.post(GOOGLE_OAUTH_TOKEN_URL, data=form, timeout=HEALTH_TIMEOUT)
    except requests.Timeout:
        raise AIError("Timed out refreshing your Google OAuth token. Check your internet connection.")
    except requests.RequestException:
        raise AIError("Could not reach Google's OAuth server (oauth2.googleapis.com). Check your internet connection.")

    try:
        data = r.json()
    except ValueError:
        data = {}

    if r.status_code != 200 or not data.get("access_token"):
        err = str(data.get("error") or "").strip()
        desc = str(data.get("error_description") or "").strip()
        if err == "invalid_grant":
            raise AIError(
                "Google rejected the OAuth refresh token (expired or revoked). "
                f"Generate a fresh token with scope {COLAB_OAUTH_SCOPE}."
            )
        if err == "invalid_client":
            raise AIError("Google rejected this OAuth Client ID or Client Secret. Check both values and try again.")
        detail = ": ".join(x for x in (err, desc) if x)
        raise AIError(f"Google OAuth token refresh failed (HTTP {r.status_code})" + (f": {detail}" if detail else "."))

    access_token = str(data["access_token"]).strip()
    expires_in = int(data.get("expires_in") or 3500)
    with _oauth_guard:
        _oauth_cache[cache_key] = (access_token, now + max(120, expires_in))
    return access_token


def _parse_mcp_body(r: requests.Response) -> dict:
    """Parse an MCP Streamable HTTP response (either application/json or text/event-stream SSE)."""
    ctype = (r.headers.get("content-type") or "").lower()
    if "text/event-stream" in ctype or r.text.lstrip().startswith("event:") or r.text.lstrip().startswith("data:"):
        last_msg = None
        for line in r.text.splitlines():
            s = line.strip()
            if not s.startswith("data:"):
                continue
            payload = s[5:].strip()
            if not payload or payload == "[DONE]":
                continue
            try:
                obj = json.loads(payload)
            except ValueError:
                continue
            if isinstance(obj, dict):
                last_msg = obj
                if "result" in obj or "error" in obj:
                    return obj
        if isinstance(last_msg, dict):
            return last_msg
        raise AIError("Google Colab MCP returned an empty event stream.")
    try:
        obj = r.json()
    except ValueError:
        raise AIError(f"Google Colab MCP returned a non-JSON reply (HTTP {r.status_code}): {r.text.strip()[:160]}")
    if not isinstance(obj, dict):
        raise AIError("Google Colab MCP returned an unexpected response shape.")
    return obj


class _ColabMcpClient:
    """Minimal JSON-RPC 2.0 client for Google's hosted Colab MCP endpoint."""

    def __init__(self, access_token: str, endpoint: str = COLAB_MCP_URL, quota_project: str = ""):
        self.endpoint = endpoint
        self.access_token = access_token
        self.quota_project = (quota_project or "").strip()
        self.session_id = ""
        self._id = 0

    def _next_id(self) -> int:
        self._id += 1
        return self._id

    def _req_headers(self) -> dict:
        h = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {self.access_token}",
        }
        if self.session_id:
            h["Mcp-Session-Id"] = self.session_id
        if self.quota_project:
            h["x-goog-user-project"] = self.quota_project
        return h

    def _rpc(self, method: str, params: dict | None = None, timeout: int = HEALTH_TIMEOUT, notify: bool = False) -> dict:
        body: dict = {"jsonrpc": "2.0", "method": method}
        if not notify:
            body["id"] = self._next_id()
        if params is not None:
            body["params"] = params

        try:
            r = requests.post(self.endpoint, headers=self._req_headers(), json=body, timeout=timeout)
        except requests.Timeout:
            raise AIError(f"Google Colab MCP timed out during {method}. Try again in a moment.")
        except requests.RequestException:
            raise AIError("Could not reach Google Colab MCP (colaboratory.googleapis.com). Check your internet connection.")

        sid = (r.headers.get("Mcp-Session-Id") or r.headers.get("mcp-session-id") or "").strip()
        if sid:
            self.session_id = sid

        if notify and r.status_code in (200, 202, 204):
            return {}

        if r.status_code in (401, 403):
            raise AIError(
                f"Google Colab MCP rejected the OAuth token (HTTP {r.status_code}). "
                f"Make sure your token includes the {COLAB_OAUTH_SCOPE} scope."
            )
        if r.status_code == 429:
            raise AIError("Google Colab MCP is rate-limited right now. Wait a moment and try again.")
        if r.status_code >= 400:
            detail = r.text.strip()[:200]
            try:
                j = r.json()
                err = j.get("error") if isinstance(j, dict) else None
                if isinstance(err, dict):
                    detail = str(err.get("message") or detail).strip()[:200]
            except ValueError:
                pass
            raise AIError(f"Google Colab MCP returned HTTP {r.status_code}" + (f": {detail}" if detail else "."))

        if not r.text.strip():
            return {}
        msg = _parse_mcp_body(r)
        if "error" in msg and msg["error"]:
            err = msg["error"]
            emsg = err.get("message") if isinstance(err, dict) else str(err)
            raise AIError(f"Google Colab MCP error ({method}): {str(emsg)[:200]}")
        return msg.get("result") if isinstance(msg.get("result"), dict) else {}

    def initialize(self) -> None:
        self._rpc(
            "initialize",
            {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "stock-terminal", "version": "1.7.0"},
            },
            timeout=HEALTH_TIMEOUT,
        )
        try:
            self._rpc("notifications/initialized", None, timeout=10, notify=True)
        except AIError:
            pass

    def call_tool(self, name: str, arguments: dict, timeout: int = MCP_RUNTIME_TIMEOUT):
        res = self._rpc("tools/call", {"name": name, "arguments": arguments}, timeout=timeout)
        content = res.get("content") if isinstance(res, dict) else None
        text_parts = []
        for item in content if isinstance(content, list) else []:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                text_parts.append(item["text"])
        raw_text = "\n".join(text_parts).strip()

        if isinstance(res, dict) and res.get("isError"):
            raise AIError(f"Colab {name} failed: {raw_text[:220] or 'unknown error'}")

        if not raw_text:
            return res.get("structuredContent") if isinstance(res, dict) and "structuredContent" in res else {}
        try:
            return json.loads(raw_text)
        except ValueError:
            return raw_text


def _pick_cpu_spec(mcp: _ColabMcpClient) -> dict:
    """Query list_runtime_specs and pick an eligible CPU runtimeSpec (zero GPU CCU burn)."""
    data = mcp.call_tool("list_runtime_specs", {}, timeout=HEALTH_TIMEOUT)
    specs = []
    if isinstance(data, dict):
        specs = data.get("runtimeSpecs") or data.get("specs") or data.get("items") or []
    elif isinstance(data, list):
        specs = data

    candidates = []
    for item in specs if isinstance(specs, list) else []:
        if not isinstance(item, dict):
            continue
        spec = item.get("runtimeSpec") if isinstance(item.get("runtimeSpec"), dict) else item
        eligible = item.get("eligible", True)
        if eligible is False:
            continue
        variant = str(spec.get("variant") or "").upper()
        accel = str(spec.get("accelerator") or "").upper()
        shape = str(spec.get("shape") or "").upper()
        if "CPU" in variant or accel in ("", "NONE", "ACCELERATOR_NONE"):
            clean = {k: v for k, v in spec.items() if k in ("variant", "accelerator", "shape") and v}
            if clean:
                score = 0 if "STANDARD" in shape else 1
                candidates.append((score, clean))
    if candidates:
        candidates.sort(key=lambda x: x[0])
        return candidates[0][1]
    return dict(DEFAULT_CPU_SPEC)


def _colab_mcp_run_code(cfg: dict, code: str) -> tuple[str, str]:
    """Full headless Colab lifecycle: refresh OAuth -> create_runtime -> execute_code -> delete_runtime."""
    access_token = _refresh_oauth_token(
        (cfg.get("client_id") or "").strip(),
        (cfg.get("client_secret") or "").strip(),
        (cfg.get("refresh_token") or "").strip(),
    )
    mcp = _ColabMcpClient(
        access_token,
        endpoint=(cfg.get("url") or COLAB_MCP_URL).strip() or COLAB_MCP_URL,
        quota_project=(cfg.get("quota_project") or "").strip(),
    )
    mcp.initialize()

    spec = cfg.get("runtime_spec") if isinstance(cfg.get("runtime_spec"), dict) and cfg.get("runtime_spec") else dict(DEFAULT_CPU_SPEC)
    req_id = str(uuid.uuid4())
    rt = None
    for attempt in range(2):
        try:
            rt = mcp.call_tool("create_runtime", {"runtime": {"runtimeSpec": spec}, "requestId": req_id}, timeout=MCP_RUNTIME_TIMEOUT)
            break
        except AIError as e:
            if attempt == 0 and ("timed out" in str(e).lower() or "deadline_exceeded" in str(e).lower()):
                continue
            raise

    runtime_name = str(rt.get("name") if isinstance(rt, dict) else "").strip()
    if not runtime_name:
        raise AIError("Google Colab MCP created a runtime without returning its name.")

    try:
        exec_res = mcp.call_tool(
            "execute_code",
            {"runtime": runtime_name, "code": code, "executionId": str(uuid.uuid4())},
            timeout=CHAT_TIMEOUT,
        )
        if isinstance(exec_res, dict):
            err = exec_res.get("executionError")
            if err:
                if isinstance(err, dict):
                    emsg = err.get("evalue") or err.get("message") or err.get("ename") or str(err)
                else:
                    emsg = str(err)
                raise AIError(f"Colab execution error: {str(emsg).strip()[:240]}")
            stdout = str(exec_res.get("stdout") or "")
            result = str(exec_res.get("result") or "")
            return stdout, result
        return str(exec_res or ""), ""
    finally:
        try:
            mcp.call_tool("delete_runtime", {"name": runtime_name, "allowMissing": True}, timeout=30)
        except Exception:
            pass


def _build_colab_ai_code(prompt: str, model: str) -> str:
    """Build a self-contained Python snippet for execute_code that calls google.colab.ai.generate_text()."""
    payload = base64.b64encode(
        json.dumps({"prompt": prompt, "model": model}, ensure_ascii=False).encode("utf-8")
    ).decode("ascii")
    return (
        "import base64, json\n"
        "from google.colab import ai as _ai\n"
        f"_req = json.loads(base64.b64decode({payload!r}).decode('utf-8'))\n"
        "_avail = []\n"
        "try:\n"
        "    _avail = list(_ai.list_models())\n"
        "except Exception:\n"
        "    pass\n"
        "_m = (_req.get('model') or '').strip()\n"
        "if _avail and (not _m or _m == 'auto' or _m not in _avail):\n"
        "    _flash = [x for x in _avail if 'gemini' in x.lower() and 'flash' in x.lower() and 'lite' not in x.lower()]\n"
        "    _any_f = [x for x in _avail if 'flash' in x.lower()]\n"
        "    _m = _flash[-1] if _flash else (_any_f[-1] if _any_f else _avail[0])\n"
        "try:\n"
        "    _text = _ai.generate_text(_req['prompt'], model_name=_m) if _m else _ai.generate_text(_req['prompt'])\n"
        "except TypeError:\n"
        "    _text = _ai.generate_text(_req['prompt'])\n"
        f"print({_RESULT_MARKER!r} + json.dumps({{'model': _m, 'models': _avail, 'text': str(_text)}}, ensure_ascii=False))\n"
    )


def _extract_marker_json(stdout: str, result: str = "") -> dict:
    for blob in (stdout, result):
        for line in reversed((blob or "").splitlines()):
            idx = line.find(_RESULT_MARKER)
            if idx != -1:
                raw = line[idx + len(_RESULT_MARKER) :].strip()
                try:
                    obj = json.loads(raw)
                    if isinstance(obj, dict):
                        return obj
                except ValueError:
                    pass
    raise AIError("Colab finished running but did not return an AI overview payload.")


def _colab_mcp_chat(cfg: dict, messages: list[dict], model: str = "") -> tuple[str, str]:
    use_model = (model or cfg.get("model") or "").strip()
    parts = []
    for m in messages:
        role = str(m.get("role") or "user").upper()
        content = str(m.get("content") or "")
        parts.append(f"{role}:\n{content}")
    prompt = "\n\n".join(parts)

    stdout, result = _colab_mcp_run_code(cfg, _build_colab_ai_code(prompt, use_model))
    out = _extract_marker_json(stdout, result)
    text = str(out.get("text") or "").strip()
    if not text:
        raise AIError("google.colab.ai returned an empty reply. Try generating again.")

    model_used = str(out.get("model") or use_model or "google.colab.ai").strip()
    avail = [str(x).strip() for x in (out.get("models") or []) if str(x).strip()]
    if avail:
        with _lock:
            cur = _read()
            if _provider_of(cur) == "colab_mcp":
                cur["models"] = avail
                if not (cur.get("model") or "").strip() or cur.get("model") == "auto":
                    cur["model"] = model_used
                _write(cur)
    return text, model_used


# ------------------------------------------------------------------ OpenAI-compatible (Colab Tunnel / Ollama)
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


# ------------------------------------------------------------------ Public connect / model / chat API
def connect(
    url: str = "",
    token: str = "",
    model: str = "",
    keep_token: bool = False,
    provider: str = "openai",
    client_id: str = "",
    client_secret: str = "",
    refresh_token: str = "",
    credentials_json: str = "",
    quota_project: str = "",
) -> dict:
    """Validate, test live reachability, and save AI connection config to data/ai.json."""
    prov = (provider or "openai").strip().lower()
    if prov == "colab_mcp":
        parsed = parse_oauth_json(credentials_json) if credentials_json else {}
        prev = _read() if keep_token and _provider_of(_read()) == "colab_mcp" else {}
        cid = (client_id or parsed.get("client_id") or prev.get("client_id") or "").strip()
        csec = (client_secret or parsed.get("client_secret") or prev.get("client_secret") or "").strip()
        rtok = (refresh_token or parsed.get("refresh_token") or prev.get("refresh_token") or "").strip()
        qproj = (quota_project or parsed.get("quota_project") or prev.get("quota_project") or "").strip()
        clean_model = (model or "").strip() or (prev.get("model") or "auto").strip()
        endpoint = COLAB_MCP_URL

        access_token = _refresh_oauth_token(cid, csec, rtok, force=True)
        mcp = _ColabMcpClient(access_token, endpoint=endpoint, quota_project=qproj)
        mcp.initialize()
        cpu_spec = _pick_cpu_spec(mcp)

        models = list(prev.get("models") or [])
        if clean_model and clean_model != "auto" and clean_model not in models:
            models.insert(0, clean_model)

        with _lock:
            _write({
                "provider": "colab_mcp",
                "url": endpoint,
                "client_id": cid,
                "client_secret": csec,
                "refresh_token": rtok,
                "quota_project": qproj,
                "runtime_spec": cpu_spec,
                "model": clean_model,
                "models": models,
                "backend": "colab_mcp",
                "checked_at": time.time(),
            })
        return status()

    clean_url = normalize_url(url)
    clean_model = (model or "").strip()
    clean_token = (token or "").strip()
    if not clean_token and keep_token:
        clean_token = (_read().get("token") or "").strip()

    resolved_model, backend, models = _probe(clean_url, clean_token, clean_model)
    with _lock:
        _write({
            "provider": "openai",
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
        if not _is_connected(cfg):
            raise AIError("Connect an AI server first.")
        cfg["model"] = clean
        models = list(cfg.get("models") or [])
        if clean != "auto" and clean not in models:
            models.append(clean)
        cfg["models"] = models
        _write(cfg)
    return status()


def refresh_models() -> dict:
    """Re-query available models on the connected AI server (or Colab Headless MCP runtime)."""
    cfg = _read()
    if not _is_connected(cfg):
        raise AIError("Connect an AI server first.")

    if _provider_of(cfg) == "colab_mcp":
        code = (
            "import json\n"
            "from google.colab import ai as _ai\n"
            "_avail = list(_ai.list_models())\n"
            f"print({_RESULT_MARKER!r} + json.dumps({{'models': _avail}}, ensure_ascii=False))\n"
        )
        stdout, result = _colab_mcp_run_code(cfg, code)
        out = _extract_marker_json(stdout, result)
        models = [str(x).strip() for x in (out.get("models") or []) if str(x).strip()]
        with _lock:
            cur = _read()
            if _provider_of(cur) != "colab_mcp":
                return status()
            cur["models"] = models
            active = (cur.get("model") or "").strip()
            if models and (not active or active == "auto" or active not in models):
                flash = [x for x in models if "gemini" in x.lower() and "flash" in x.lower() and "lite" not in x.lower()]
                cur["model"] = flash[-1] if flash else models[0]
            cur["checked_at"] = time.time()
            _write(cur)
        return status()

    url = (cfg.get("url") or "").strip()
    token = (cfg.get("token") or "").strip()
    detected_model, backend, models = _probe(url, token, "")
    with _lock:
        cfg = _read()
        if not _is_connected(cfg):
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
    with _oauth_guard:
        _oauth_cache.clear()
    return status()


def chat(messages: list[dict], model: str = "", temperature: float = 0.25, max_tokens: int = 1100, json_mode: bool = True) -> tuple[str, str]:
    """Generate a completion using the configured provider (Colab Headless MCP or OpenAI-compatible)."""
    cfg = _read()
    if not _is_connected(cfg):
        raise AIError("No AI server is connected yet. Connect Google Colab in Settings -> AI.")

    if _provider_of(cfg) == "colab_mcp":
        return _colab_mcp_chat(cfg, messages, model=model)

    url = (cfg.get("url") or "").strip()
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
    """Return cached overview from ai_cache (offline, never contacts Colab)."""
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
    """Build verified local context, call the configured Colab/AI provider, and store in ai_cache."""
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
