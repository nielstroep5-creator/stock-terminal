"""AI Overview backend for Stock Terminal.

Supports three clean provider modes behind one uniform interface — all without touching a paid
Google Cloud billing account:

1. **Google AI Studio Free Tier (`provider = "gemini_studio"`, default)**:
   Routes directly to Google's OpenAI-compatible chat completions URL
   (`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`) with
   `Authorization: Bearer <API_KEY>`. Defaults to `gemini-3.8-flash` with `gemini-4-hydrogen`
   and `gemini-3.5-flash` selectable in Settings. Works with an unbilled $0 AI Studio Free Tier key.

2. **Google Colab Headless MCP — GPU + Ollama (`provider = "colab_mcp"`)**:
   Uses Google's official hosted Colab MCP endpoint (`https://colaboratory.googleapis.com/mcp`)
   with local Application Default Credentials (ADC) or an OAuth refresh token saved in `data/ai.json`,
   always sending both `Authorization: Bearer <token>` and `x-goog-user-project: <PROJECT_ID>`.
   Reuses a warm T4/L4 GPU runtime across requests (running Ollama locally inside the runtime),
   tracks live runtime status (`stopped` / `warming` / `running`), and enforces strict CCU protection
   via an automatic inactivity teardown timer (`delete_runtime`), manual stop (`stop_runtime()`),
   and automatic `atexit` / server-shutdown cleanup.

3. **Colab Notebook Tunnel / Local OpenAI-compatible (`provider = "openai"`)**:
   Talks to the companion Google Colab notebook (`colab/stock_terminal_ai.ipynb` over Cloudflare
   Tunnel for interactive `google.colab.ai` or GPU Ollama) or local Ollama / LM Studio.

Secrets stay strictly in `data/ai.json` (`0600` on Linux/macOS, git-ignored, never sent to the
browser). Generated overviews are cached locally in `ai_cache` (`data/terminal.db`).
"""
import atexit
import base64
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import requests

from . import ai_context, db
from .config import DATA_DIR

PATH = DATA_DIR / "ai.json"

# Google AI Studio (OpenAI-compatible endpoint — full URL, never append /v1/chat/completions)
GEMINI_STUDIO_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
GEMINI_STUDIO_CHAT_URL = f"{GEMINI_STUDIO_BASE_URL}/chat/completions"
GEMINI_STUDIO_MODELS_URL = f"{GEMINI_STUDIO_BASE_URL}/models"
GEMINI_STUDIO_DEFAULT_MODEL = "gemini-3.8-flash"
GEMINI_STUDIO_MODELS = ["gemini-3.8-flash", "gemini-4-hydrogen", "gemini-3.5-flash"]

# Google Colab Headless MCP (GPU + Ollama)
COLAB_MCP_URL = "https://colaboratory.googleapis.com/mcp"
GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
COLAB_OAUTH_SCOPES = [
    "https://www.googleapis.com/auth/colaboratory",
    "https://www.googleapis.com/auth/cloud-platform",
]
COLAB_GPU_CHOICES = ("T4", "L4")
COLAB_DEFAULT_GPU = "T4"
COLAB_DEFAULT_IDLE_MINUTES = 15
COLAB_GPU_DEFAULT_MODELS = {
    "T4": "gemma4:12b",
    "L4": "qwen3.8:27b",
}
COLAB_OLLAMA_MODELS = ["gemma4:12b", "qwen3.5:9b", "qwen3.8:27b", "gemma4:26b"]
DEFAULT_GPU_SPECS = {
    "T4": {"variant": "VARIANT_GPU", "accelerator": "T4", "shape": "SHAPE_STANDARD"},
    "L4": {"variant": "VARIANT_GPU", "accelerator": "L4", "shape": "SHAPE_STANDARD"},
}
MCP_PROTOCOL_VERSION = "2025-03-26"

HEALTH_TIMEOUT = 20
MCP_RUNTIME_TIMEOUT = 150
MCP_EXEC_TIMEOUT = 300
CHAT_TIMEOUT = 240
_RESULT_MARKER = "__ST_AI_RESULT__"

_lock = threading.Lock()
_inflight: dict[str, threading.Lock] = {}
_inflight_guard = threading.Lock()
_oauth_cache: dict[tuple[str, str], tuple[str, float]] = {}
_oauth_guard = threading.Lock()

# Live state for a warm Colab Headless MCP GPU runtime (for reuse + strict idle/shutdown teardown)
_mcp_lock = threading.Lock()
_mcp_state: dict = {
    "state": "stopped",          # stopped | warming | running
    "runtime_name": "",
    "gpu": "",
    "requested_gpu": "",
    "ollama_ready": False,
    "pulled_models": set(),
    "model_loaded": "",
    "started_at": None,
    "last_used_at": None,
    "idle_minutes": COLAB_DEFAULT_IDLE_MINUTES,
    "error": "",
    "timer": None,
}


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
    """Validate and normalize an http(s) OpenAI-compatible server base URL."""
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
    if p in ("gemini_studio", "colab_mcp", "openai"):
        return p
    return "openai"


def _adc_path() -> Path:
    env = (os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "").strip()
    if env:
        return Path(env)
    if os.name == "nt":
        appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(appdata) / "gcloud" / "application_default_credentials.json"
    return Path.home() / ".config" / "gcloud" / "application_default_credentials.json"


def _is_connected(cfg: dict) -> bool:
    p = _provider_of(cfg)
    if p == "gemini_studio":
        return bool((cfg.get("api_key") or "").strip())
    if p == "colab_mcp":
        has_oauth = bool((cfg.get("client_id") or "").strip() and (cfg.get("refresh_token") or "").strip())
        has_adc = bool(cfg.get("use_adc"))
        return bool((has_oauth or has_adc) and (cfg.get("quota_project") or "").strip())
    return bool((cfg.get("url") or "").strip())


def runtime_status() -> dict:
    """Safe snapshot of the live Colab Headless MCP GPU runtime (for Settings and AI card)."""
    with _mcp_lock:
        st = _mcp_state["state"]
        last = _mcp_state["last_used_at"]
        idle_m = int(_mcp_state["idle_minutes"] or COLAB_DEFAULT_IDLE_MINUTES)
        rem = None
        if st == "running" and last:
            rem = max(0, int(idle_m * 60 - (time.time() - last)))
        return {
            "state": st,
            "gpu": _mcp_state["gpu"],
            "model_loaded": _mcp_state["model_loaded"],
            "started_at": _mcp_state["started_at"],
            "last_used_at": last,
            "idle_minutes": idle_m,
            "idle_remaining_sec": rem,
            "error": _mcp_state["error"],
        }


def status() -> dict:
    """Safe connection summary for the UI (never exposes API keys, secrets, or refresh/access tokens)."""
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

    client_hint = ""
    if provider == "gemini_studio":
        secret_tok = (cfg.get("api_key") or "").strip()
        url = GEMINI_STUDIO_CHAT_URL
        backend = "gemini_studio"
    elif provider == "colab_mcp":
        secret_tok = (cfg.get("refresh_token") or "").strip()
        url = (cfg.get("url") or COLAB_MCP_URL).strip()
        backend = "colab_mcp"
        client_id = (cfg.get("client_id") or "").strip()
        client_hint = f"{client_id[:12]}…{client_id[-8:]}" if len(client_id) > 24 else client_id
    else:
        secret_tok = (cfg.get("token") or "").strip()
        url = (cfg.get("url") or "").strip()
        backend = (cfg.get("backend") or "").strip()

    gpu_type = (cfg.get("gpu_type") or COLAB_DEFAULT_GPU).strip().upper()
    if gpu_type not in COLAB_GPU_CHOICES:
        gpu_type = COLAB_DEFAULT_GPU
    try:
        idle_minutes = max(5, min(60, int(cfg.get("idle_minutes") or COLAB_DEFAULT_IDLE_MINUTES)))
    except (TypeError, ValueError):
        idle_minutes = COLAB_DEFAULT_IDLE_MINUTES

    return {
        "connected": connected,
        "provider": provider if connected else "",
        "url": url if connected else "",
        "model": model,
        "models": models,
        "backend": backend if connected else "",
        "has_token": bool(secret_tok),
        "token_last4": secret_tok[-4:] if len(secret_tok) >= 4 else ("****" if secret_tok else ""),
        "client_id_hint": client_hint if connected else "",
        "use_adc": bool(cfg.get("use_adc")) if (connected and provider == "colab_mcp") else False,
        "quota_project": (cfg.get("quota_project") or "").strip() if connected else "",
        "gpu_type": gpu_type,
        "idle_minutes": idle_minutes,
        "runtime": runtime_status() if (connected and provider == "colab_mcp") else None,
        "checked_at": cfg.get("checked_at") if connected else None,
    }


# ------------------------------------------------------------------ Google AI Studio (Free Tier)
def _clean_gemini_model_id(raw: str) -> str:
    s = (raw or "").strip()
    if s.startswith("models/"):
        s = s[7:]
    return s


def _probe_gemini_studio(api_key: str, model: str) -> tuple[str, list[str]]:
    """Verify a Google AI Studio key against the OpenAI-compatible /v1beta/openai/models endpoint."""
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

    discovered = []
    try:
        data = r.json().get("data") or []
        for item in data if isinstance(data, list) else []:
            if isinstance(item, dict):
                mid = _clean_gemini_model_id(str(item.get("id") or ""))
                if mid and "gemini" in mid.lower() and "embedding" not in mid.lower() and mid not in discovered:
                    discovered.append(mid)
    except (ValueError, AttributeError):
        pass

    # Put curated recommended models first, then any extra Gemini models returned by the account
    models = list(GEMINI_STUDIO_MODELS)
    for m in discovered:
        if m not in models:
            models.append(m)

    chosen = _clean_gemini_model_id(model) or GEMINI_STUDIO_DEFAULT_MODEL
    if chosen not in models:
        models.insert(0, chosen)
    return chosen, models


def _gemini_studio_chat(cfg: dict, messages: list[dict], model: str = "", temperature: float = 0.25, max_tokens: int = 8192, json_mode: bool = True) -> tuple[str, str]:
    """Call Google AI Studio directly at https://generativelanguage.googleapis.com/v1beta/openai/chat/completions."""
    api_key = (cfg.get("api_key") or "").strip()
    if not api_key:
        raise AIError("No Google AI Studio API key is saved. Add your free key in Settings -> AI.")
    use_model = _clean_gemini_model_id(model or cfg.get("model") or GEMINI_STUDIO_DEFAULT_MODEL)

    # Google's OpenAI-compatible endpoint counts internal thinking tokens + visible output together
    # inside max_tokens, so reasoning models (gemini-4-hydrogen, gemini-3.8-flash) need generous headroom.
    payload = {
        "model": use_model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max(int(max_tokens or 0), 8192),
        "stream": False,
    }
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
    if r.status_code in (400, 422) and "response_format" in payload:
        payload_plain = {k: v for k, v in payload.items() if k != "response_format"}
        r = _post(payload_plain)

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
        model_used = _clean_gemini_model_id(str(data.get("model") or use_model))
    except (ValueError, IndexError, AttributeError, TypeError):
        raise AIError("Google AI Studio returned an unexpected response format.")

    if not isinstance(text, str) or not text.strip():
        raise AIError("Gemini returned an empty reply. Try generating again.")
    return text.strip(), model_used


# ------------------------------------------------------------------ Google Colab Headless MCP (GPU + Ollama)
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
    nested = obj.get("installed") if isinstance(obj.get("installed"), dict) else (obj.get("web") if isinstance(obj.get("web"), dict) else {})
    return {
        "client_id": str(obj.get("client_id") or nested.get("client_id") or "").strip(),
        "client_secret": str(obj.get("client_secret") or nested.get("client_secret") or "").strip(),
        "refresh_token": str(obj.get("refresh_token") or "").strip(),
        "quota_project": str(obj.get("quota_project_id") or obj.get("quota_project") or "").strip(),
    }


def _read_local_adc_file() -> dict:
    p = _adc_path()
    try:
        return parse_oauth_json(p.read_text(encoding="utf-8"))
    except (OSError, AIError):
        return {}


def _refresh_oauth_token(client_id: str, client_secret: str, refresh_token: str, force: bool = False) -> str:
    """Exchange a Google OAuth refresh token for a short-lived Bearer access token (cached in memory)."""
    if not client_id or not refresh_token:
        raise AIError(
            "Enter your OAuth Client ID and Refresh Token, or switch on 'Use local gcloud ADC' "
            "after running gcloud auth application-default login."
        )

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
                "Re-run gcloud auth application-default login with the colaboratory scope."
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


def _get_colab_auth(cfg: dict, force: bool = False) -> tuple[str, str]:
    """Resolve (access_token, quota_project) from saved OAuth refresh token or local ADC (`google.auth.default`)."""
    qproj = (cfg.get("quota_project") or "").strip()
    cid = (cfg.get("client_id") or "").strip()
    csec = (cfg.get("client_secret") or "").strip()
    rtok = (cfg.get("refresh_token") or "").strip()

    if cid and rtok and not cfg.get("use_adc"):
        tok = _refresh_oauth_token(cid, csec, rtok, force=force)
        if not qproj:
            raise AIError("Enter your Quota project ID (the unbilled project where colaboratory.googleapis.com is enabled).")
        return tok, qproj

    # Local Application Default Credentials: try google.auth.default() first, then direct ADC JSON fallback.
    try:
        import google.auth  # type: ignore[import-not-found]
        from google.auth.transport.requests import Request as GoogleAuthRequest  # type: ignore[import-not-found]

        creds, adc_proj = google.auth.default(scopes=COLAB_OAUTH_SCOPES)
        if force or not creds.valid:
            creds.refresh(GoogleAuthRequest())
        tok = str(creds.token or "").strip()
        proj = qproj or str(getattr(creds, "quota_project_id", "") or adc_proj or "").strip()
        if tok:
            if not proj:
                raise AIError("No quota project found in ADC. Enter your Quota project ID in Settings -> AI.")
            return tok, proj
    except ImportError:
        pass
    except AIError:
        raise
    except Exception:
        # Fall back to reading standard ADC JSON directly (covers user-creds JSON without google-auth installed)
        pass

    adc = _read_local_adc_file()
    if adc.get("client_id") and adc.get("refresh_token"):
        tok = _refresh_oauth_token(adc["client_id"], adc.get("client_secret", ""), adc["refresh_token"], force=force)
        proj = qproj or adc.get("quota_project", "")
        if not proj:
            raise AIError("No quota project found in ADC. Enter your Quota project ID in Settings -> AI.")
        return tok, proj

    if cid and rtok:
        tok = _refresh_oauth_token(cid, csec, rtok, force=force)
        if not qproj:
            raise AIError("Enter your Quota project ID in Settings -> AI.")
        return tok, qproj

    raise AIError(
        "No local Google Application Default Credentials found. Run "
        "'gcloud auth application-default login --scopes=openid,https://www.googleapis.com/auth/userinfo.email,"
        "https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/colaboratory' first, "
        "or paste your OAuth credentials JSON."
    )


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

    def __init__(self, access_token: str, quota_project: str, endpoint: str = COLAB_MCP_URL):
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
        if self.quota_project:
            h["x-goog-user-project"] = self.quota_project
        if self.session_id:
            h["Mcp-Session-Id"] = self.session_id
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
            detail = ""
            try:
                msg = _parse_mcp_body(r)
                content = (msg.get("result") or {}).get("content") if isinstance(msg.get("result"), dict) else None
                if isinstance(content, list) and content and isinstance(content[0], dict):
                    detail = str(content[0].get("text") or "").strip()[:260]
            except AIError:
                pass
            if detail:
                raise AIError(f"Google Colab MCP (HTTP {r.status_code}): {detail}")
            raise AIError(
                f"Google Colab MCP rejected the OAuth token (HTTP {r.status_code}). "
                "Make sure your token includes the colaboratory scope and a valid Quota project ID."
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


def _pick_gpu_spec(mcp: _ColabMcpClient, gpu_type: str = COLAB_DEFAULT_GPU) -> dict:
    """Query list_runtime_specs and pick an eligible GPU runtimeSpec matching T4 or L4."""
    want = (gpu_type or COLAB_DEFAULT_GPU).strip().upper()
    if want not in COLAB_GPU_CHOICES:
        want = COLAB_DEFAULT_GPU

    data = mcp.call_tool("list_runtime_specs", {}, timeout=HEALTH_TIMEOUT)
    specs = []
    if isinstance(data, dict):
        specs = data.get("runtimeSpecs") or data.get("specs") or data.get("items") or []
    elif isinstance(data, list):
        specs = data

    exact = []
    any_gpu = []
    for item in specs if isinstance(specs, list) else []:
        if not isinstance(item, dict):
            continue
        spec = item.get("key") if isinstance(item.get("key"), dict) else (item.get("runtimeSpec") if isinstance(item.get("runtimeSpec"), dict) else item)
        if item.get("eligible", True) is False:
            continue
        variant = str(spec.get("variant") or "").upper()
        accel = str(spec.get("accelerator") or "").upper()
        shape = str(spec.get("shape") or "").upper()
        if "GPU" not in variant and accel in ("", "NONE", "ACCELERATOR_NONE"):
            continue
        clean = {k: v for k, v in spec.items() if k in ("variant", "accelerator", "shape") and v}
        if not clean:
            continue
        score = 0 if "STANDARD" in shape else 1
        if want in accel:
            exact.append((score, clean))
        else:
            any_gpu.append((score, clean))

    if exact:
        exact.sort(key=lambda x: x[0])
        return exact[0][1]
    if any_gpu:
        any_gpu.sort(key=lambda x: x[0])
        return any_gpu[0][1]
    return dict(DEFAULT_GPU_SPECS[want])


def _cancel_idle_timer_locked() -> None:
    t = _mcp_state.get("timer")
    if t is not None:
        try:
            t.cancel()
        except Exception:
            pass
        _mcp_state["timer"] = None


def _schedule_idle_timer_locked(idle_minutes: int) -> None:
    _cancel_idle_timer_locked()
    secs = max(60, int(idle_minutes) * 60)

    def _on_idle():
        try:
            stop_runtime(reason="idle")
        except Exception:
            pass

    t = threading.Timer(secs, _on_idle)
    t.daemon = True
    t.start()
    _mcp_state["timer"] = t
    _mcp_state["idle_minutes"] = int(idle_minutes)


def _delete_mcp_runtime_best_effort(cfg: dict, runtime_name: str) -> None:
    if not runtime_name:
        return
    try:
        tok, qproj = _get_colab_auth(cfg)
        mcp = _ColabMcpClient(
            tok,
            quota_project=qproj,
            endpoint=(cfg.get("url") or COLAB_MCP_URL).strip() or COLAB_MCP_URL,
        )
        mcp.initialize()
        mcp.call_tool("delete_runtime", {"name": runtime_name, "allowMissing": True}, timeout=30)
    except Exception:
        pass


def stop_runtime(reason: str = "manual") -> dict:
    """Immediately delete any active headless Colab MCP GPU runtime to stop CCU burn."""
    with _mcp_lock:
        _cancel_idle_timer_locked()
        rt_name = _mcp_state.get("runtime_name") or ""
        _mcp_state.update({
            "state": "stopped",
            "runtime_name": "",
            "gpu": "",
            "requested_gpu": "",
            "ollama_ready": False,
            "pulled_models": set(),
            "model_loaded": "",
            "started_at": None,
            "last_used_at": None,
            "error": "",
        })
    if rt_name:
        cfg = _read()
        if _provider_of(cfg) == "colab_mcp":
            _delete_mcp_runtime_best_effort(cfg, rt_name)
    return status()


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


def _exec_mcp_code(mcp: _ColabMcpClient, runtime_name: str, code: str, timeout: int = MCP_EXEC_TIMEOUT) -> tuple[str, str]:
    exec_res = mcp.call_tool(
        "execute_code",
        {"runtime": runtime_name, "code": code, "executionId": str(uuid.uuid4())},
        timeout=timeout,
    )
    if isinstance(exec_res, dict):
        err = exec_res.get("executionError")
        if err:
            if isinstance(err, dict):
                ename = str(err.get("name") or err.get("ename") or "").strip()
                evalue = str(err.get("value") or err.get("evalue") or err.get("message") or "").strip()
                emsg = f"{ename}: {evalue}" if (ename and evalue) else (evalue or ename or str(err))
            else:
                emsg = str(err)
            raise AIError(f"Colab execution error: {emsg.strip()[:280]}")
        return str(exec_res.get("stdout") or ""), str(exec_res.get("result") or "")
    return str(exec_res or ""), ""


_OLLAMA_BOOTSTRAP_CODE = """
import shutil, subprocess, time, requests

def _run(cmd):
    p = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True)
    if p.returncode != 0:
        out = (p.stderr or p.stdout or "").strip()[-400:]
        raise RuntimeError(f"Command failed ({p.returncode}): {out}")

if not shutil.which("ollama"):
    if not shutil.which("zstd"):
        _run("apt-get update -qq && apt-get install -y -qq zstd pciutils")
    _run("curl -fsSL https://ollama.com/install.sh | sh")

def _ready():
    try:
        return requests.get("http://127.0.0.1:11434/api/tags", timeout=2).status_code == 200
    except Exception:
        return False

if not _ready():
    subprocess.Popen(["ollama", "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(45):
        if _ready():
            break
        time.sleep(1)
    else:
        raise RuntimeError("Ollama server did not start inside the Colab GPU runtime.")
print("OLLAMA_READY")
"""


def _build_ollama_exec_code(messages: list[dict], model: str, temperature: float, max_tokens: int, json_mode: bool) -> str:
    payload = base64.b64encode(
        json.dumps(
            {
                "model": model,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "json_mode": bool(json_mode),
            },
            ensure_ascii=False,
        ).encode("utf-8")
    ).decode("ascii")
    return (
        "import base64, json, shutil, subprocess, time, requests\n"
        f"_req = json.loads(base64.b64decode({payload!r}).decode('utf-8'))\n"
        "def _run(cmd):\n"
        "    p = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True)\n"
        "    if p.returncode != 0:\n"
        "        raise RuntimeError(((p.stderr or p.stdout or '').strip()[-400:]) or f'exit {p.returncode}')\n"
        "def _ready():\n"
        "    try:\n"
        "        return requests.get('http://127.0.0.1:11434/api/tags', timeout=2).status_code == 200\n"
        "    except Exception:\n"
        "        return False\n"
        "if not shutil.which('ollama'):\n"
        "    if not shutil.which('zstd'):\n"
        "        _run('apt-get update -qq && apt-get install -y -qq zstd pciutils')\n"
        "    _run('curl -fsSL https://ollama.com/install.sh | sh')\n"
        "if not _ready():\n"
        "    subprocess.Popen(['ollama', 'serve'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)\n"
        "    for _ in range(45):\n"
        "        if _ready():\n"
        "            break\n"
        "        time.sleep(1)\n"
        "    else:\n"
        "        raise RuntimeError('Ollama daemon did not start inside Colab runtime.')\n"
        "_tags = requests.get('http://127.0.0.1:11434/api/tags', timeout=10).json().get('models') or []\n"
        "_have = {m.get('name', '') for m in _tags if isinstance(m, dict)}\n"
        "_m = _req['model']\n"
        "if _m not in _have and (_m + ':latest') not in _have:\n"
        "    _run(['ollama', 'pull', _m])\n"
        "_body = {'model': _m, 'messages': _req['messages'], 'stream': False, 'think': False, 'options': {'temperature': _req['temperature'], 'num_predict': _req['max_tokens'], 'num_ctx': 8192}}\n"
        "if _req.get('json_mode'):\n"
        "    _body['format'] = 'json'\n"
        "_r = requests.post('http://127.0.0.1:11434/api/chat', json=_body, timeout=180)\n"
        "if _r.status_code in (400, 422) and ('think' in _body or 'format' in _body):\n"
        "    _body.pop('think', None)\n"
        "    _r = requests.post('http://127.0.0.1:11434/api/chat', json=_body, timeout=180)\n"
        "if _r.status_code != 200:\n"
        "    raise RuntimeError(f'Ollama HTTP {_r.status_code}: {_r.text[:300]}')\n"
        "_j = _r.json()\n"
        "_txt = ((_j.get('message') or {}).get('content')) or ''\n"
        f"print({_RESULT_MARKER!r} + json.dumps({{'model': _j.get('model') or _m, 'text': str(_txt)}}, ensure_ascii=False))\n"
    )


def _ensure_warm_mcp_runtime(cfg: dict, mcp: _ColabMcpClient) -> str:
    """Reuse an already-warm Colab GPU runtime matching gpu_type, or create and bootstrap a new one."""
    gpu_type = (cfg.get("gpu_type") or COLAB_DEFAULT_GPU).strip().upper()
    if gpu_type not in COLAB_GPU_CHOICES:
        gpu_type = COLAB_DEFAULT_GPU
    idle_minutes = max(5, min(60, int(cfg.get("idle_minutes") or COLAB_DEFAULT_IDLE_MINUTES)))

    old_rt_to_delete = ""
    with _mcp_lock:
        if _mcp_state["state"] == "running" and _mcp_state["runtime_name"] and _mcp_state.get("requested_gpu") == gpu_type:
            _mcp_state["last_used_at"] = time.time()
            _schedule_idle_timer_locked(idle_minutes)
            return _mcp_state["runtime_name"]
        if _mcp_state["runtime_name"] and _mcp_state.get("requested_gpu") != gpu_type:
            old_rt_to_delete = _mcp_state["runtime_name"]
        _cancel_idle_timer_locked()
        _mcp_state.update({
            "state": "warming",
            "runtime_name": "",
            "gpu": gpu_type,
            "requested_gpu": gpu_type,
            "ollama_ready": False,
            "pulled_models": set(),
            "model_loaded": "",
            "idle_minutes": idle_minutes,
            "error": "",
        })

    if old_rt_to_delete:
        try:
            mcp.call_tool("delete_runtime", {"name": old_rt_to_delete, "allowMissing": True}, timeout=30)
        except Exception:
            pass

    spec = cfg.get("runtime_spec") if isinstance(cfg.get("runtime_spec"), dict) and cfg.get("runtime_spec") else dict(DEFAULT_GPU_SPECS[gpu_type])
    # Build ordered fallback specs: preferred GPU first, then the other GPU (T4 <-> L4) if Colab has no capacity.
    alt_gpu = "T4" if gpu_type == "L4" else "L4"
    spec_candidates = [
        (gpu_type, spec),
        (alt_gpu, dict(DEFAULT_GPU_SPECS[alt_gpu])),
    ]
    rt = None
    active_gpu = gpu_type
    try:
        # Per Colab MCP docs: reuse an existing GPU runtime from list_runtimes if one is already open.
        try:
            existing = mcp.call_tool("list_runtimes", {}, timeout=HEALTH_TIMEOUT)
            ex_list = existing.get("runtimes") if isinstance(existing, dict) else (existing if isinstance(existing, list) else [])
            for ex in ex_list if isinstance(ex_list, list) else []:
                if not isinstance(ex, dict) or not ex.get("name"):
                    continue
                ex_spec = ex.get("runtimeSpec") if isinstance(ex.get("runtimeSpec"), dict) else {}
                ex_acc = str(ex_spec.get("accelerator") or "").upper()
                if ex_acc in COLAB_GPU_CHOICES:
                    rt = ex
                    active_gpu = ex_acc
                    break
        except Exception:
            pass

        if rt is None:
            last_err: Exception | None = None
            for cand_gpu, cand_spec in spec_candidates:
                req_id = str(uuid.uuid4())
                for attempt in range(2):
                    try:
                        rt = mcp.call_tool("create_runtime", {"runtime": {"runtimeSpec": cand_spec}, "requestId": req_id}, timeout=MCP_RUNTIME_TIMEOUT)
                        active_gpu = cand_gpu
                        break
                    except AIError as e:
                        last_err = e
                        low = str(e).lower()
                        if attempt == 0 and ("timed out" in low or "deadline_exceeded" in low):
                            continue
                        if "precondition" in low:
                            # No capacity for this accelerator right now: try the fallback GPU spec.
                            break
                        raise
                if rt is not None:
                    break
            if rt is None:
                if last_err and "precondition" in str(last_err).lower():
                    raise AIError(
                        f"Google Colab has no free {gpu_type} or {alt_gpu} GPU capacity right now (or you already have "
                        "another active Colab session open). Close any open Colab tabs or try again in a minute."
                    )
                raise last_err or AIError("Could not create a Colab GPU runtime.")

        runtime_name = str(rt.get("name") if isinstance(rt, dict) else "").strip()
        if not runtime_name:
            raise AIError("Google Colab MCP created a GPU runtime without returning its name.")

        try:
            _exec_mcp_code(mcp, runtime_name, _OLLAMA_BOOTSTRAP_CODE, timeout=MCP_EXEC_TIMEOUT)
        except Exception:
            try:
                mcp.call_tool("delete_runtime", {"name": runtime_name, "allowMissing": True}, timeout=30)
            except Exception:
                pass
            raise

        now = time.time()
        with _mcp_lock:
            _mcp_state.update({
                "state": "running",
                "runtime_name": runtime_name,
                "gpu": active_gpu,
                "requested_gpu": gpu_type,
                "ollama_ready": True,
                "started_at": now,
                "last_used_at": now,
                "idle_minutes": idle_minutes,
                "error": "",
            })
            _schedule_idle_timer_locked(idle_minutes)
        return runtime_name
    except Exception as e:
        with _mcp_lock:
            _mcp_state.update({"state": "stopped", "runtime_name": "", "error": str(e)[:200]})
        raise


def _colab_mcp_chat(cfg: dict, messages: list[dict], model: str = "", temperature: float = 0.25, max_tokens: int = 1100, json_mode: bool = True) -> tuple[str, str]:
    gpu_type = (cfg.get("gpu_type") or COLAB_DEFAULT_GPU).strip().upper()
    if gpu_type not in COLAB_GPU_CHOICES:
        gpu_type = COLAB_DEFAULT_GPU
    use_model = (model or cfg.get("model") or COLAB_GPU_DEFAULT_MODELS[gpu_type]).strip()
    idle_minutes = max(5, min(60, int(cfg.get("idle_minutes") or COLAB_DEFAULT_IDLE_MINUTES)))

    access_token, quota_project = _get_colab_auth(cfg)
    mcp = _ColabMcpClient(
        access_token,
        quota_project=quota_project,
        endpoint=(cfg.get("url") or COLAB_MCP_URL).strip() or COLAB_MCP_URL,
    )
    mcp.initialize()

    code = _build_ollama_exec_code(messages, use_model, temperature, max_tokens, json_mode)
    reused = False
    with _mcp_lock:
        reused = _mcp_state["state"] == "running" and bool(_mcp_state["runtime_name"]) and _mcp_state.get("requested_gpu") == gpu_type

    runtime_name = _ensure_warm_mcp_runtime(cfg, mcp)
    try:
        stdout, result = _exec_mcp_code(mcp, runtime_name, code, timeout=MCP_EXEC_TIMEOUT)
    except AIError as e:
        stale_rt = reused or ("not found" in str(e).lower())
        if not stale_rt:
            raise
        # A previously warm or listed runtime was reclaimed by Colab; tear down state and retry once cleanly.
        with _mcp_lock:
            _cancel_idle_timer_locked()
            _mcp_state.update({"state": "stopped", "runtime_name": "", "ollama_ready": False, "model_loaded": ""})
        runtime_name = _ensure_warm_mcp_runtime(cfg, mcp)
        stdout, result = _exec_mcp_code(mcp, runtime_name, code, timeout=MCP_EXEC_TIMEOUT)

    out = _extract_marker_json(stdout, result)
    text = str(out.get("text") or "").strip()
    if not text:
        raise AIError("Ollama inside Colab returned an empty reply. Try generating again.")

    model_used = str(out.get("model") or use_model).strip()
    with _mcp_lock:
        if _mcp_state["runtime_name"] == runtime_name:
            _mcp_state["state"] = "running"
            _mcp_state["model_loaded"] = model_used
            _mcp_state["pulled_models"].add(model_used)
            _mcp_state["last_used_at"] = time.time()
            _schedule_idle_timer_locked(idle_minutes)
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
    provider: str = "gemini_studio",
    api_key: str = "",
    client_id: str = "",
    client_secret: str = "",
    refresh_token: str = "",
    credentials_json: str = "",
    quota_project: str = "",
    use_adc: bool = False,
    gpu_type: str = COLAB_DEFAULT_GPU,
    idle_minutes: int = COLAB_DEFAULT_IDLE_MINUTES,
) -> dict:
    """Validate, test live reachability, and save AI provider config to data/ai.json."""
    prov = (provider or "gemini_studio").strip().lower()
    prev = _read()

    if prov == "gemini_studio":
        key = (api_key or token or "").strip()
        if not key and keep_token and _provider_of(prev) == "gemini_studio":
            key = (prev.get("api_key") or "").strip()
        chosen_model, models = _probe_gemini_studio(key, model)
        # Shut down any lingering Colab MCP GPU VM when switching away
        if _provider_of(prev) == "colab_mcp":
            stop_runtime(reason="provider_switch")
        with _lock:
            _write({
                "provider": "gemini_studio",
                "url": GEMINI_STUDIO_CHAT_URL,
                "api_key": key,
                "model": chosen_model,
                "models": models,
                "backend": "gemini_studio",
                "checked_at": time.time(),
            })
        return status()

    if prov == "colab_mcp":
        parsed = parse_oauth_json(credentials_json) if credentials_json else {}
        prev_mcp = prev if (keep_token and _provider_of(prev) == "colab_mcp") else {}
        cid = (client_id or parsed.get("client_id") or prev_mcp.get("client_id") or "").strip()
        csec = (client_secret or parsed.get("client_secret") or prev_mcp.get("client_secret") or "").strip()
        rtok = (refresh_token or parsed.get("refresh_token") or prev_mcp.get("refresh_token") or "").strip()
        qproj = (quota_project or parsed.get("quota_project") or prev_mcp.get("quota_project") or "").strip()
        adc_mode = bool(use_adc) or (not cid and not rtok and bool(prev_mcp.get("use_adc")))

        gpu = (gpu_type or prev_mcp.get("gpu_type") or COLAB_DEFAULT_GPU).strip().upper()
        if gpu not in COLAB_GPU_CHOICES:
            gpu = COLAB_DEFAULT_GPU
        try:
            idle_m = max(5, min(60, int(idle_minutes or prev_mcp.get("idle_minutes") or COLAB_DEFAULT_IDLE_MINUTES)))
        except (TypeError, ValueError):
            idle_m = COLAB_DEFAULT_IDLE_MINUTES

        probe_cfg = {
            "provider": "colab_mcp",
            "url": COLAB_MCP_URL,
            "client_id": cid,
            "client_secret": csec,
            "refresh_token": rtok,
            "use_adc": adc_mode,
            "quota_project": qproj,
        }
        access_token, resolved_qproj = _get_colab_auth(probe_cfg, force=True)
        mcp = _ColabMcpClient(access_token, quota_project=resolved_qproj, endpoint=COLAB_MCP_URL)
        mcp.initialize()
        gpu_spec = _pick_gpu_spec(mcp, gpu)

        clean_model = (model or "").strip() or (prev_mcp.get("model") or COLAB_GPU_DEFAULT_MODELS[gpu]).strip()
        models = list(COLAB_OLLAMA_MODELS)
        for m in prev_mcp.get("models") or []:
            ms = str(m or "").strip()
            if ms and ms not in models:
                models.append(ms)
        if clean_model and clean_model not in models:
            models.insert(0, clean_model)

        with _lock:
            _write({
                "provider": "colab_mcp",
                "url": COLAB_MCP_URL,
                "client_id": cid,
                "client_secret": csec,
                "refresh_token": rtok,
                "use_adc": adc_mode,
                "quota_project": resolved_qproj,
                "gpu_type": gpu,
                "idle_minutes": idle_m,
                "runtime_spec": gpu_spec,
                "model": clean_model,
                "models": models,
                "backend": "colab_mcp",
                "checked_at": time.time(),
            })
        with _mcp_lock:
            _mcp_state["idle_minutes"] = idle_m
            if _mcp_state["state"] == "running":
                _schedule_idle_timer_locked(idle_m)
        return status()

    # provider == "openai" (Colab Tunnel / Local Ollama / LM Studio)
    clean_url = normalize_url(url)
    clean_model = (model or "").strip()
    clean_token = (token or "").strip()
    if not clean_token and keep_token and _provider_of(prev) == "openai":
        clean_token = (prev.get("token") or "").strip()

    resolved_model, backend, models = _probe(clean_url, clean_token, clean_model)
    if _provider_of(prev) == "colab_mcp":
        stop_runtime(reason="provider_switch")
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
    """Switch the active model for the currently connected AI provider."""
    clean = (model or "").strip()
    if not clean or len(clean) > 120:
        raise AIError("Choose or enter a valid model name.")
    with _lock:
        cfg = _read()
        if not _is_connected(cfg):
            raise AIError("Connect an AI provider first.")
        cfg["model"] = clean
        models = list(cfg.get("models") or [])
        if clean not in models:
            models.append(clean)
        cfg["models"] = models
        _write(cfg)
    return status()


def refresh_models() -> dict:
    """Re-query available models for the currently connected AI provider."""
    cfg = _read()
    if not _is_connected(cfg):
        raise AIError("Connect an AI provider first.")

    prov = _provider_of(cfg)
    if prov == "gemini_studio":
        key = (cfg.get("api_key") or "").strip()
        _, models = _probe_gemini_studio(key, cfg.get("model") or "")
        with _lock:
            cur = _read()
            if _provider_of(cur) != "gemini_studio":
                return status()
            cur["models"] = models
            cur["checked_at"] = time.time()
            _write(cur)
        return status()

    if prov == "colab_mcp":
        access_token, qproj = _get_colab_auth(cfg)
        mcp = _ColabMcpClient(access_token, quota_project=qproj, endpoint=(cfg.get("url") or COLAB_MCP_URL).strip() or COLAB_MCP_URL)
        mcp.initialize()
        gpu = (cfg.get("gpu_type") or COLAB_DEFAULT_GPU).strip().upper()
        gpu_spec = _pick_gpu_spec(mcp, gpu)
        with _lock:
            cur = _read()
            if _provider_of(cur) != "colab_mcp":
                return status()
            models = list(COLAB_OLLAMA_MODELS)
            active = (cur.get("model") or "").strip()
            if active and active not in models:
                models.insert(0, active)
            cur["models"] = models
            cur["runtime_spec"] = gpu_spec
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
    """Stop any active Colab GPU runtime and remove saved AI credentials from this machine."""
    stop_runtime(reason="disconnect")
    with _lock:
        try:
            PATH.unlink()
        except OSError:
            pass
    with _oauth_guard:
        _oauth_cache.clear()
    return status()


def chat(messages: list[dict], model: str = "", temperature: float = 0.25, max_tokens: int = 4096, json_mode: bool = True) -> tuple[str, str]:
    """Generate a completion using the configured provider."""
    cfg = _read()
    if not _is_connected(cfg):
        raise AIError("No AI provider is connected yet. Set up Google AI Studio (Free Tier) or Google Colab in Settings -> AI.")

    prov = _provider_of(cfg)
    if prov == "gemini_studio":
        return _gemini_studio_chat(cfg, messages, model=model, temperature=temperature, max_tokens=max_tokens, json_mode=json_mode)
    if prov == "colab_mcp":
        return _colab_mcp_chat(cfg, messages, model=model, temperature=temperature, max_tokens=max_tokens, json_mode=json_mode)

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
    """Return cached overview from ai_cache (offline, never contacts the AI provider)."""
    t = (ticker or "").strip().upper()
    st = status()
    if not t:
        return {"ticker": t, "connected": st["connected"], "provider": st["provider"], "runtime": st["runtime"], "cached": False, "overview": None}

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
                "provider": st["provider"],
                "runtime": st["runtime"],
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
            "provider": st["provider"],
            "runtime": st["runtime"],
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
    """Build verified local context, call the configured AI provider, and store in ai_cache."""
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
            st = status()
            return {
                "ticker": t,
                "connected": True,
                "provider": st["provider"],
                "runtime": st["runtime"],
                "cached": True,
                "model": model_used,
                "overview": overview,
                "created_at": now,
                "data_changed": False,
            }
        finally:
            if own_conn:
                conn.close()


# Always tear down any warm headless Colab GPU VM when the Python process exits.
atexit.register(stop_runtime, "atexit")
