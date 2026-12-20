"""User accounts, Google OAuth (PKCE + JWKS), opaque sessions, per-user AI quotas, and AES-GCM secret encryption.

Used only in cloud mode (`STOCKTERMINAL_MODE=cloud`); local desktop mode never creates `data/users.db`
or requires sign-in.

Environment variables (cloud mode):
  STOCKTERMINAL_GOOGLE_CLIENT_ID     Google OAuth 2.0 Web Client ID
  STOCKTERMINAL_GOOGLE_CLIENT_SECRET Google OAuth 2.0 Web Client Secret
  STOCKTERMINAL_PUBLIC_ORIGIN        Optional canonical origin, e.g. https://app.example.com
  STOCKTERMINAL_SECRET_KEY           Secret key for AES-256-GCM encryption of per-user credentials (Trading 212)
  STOCKTERMINAL_INVITE_ONLY          "1" (default when allowlist is set) to restrict sign-in to allowed emails
  STOCKTERMINAL_ALLOWED_EMAILS       Comma-separated allowed email addresses while invite-only
  STOCKTERMINAL_ADMIN_EMAILS         Comma-separated admin email addresses (always allowed; role='admin')
  STOCKTERMINAL_AI_DAILY_LIMIT       Per-user daily AI overview generation limit (default 20)
  STOCKTERMINAL_AI_ADMIN_DAILY_LIMIT Admin daily AI overview generation limit (default 100)
"""
from __future__ import annotations

import base64
import contextlib
import contextvars
import datetime as dt
import hashlib
import json
import os
import secrets
import sqlite3
import threading
import time
import urllib.parse
from pathlib import Path

import requests
from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import config

USERS_DB_PATH = config.USERS_DB_PATH
USERS_DIR = config.USERS_DIR

SESSION_COOKIE = "st_session"
SESSION_TTL_DAYS = 30
SESSION_SLIDE_SECONDS = 24 * 3600
OAUTH_STATE_TTL = 600

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
OAUTH_TIMEOUT = 15

_current_user_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("stockterminal_user_id", default=None)

_jwks_lock = threading.Lock()
_jwks_cache: dict = {"fetched": 0.0, "keys": {}}
_JWKS_TTL = 3600.0

USERS_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    google_sub  TEXT UNIQUE,
    email       TEXT NOT NULL UNIQUE,
    name        TEXT,
    avatar_url  TEXT,
    role        TEXT NOT NULL DEFAULT 'user',
    created_at  TEXT NOT NULL,
    last_login  TEXT
);
CREATE INDEX IF NOT EXISTS ix_users_email ON users(email);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  REAL NOT NULL,
    expires_at  REAL NOT NULL,
    last_seen   REAL NOT NULL,
    user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS ix_sessions_exp ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash    TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    nonce         TEXT NOT NULL,
    next_path     TEXT NOT NULL DEFAULT '/',
    created_at    REAL NOT NULL,
    expires_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    count   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);
"""


class AuthError(Exception):
    """Authentication or authorization failure safe to report to the caller."""

    def __init__(self, message: str, code: str = "auth_error", status_code: int = 400):
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class CryptoError(AuthError):
    """Encryption or decryption failure."""


class QuotaExceededError(AuthError):
    """Per-user daily AI generation quota exhausted."""

    def __init__(self, message: str):
        super().__init__(message, code="quota_exceeded", status_code=429)


# --------------------------------------------------------------------------- active user context
def current_user_id() -> str | None:
    return _current_user_id.get()


def set_current_user_id(user_id: str | None) -> contextvars.Token:
    if user_id is not None and not config.valid_user_id(user_id):
        raise ValueError("Invalid user_id")
    return _current_user_id.set(user_id)


def reset_current_user_id(token: contextvars.Token) -> None:
    _current_user_id.reset(token)


@contextlib.contextmanager
def as_user(user_id: str | None):
    tok = set_current_user_id(user_id)
    try:
        yield
    finally:
        reset_current_user_id(tok)


def user_dir(user_id: str) -> Path:
    return config.user_dir(user_id, base=USERS_DIR)


# --------------------------------------------------------------------------- encryption (AES-256-GCM)
def secret_key_configured() -> bool:
    return bool((os.environ.get("STOCKTERMINAL_SECRET_KEY") or "").strip())


def _derive_key(purpose: str) -> bytes:
    raw = (os.environ.get("STOCKTERMINAL_SECRET_KEY") or "").strip()
    if not raw:
        raise CryptoError(
            "Server encryption key (STOCKTERMINAL_SECRET_KEY) is not configured.",
            code="missing_secret_key",
            status_code=503,
        )
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"stockterminal-hkdf-v1",
        info=purpose.encode("utf-8"),
    )
    return hkdf.derive(raw.encode("utf-8"))


def encrypt_json(obj: dict, aad: str, purpose: str = "t212") -> dict:
    """Encrypt a JSON-serializable dict with AES-256-GCM and associated authenticated data."""
    key = _derive_key(purpose)
    nonce = os.urandom(12)
    plaintext = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    ct = AESGCM(key).encrypt(nonce, plaintext, aad.encode("utf-8"))
    return {
        "v": 1,
        "alg": "aes-256-gcm",
        "nonce": base64.urlsafe_b64encode(nonce).decode("ascii"),
        "ct": base64.urlsafe_b64encode(ct).decode("ascii"),
    }


def decrypt_json(envelope: dict, aad: str, purpose: str = "t212") -> dict:
    """Decrypt an AES-256-GCM JSON envelope; fails if key, ciphertext, or AAD mismatch."""
    if not isinstance(envelope, dict) or envelope.get("v") != 1 or envelope.get("alg") != "aes-256-gcm":
        raise CryptoError("Invalid encrypted payload format.", code="decrypt_failed", status_code=500)
    key = _derive_key(purpose)
    try:
        nonce = base64.urlsafe_b64decode(str(envelope.get("nonce") or "").encode("ascii"))
        ct = base64.urlsafe_b64decode(str(envelope.get("ct") or "").encode("ascii"))
        plain = AESGCM(key).decrypt(nonce, ct, aad.encode("utf-8"))
        out = json.loads(plain.decode("utf-8"))
        if not isinstance(out, dict):
            raise ValueError("not dict")
        return out
    except (ValueError, TypeError, InvalidTag) as e:
        raise CryptoError("Could not decrypt stored credentials.", code="decrypt_failed", status_code=500) from e


# --------------------------------------------------------------------------- env / policy helpers
def _csv_emails(env_name: str) -> set[str]:
    raw = os.environ.get(env_name, "")
    return {p.strip().lower() for p in raw.split(",") if p.strip() and "@" in p}


def admin_emails() -> set[str]:
    return _csv_emails("STOCKTERMINAL_ADMIN_EMAILS")


def allowed_emails() -> set[str]:
    return _csv_emails("STOCKTERMINAL_ALLOWED_EMAILS") | admin_emails()


def invite_only() -> bool:
    raw = (os.environ.get("STOCKTERMINAL_INVITE_ONLY") or "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return bool(_csv_emails("STOCKTERMINAL_ALLOWED_EMAILS"))


def require_login() -> bool:
    """When enabled in cloud mode, hides even read-only research behind Google sign-in (private preview gate)."""
    if not config.is_cloud():
        return False
    return (os.environ.get("STOCKTERMINAL_REQUIRE_LOGIN") or "").strip().lower() in ("1", "true", "yes", "on")


def is_email_allowed(email: str) -> bool:
    em = (email or "").strip().lower()
    if not em:
        return False
    if not invite_only():
        return True
    return em in allowed_emails()


def role_for_email(email: str, existing_role: str | None = None) -> str:
    em = (email or "").strip().lower()
    if em in admin_emails():
        return "admin"
    if existing_role == "admin":
        return "admin"
    return "user"


def google_client_id() -> str:
    return (os.environ.get("STOCKTERMINAL_GOOGLE_CLIENT_ID") or "").strip()


def google_client_secret() -> str:
    return (os.environ.get("STOCKTERMINAL_GOOGLE_CLIENT_SECRET") or "").strip()


def oauth_configured() -> bool:
    return bool(google_client_id() and google_client_secret())


def safe_next_path(raw: str | None) -> str:
    """Allow only same-origin relative paths (including hash routes like '/#/portfolio')."""
    s = (raw or "").strip()
    if not s or len(s) > 500 or any(ord(c) < 32 for c in s):
        return "/"
    if not s.startswith("/") or s.startswith("//") or "\\" in s:
        return "/"
    return s


def is_https_request(scheme: str, forwarded_proto: str = "", cf_visitor: str = "") -> bool:
    if (scheme or "").lower() == "https":
        return True
    fp = (forwarded_proto or "").split(",")[0].strip().lower()
    if fp == "https":
        return True
    if '"scheme":"https"' in (cf_visitor or "").replace(" ", "").lower():
        return True
    return False


def public_origin(scheme: str, host: str, forwarded_proto: str = "", cf_visitor: str = "") -> str:
    explicit = (os.environ.get("STOCKTERMINAL_PUBLIC_ORIGIN") or "").strip().rstrip("/")
    if explicit:
        u = urllib.parse.urlsplit(explicit)
        if u.scheme in ("http", "https") and u.netloc and not u.path and not u.query and not u.fragment:
            return explicit
    proto = "https" if is_https_request(scheme, forwarded_proto, cf_visitor) else "http"
    return f"{proto}://{host}"


# --------------------------------------------------------------------------- users.db
def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _today_utc() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")


def _new_user_id() -> str:
    return "u_" + secrets.token_urlsafe(16).replace("-", "a").replace("_", "b")[:20]


_auth_init_lock = threading.Lock()
_inited_users_db: set[tuple] = set()

_sess_lock = threading.Lock()
_sess_cache: dict[tuple[str, str], tuple[float, dict, float, float]] = {}  # (db_str, th) -> (until_mono, user, last_seen, expires_at)
_SESS_CACHE_TTL = 60.0
_SESS_CACHE_MAX = 1000

_slide_lock = threading.Lock()
_slide_recent: dict[str, float] = {}


def clear_session_cache() -> None:
    """Clear in-memory session and users.db init caches (useful for tests or DB swaps)."""
    with _sess_lock:
        _sess_cache.clear()
    with _slide_lock:
        _slide_recent.clear()
    with _auth_init_lock:
        _inited_users_db.clear()


def _users_db_ident(p: Path) -> tuple[bool, tuple]:
    try:
        st = p.stat()
        ident = (str(p.resolve()), st.st_dev, st.st_ino)
        if st.st_size <= 0:
            return False, ident
    except OSError:
        return False, (str(p), None, None)
    with _auth_init_lock:
        return ident in _inited_users_db, ident


def connect(path: Path | None = None) -> sqlite3.Connection:
    p = Path(path) if path is not None else USERS_DB_PATH
    p.parent.mkdir(parents=True, exist_ok=True)
    ready, _ = _users_db_ident(p)
    conn = sqlite3.connect(p, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=30000")
    if not ready:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(USERS_SCHEMA)
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass
        _, ident = _users_db_ident(p)
        if ident[2] is not None:
            with _auth_init_lock:
                if len(_inited_users_db) > 64:
                    _inited_users_db.clear()
                _inited_users_db.add(ident)
    return conn


def list_user_ids(path: Path | None = None) -> list[str]:
    """Return all registered user IDs in `users.db` (ordered by creation time)."""
    p = Path(path) if path is not None else USERS_DB_PATH
    if not p.exists():
        return []
    conn = connect(p)
    try:
        return [r["id"] for r in conn.execute("SELECT id FROM users ORDER BY created_at")]
    finally:
        conn.close()


def _public_user(row: sqlite3.Row | dict) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"] or row["email"].split("@")[0],
        "avatar_url": row["avatar_url"] or "",
        "role": row["role"] or "user",
    }


def ensure_user(
    email: str,
    name: str = "",
    role: str | None = None,
    google_sub: str | None = None,
    avatar_url: str = "",
    path: Path | None = None,
) -> dict:
    """Find or create a user by google_sub or email (linking pre-migrated accounts on first Google sign-in)."""
    em = (email or "").strip().lower()
    if not em or "@" not in em:
        raise AuthError("A valid email address is required.", code="invalid_email", status_code=400)
    now = _now_iso()
    conn = connect(path)
    try:
        row = None
        if google_sub:
            row = conn.execute("SELECT * FROM users WHERE google_sub=?", (google_sub,)).fetchone()
        if row is None:
            row = conn.execute("SELECT * FROM users WHERE email=?", (em,)).fetchone()

        if row is not None:
            uid = row["id"]
            existing_sub = row["google_sub"]
            if google_sub and existing_sub and existing_sub != google_sub:
                raise AuthError("This email is already linked to a different Google account.", code="account_conflict", status_code=409)
            next_role = role if role in ("admin", "user") else role_for_email(em, row["role"])
            next_name = (name or "").strip() or row["name"] or em.split("@")[0]
            next_avatar = (avatar_url or "").strip() or row["avatar_url"] or ""
            conn.execute(
                "UPDATE users SET google_sub=COALESCE(?, google_sub), email=?, name=?, avatar_url=?, role=?, last_login=? WHERE id=?",
                (google_sub, em, next_name, next_avatar, next_role, now, uid),
            )
            conn.commit()
            with _sess_lock:
                stale_keys = [k for k, v in _sess_cache.items() if v[1].get("id") == uid]
                for k in stale_keys:
                    _sess_cache.pop(k, None)
            updated = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
            return _public_user(updated)

        uid = _new_user_id()
        assigned_role = role if role in ("admin", "user") else role_for_email(em, None)
        clean_name = (name or "").strip() or em.split("@")[0]
        conn.execute(
            "INSERT INTO users (id, google_sub, email, name, avatar_url, role, created_at, last_login) VALUES (?,?,?,?,?,?,?,?)",
            (uid, google_sub, em, clean_name, (avatar_url or "").strip(), assigned_role, now, now),
        )
        conn.commit()
        created = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        return _public_user(created)
    finally:
        conn.close()


def create_session(user_id: str, user_agent: str = "", ttl_days: int = SESSION_TTL_DAYS, path: Path | None = None) -> str:
    """Create a new opaque session token and store only its SHA-256 hash in users.db."""
    raw = secrets.token_urlsafe(32)
    now = time.time()
    expires = now + max(1, int(ttl_days)) * 86400
    conn = connect(path)
    try:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen, user_agent) VALUES (?,?,?,?,?,?)",
            (_sha256_hex(raw), user_id, now, expires, now, (user_agent or "")[:240]),
        )
        conn.commit()
        return raw
    finally:
        conn.close()


def _sess_cache_key(p: Path, th: str) -> tuple[str, str]:
    try:
        st = p.stat()
        return (f"{p.resolve()}:{st.st_dev}:{st.st_ino}", th)
    except OSError:
        return (str(p), th)


def get_session_user_cached(raw_token: str | None, path: Path | None = None) -> tuple[bool, dict | None]:
    """Check only the in-memory session cache (zero disk/SQLite I/O). Returns (hit, user_dict_or_none)."""
    if not raw_token or len(raw_token) < 16 or len(raw_token) > 256:
        return True, None
    p = Path(path) if path is not None else USERS_DB_PATH
    th = _sha256_hex(raw_token)
    ck = _sess_cache_key(p, th)
    now_mono = time.monotonic()
    now_wall = time.time()
    with _sess_lock:
        hit = _sess_cache.get(ck)
        if hit is None:
            return False, None
        until_mono, user, last_seen, expires_at = hit
        if now_mono >= until_mono or now_wall >= expires_at or (now_wall - last_seen) > SESSION_SLIDE_SECONDS:
            _sess_cache.pop(ck, None)
            return False, None
    if user["email"] in admin_emails() and user["role"] != "admin":
        return False, None
    return True, dict(user)


def get_session_user(raw_token: str | None, path: Path | None = None) -> dict | None:
    """Resolve an opaque session cookie to its user dict, or None if missing/invalid/expired.
    Uses a bounded 60 s RAM cache and coalesces 24 h sliding expiry updates to avoid write storms."""
    if not raw_token or len(raw_token) < 16 or len(raw_token) > 256:
        return None
    p = Path(path) if path is not None else USERS_DB_PATH
    cached_hit, cached_user = get_session_user_cached(raw_token, path=p)
    if cached_hit:
        return cached_user
    if not p.exists():
        return None
    th = _sha256_hex(raw_token)
    ck = _sess_cache_key(p, th)
    now = time.time()
    conn = connect(p)
    try:
        row = conn.execute(
            """SELECT u.id, u.email, u.name, u.avatar_url, u.role, s.last_seen, s.expires_at
               FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash=? AND s.expires_at > ?""",
            (th, now),
        ).fetchone()
        if not row:
            return None
        last_seen = float(row["last_seen"] or 0)
        expires_at = float(row["expires_at"] or 0)
        if now - last_seen > SESSION_SLIDE_SECONDS:
            do_slide = False
            with _slide_lock:
                if now - _slide_recent.get(th, 0.0) > SESSION_SLIDE_SECONDS:
                    _slide_recent[th] = now
                    do_slide = True
            if do_slide:
                new_exp = now + SESSION_TTL_DAYS * 86400
                conn.execute(
                    "UPDATE sessions SET last_seen=?, expires_at=? WHERE token_hash=?",
                    (now, new_exp, th),
                )
                conn.commit()
                last_seen = now
                expires_at = new_exp
        user = _public_user(row)
        # Re-check admin promotion from env dynamically
        if user["email"] in admin_emails() and user["role"] != "admin":
            conn.execute("UPDATE users SET role='admin' WHERE id=?", (user["id"],))
            conn.commit()
            user["role"] = "admin"
        with _sess_lock:
            if len(_sess_cache) >= _SESS_CACHE_MAX:
                now_m = time.monotonic()
                expired = [k for k, v in _sess_cache.items() if now_m >= v[0]]
                for k in expired:
                    _sess_cache.pop(k, None)
                if len(_sess_cache) >= _SESS_CACHE_MAX:
                    _sess_cache.pop(next(iter(_sess_cache)), None)
            _sess_cache[ck] = (time.monotonic() + _SESS_CACHE_TTL, dict(user), last_seen, expires_at)
        return dict(user)
    finally:
        conn.close()


def delete_session(raw_token: str | None, path: Path | None = None) -> None:
    if not raw_token:
        return
    p = Path(path) if path is not None else USERS_DB_PATH
    th = _sha256_hex(raw_token)
    ck = _sess_cache_key(p, th)
    with _sess_lock:
        _sess_cache.pop(ck, None)
    with _slide_lock:
        _slide_recent.pop(th, None)
    if not p.exists():
        return
    conn = connect(p)
    try:
        conn.execute("DELETE FROM sessions WHERE token_hash=?", (th,))
        conn.commit()
    finally:
        conn.close()


# --------------------------------------------------------------------------- Google OAuth (PKCE + JWKS)
def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def _fetch_google_jwks(force: bool = False) -> dict[str, dict]:
    now = time.monotonic()
    with _jwks_lock:
        if not force and _jwks_cache["keys"] and (now - _jwks_cache["fetched"]) < _JWKS_TTL:
            return dict(_jwks_cache["keys"])
    try:
        r = requests.get(GOOGLE_JWKS_URL, timeout=OAUTH_TIMEOUT)
    except requests.RequestException as e:
        raise AuthError("Could not reach Google to verify sign-in. Try again in a moment.", code="google_unreachable", status_code=503) from e
    if r.status_code != 200:
        raise AuthError("Google verification keys could not be loaded.", code="jwks_failed", status_code=503)
    try:
        keys = {k["kid"]: k for k in (r.json().get("keys") or []) if isinstance(k, dict) and k.get("kid")}
    except ValueError as e:
        raise AuthError("Invalid Google key response.", code="jwks_failed", status_code=503) from e
    with _jwks_lock:
        _jwks_cache["fetched"] = time.monotonic()
        _jwks_cache["keys"] = keys
    return dict(keys)


def _rsa_public_key_from_jwk(jwk: dict):
    if jwk.get("kty") != "RSA" or not jwk.get("n") or not jwk.get("e"):
        raise AuthError("Unsupported Google signing key.", code="invalid_jwk", status_code=400)
    n = int.from_bytes(_b64url_decode(jwk["n"]), "big")
    e = int.from_bytes(_b64url_decode(jwk["e"]), "big")
    return rsa.RSAPublicNumbers(e, n).public_key()


def verify_google_id_token(
    id_token: str,
    client_id: str,
    expected_nonce: str,
    jwks: dict[str, dict] | None = None,
    now: float | None = None,
) -> dict:
    """Verify a Google OpenID Connect RS256 ID token (signature + iss/aud/exp/nonce/email_verified)."""
    parts = (id_token or "").split(".")
    if len(parts) != 3:
        raise AuthError("Invalid Google ID token.", code="invalid_token", status_code=400)
    h_b64, p_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(h_b64).decode("utf-8"))
        claims = json.loads(_b64url_decode(p_b64).decode("utf-8"))
        signature = _b64url_decode(sig_b64)
    except Exception as e:
        raise AuthError("Malformed Google ID token.", code="invalid_token", status_code=400) from e

    if header.get("alg") != "RS256" or not header.get("kid"):
        raise AuthError("Unsupported Google ID token algorithm.", code="invalid_token", status_code=400)

    kid = str(header["kid"])
    key_map = jwks if jwks is not None else _fetch_google_jwks(force=False)
    jwk = key_map.get(kid)
    if jwk is None and jwks is None:
        key_map = _fetch_google_jwks(force=True)
        jwk = key_map.get(kid)
    if jwk is None:
        raise AuthError("Google signing key was not recognized.", code="invalid_token", status_code=400)

    pub = _rsa_public_key_from_jwk(jwk)
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    try:
        pub.verify(signature, signing_input, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature as e:
        raise AuthError("Google ID token signature check failed.", code="invalid_signature", status_code=400) from e

    ts = time.time() if now is None else float(now)
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise AuthError("Google ID token issuer mismatch.", code="invalid_claims", status_code=400)
    aud = claims.get("aud")
    if isinstance(aud, list):
        if client_id not in aud or claims.get("azp") != client_id:
            raise AuthError("Google ID token audience mismatch.", code="invalid_claims", status_code=400)
    elif aud != client_id:
        raise AuthError("Google ID token audience mismatch.", code="invalid_claims", status_code=400)

    try:
        exp = float(claims.get("exp") or 0)
    except (TypeError, ValueError):
        exp = 0
    if exp <= ts - 60:
        raise AuthError("Google sign-in expired. Please try again.", code="token_expired", status_code=400)
    if claims.get("iat") is not None:
        try:
            if float(claims["iat"]) > ts + 300:
                raise AuthError("Google ID token timestamp is invalid.", code="invalid_claims", status_code=400)
        except (TypeError, ValueError):
            raise AuthError("Google ID token timestamp is invalid.", code="invalid_claims", status_code=400)

    if not expected_nonce or claims.get("nonce") != expected_nonce:
        raise AuthError("Google sign-in nonce check failed.", code="invalid_nonce", status_code=400)
    if claims.get("email_verified") is not True:
        raise AuthError("Your Google email address must be verified to sign in.", code="email_unverified", status_code=403)

    sub = str(claims.get("sub") or "").strip()
    email = str(claims.get("email") or "").strip().lower()
    if not sub or not email:
        raise AuthError("Google did not return an account identifier and email.", code="invalid_claims", status_code=400)

    return {
        "sub": sub,
        "email": email,
        "name": str(claims.get("name") or "").strip()[:120],
        "picture": str(claims.get("picture") or "").strip()[:500],
    }


def start_google_oauth(redirect_uri: str, next_path: str = "/", path: Path | None = None) -> str:
    """Create a one-time PKCE + CSRF state record and return the Google OAuth consent URL."""
    cid = google_client_id()
    csec = google_client_secret()
    if not cid or not csec:
        raise AuthError("Google sign-in is not configured on this server.", code="oauth_not_configured", status_code=503)

    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(24)
    code_verifier = secrets.token_urlsafe(48)
    code_challenge = _b64url_encode(hashlib.sha256(code_verifier.encode("ascii")).digest())
    safe_next = safe_next_path(next_path)
    now = time.time()

    conn = connect(path)
    try:
        conn.execute("DELETE FROM oauth_states WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO oauth_states (state_hash, code_verifier, nonce, next_path, created_at, expires_at) VALUES (?,?,?,?,?,?)",
            (_sha256_hex(state), code_verifier, nonce, safe_next, now, now + OAUTH_STATE_TTL),
        )
        conn.commit()
    finally:
        conn.close()

    params = {
        "client_id": cid,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return f"{GOOGLE_AUTH_URL}?{urllib.parse.urlencode(params)}"


def complete_google_oauth(
    code: str,
    state: str,
    redirect_uri: str,
    user_agent: str = "",
    path: Path | None = None,
    jwks: dict[str, dict] | None = None,
) -> tuple[dict, str, str]:
    """Consume state, exchange Google auth code with PKCE, verify ID token, check allowlist, create session."""
    cid = google_client_id()
    csec = google_client_secret()
    if not cid or not csec:
        raise AuthError("Google sign-in is not configured on this server.", code="oauth_not_configured", status_code=503)
    if not code or not state:
        raise AuthError("Missing Google sign-in response parameters.", code="missing_params", status_code=400)

    now = time.time()
    sh = _sha256_hex(state)
    conn = connect(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT code_verifier, nonce, next_path, expires_at FROM oauth_states WHERE state_hash=?",
            (sh,),
        ).fetchone()
        if row is not None:
            conn.execute("DELETE FROM oauth_states WHERE state_hash=?", (sh,))
        conn.commit()
    finally:
        conn.close()

    if row is None or float(row["expires_at"]) <= now:
        raise AuthError("Sign-in session expired or already used. Please try again.", code="invalid_state", status_code=400)

    code_verifier = row["code_verifier"]
    expected_nonce = row["nonce"]
    next_path = safe_next_path(row["next_path"])

    try:
        r = requests.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": cid,
                "client_secret": csec,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": code_verifier,
            },
            timeout=OAUTH_TIMEOUT,
        )
    except requests.RequestException as e:
        raise AuthError("Could not reach Google to complete sign-in. Try again in a moment.", code="google_unreachable", status_code=503) from e

    if r.status_code != 200:
        raise AuthError("Google rejected the sign-in code. Please try again.", code="token_exchange_failed", status_code=400)

    try:
        tok = r.json()
    except ValueError as e:
        raise AuthError("Google returned an unreadable token response.", code="token_exchange_failed", status_code=400) from e

    id_token = tok.get("id_token")
    if not id_token:
        raise AuthError("Google did not return an identity token.", code="missing_id_token", status_code=400)

    claims = verify_google_id_token(id_token, client_id=cid, expected_nonce=expected_nonce, jwks=jwks)

    if not is_email_allowed(claims["email"]):
        raise AuthError(
            "Access is currently invite-only. Ask the administrator to add your Google account.",
            code="invite_only",
            status_code=403,
        )

    user = ensure_user(
        email=claims["email"],
        name=claims["name"],
        google_sub=claims["sub"],
        avatar_url=claims["picture"],
        path=path,
    )
    raw_token = create_session(user["id"], user_agent=user_agent, path=path)
    return user, raw_token, next_path


# --------------------------------------------------------------------------- per-user AI daily quota
def ai_daily_limit(role: str = "user") -> int:
    env_name = "STOCKTERMINAL_AI_ADMIN_DAILY_LIMIT" if role == "admin" else "STOCKTERMINAL_AI_DAILY_LIMIT"
    default = 100 if role == "admin" else 20
    try:
        v = int((os.environ.get(env_name) or "").strip() or default)
        return max(0, v)
    except ValueError:
        return default


def ai_quota_status(user_id: str, role: str = "user", path: Path | None = None) -> dict:
    day = _today_utc()
    limit = ai_daily_limit(role)
    p = Path(path) if path is not None else USERS_DB_PATH
    used = 0
    if p.exists():
        conn = connect(p)
        try:
            row = conn.execute("SELECT count FROM ai_usage WHERE user_id=? AND day=?", (user_id, day)).fetchone()
            used = int(row[0]) if row else 0
        finally:
            conn.close()
    return {"used": used, "limit": limit, "remaining": max(0, limit - used), "day": day}


def consume_ai_quota(user_id: str, role: str = "user", path: Path | None = None) -> dict:
    """Atomically reserve one AI generation for today, or raise QuotaExceededError."""
    day = _today_utc()
    limit = ai_daily_limit(role)
    conn = connect(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT count FROM ai_usage WHERE user_id=? AND day=?", (user_id, day)).fetchone()
        used = int(row[0]) if row else 0
        if used >= limit:
            conn.rollback()
            raise QuotaExceededError(
                f"You have reached today's AI overview limit ({limit}/day). Cached overviews remain available."
            )
        nxt = used + 1
        conn.execute(
            "INSERT INTO ai_usage (user_id, day, count) VALUES (?,?,1) "
            "ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1",
            (user_id, day),
        )
        conn.commit()
        return {"used": nxt, "limit": limit, "remaining": max(0, limit - nxt), "day": day}
    finally:
        conn.close()


def refund_ai_quota(user_id: str, path: Path | None = None) -> None:
    """Release one reserved AI generation if generation fails before producing a result."""
    day = _today_utc()
    p = Path(path) if path is not None else USERS_DB_PATH
    if not p.exists():
        return
    conn = connect(p)
    try:
        conn.execute(
            "UPDATE ai_usage SET count = MAX(0, count - 1) WHERE user_id=? AND day=?",
            (user_id, day),
        )
        conn.commit()
    finally:
        conn.close()
