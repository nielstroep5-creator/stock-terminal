"""Per-user settings, saved in data/settings.json (each install keeps its own; data/ is not in git).

Saved on disk rather than in the browser: the app window runs in private mode and forgets browser
storage every time it closes. New setting: add a default (and its allowed values) here and a row in
the Settings page (ROWS in ui/src/pages/Settings.tsx).
"""
import json
import os
import re
import threading

from .config import DATA_DIR

PATH = DATA_DIR / "settings.json"
DEFAULTS = {
    "theme": "light",            # light | dark | system (follow Windows)
    "sec_email": "",             # contact email the SEC requires on every download
    "default_period": "FY",      # first period shown on Financials / Ratios / Segments
    "price_range": "1Y",         # first range of the price chart
    "single_keys": True,         # one-key shortcuts (/, ?, 1-9, J/K, [ ], T, D, G then H/S/W); off for WCAG 2.1.4 / speech input
    "show_extended": True,       # pre-market / after-hours / overnight price under the quote
    "range_change": "always",    # % change bubble of the price chart range: always (selected range) | hover
    "compare_years": "fy",       # Compare, annual: fiscal years (by the year they end in) | calendar years (Jan-Dec)
    "page_width": "full",        # pages use the whole window (full) or a centred column (centered)
    "daily_update": True,        # the 07:00 update (prices, new filings, analyst data) runs; off = the scheduled task skips it
    "earnings_watch": True,      # every 5 minutes on a company's results day: notice the results, load the 10-Q, alert (earnings_watch.py)
    "chart_style": "line",       # price charts of a stock or ETF: line | candles (open, high, low, close per day)
    "show_logos": True,          # company logos next to tickers (logos.py, downloaded once into data/logos)
    "update_check": True,        # at start, look for a newer version of the app and offer it (pop-up; stockterminal/appupdate.py)
    "logo_style": "dark",        # plain (no background) | dark (dark app-icon tile, like fiscal.ai) | soft (tile in the page colour) | round
    "server_url": "",            # optional cloud server URL (e.g. https://stock-terminal.tail.ts.net); blank = run locally
    "ai_auto_overview": False,   # automatically generate an AI overview when opening a stock without a cached one
    "density": "comfortable",    # table and card size: comfortable (13.5-14px tables, 34-36px rows) | compact (12px, 28px rows)
    "palette": "standard",       # up/down colours: standard (green/red) | colorblind (blue/orange, safe for red-green colour blindness)
    "prefs": {},                 # the last choice of every view switch (chart ranges, tabs, Compare...), see useSettings in ui/src/lib/settings.tsx
}
CHOICES = {
    "theme": {"light", "dark", "system"},
    "default_period": {"FY", "Q", "TTM"},
    "price_range": {"1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y", "Max"},
    "single_keys": {True, False},
    "show_extended": {True, False},
    "range_change": {"always", "hover"},
    "compare_years": {"fy", "cal"},
    "page_width": {"full", "centered"},
    "daily_update": {True, False},
    "earnings_watch": {True, False},
    "chart_style": {"line", "candles"},
    "show_logos": {True, False},
    "logo_style": {"plain", "dark", "soft", "round"},
    "update_check": {True, False},
    "ai_auto_overview": {True, False},
    "density": {"comfortable", "compact"},
    "palette": {"standard", "colorblind"},
}
_lock = threading.Lock()     # the server handles requests in parallel: one save at a time
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


# Size limits for the remembered view choices. Generous on purpose: saved Screener screens and Compare charts
# are kept as one text each, and a list of them grows with every one you save.
PREF_GROUPS, PREF_KEYS, PREF_TEXT = 200, 2000, 200_000


def _simple(v):
    return v is None or isinstance(v, (bool, int, float)) or (isinstance(v, str) and len(v) <= PREF_TEXT)


def _clean_prefs(value):
    """{name: value} or {group: {name: value}} with plain values. Entries that don't fit are dropped one by one
    (never the whole block), so one oversized choice can't stop every other choice from being saved."""
    if not isinstance(value, dict):
        return None
    out = {}
    for k, v in list(value.items())[:PREF_GROUPS]:
        if not isinstance(k, str) or len(k) > 64:
            continue
        if isinstance(v, dict):
            out[k] = {a: b for a, b in list(v.items())[:PREF_KEYS] if isinstance(a, str) and len(a) <= 64 and _simple(b)}
        elif _simple(v):
            out[k] = v
    return out


def _valid_prefs(value):
    return _clean_prefs(value) == value


def valid_server_url(value):
    """Empty string (local mode) or an http(s)://host[:port] URL with no credentials, query or whitespace."""
    if not isinstance(value, str):
        return False
    if value == "":
        return True
    if len(value) > 255 or any(ch.isspace() for ch in value):
        return False
    from urllib.parse import urlsplit
    try:
        u = urlsplit(value)
    except ValueError:
        return False
    return u.scheme in ("http", "https") and bool(u.hostname) and not u.username and not u.password and not u.query and not u.fragment


def _valid(key, value):
    if key == "prefs":
        return _valid_prefs(value)
    if key in CHOICES:
        return value in CHOICES[key] and type(value) is type(DEFAULTS[key])
    if key == "sec_email":
        return isinstance(value, str) and (value == "" or bool(EMAIL.match(value)))
    if key == "server_url":
        return valid_server_url(value)
    return False


BROKEN = PATH.with_name("settings.broken.json")
_CLOUD_STRIPPED_KEYS = ("sec_email", "server_url")


def _path_for(user_id=None):
    """Settings file path: global `PATH` in local mode, per-user in cloud mode, None for cloud guests."""
    from . import auth, config
    if not config.is_cloud():
        return PATH
    uid = user_id or auth.current_user_id()
    if not uid:
        return None
    return auth.user_dir(uid) / "settings.json"


def _broken_for(p):
    return BROKEN if p == PATH else p.with_name("settings.broken.json")


def read(user_id=None):
    from . import config
    p = _path_for(user_id)
    if p is None:
        return {k: (dict(d) if isinstance(d, dict) else d) for k, d in DEFAULTS.items()}
    try:
        saved = json.loads(p.read_text(encoding="utf-8"))
    except OSError:
        saved = {}
    except ValueError:
        # a damaged file (edited by hand, disk full): start from the defaults, but keep a copy first, or
        # the next saved choice would overwrite it and every remembered setting would be gone for good
        _keep_broken(p)
        saved = {}
    out = {k: saved[k] if k in saved and _valid(k, saved[k]) else (dict(d) if isinstance(d, dict) else d)
           for k, d in DEFAULTS.items()}
    if "prefs" in saved and out["prefs"] is not saved["prefs"]:
        out["prefs"] = _clean_prefs(saved["prefs"]) or {}     # keep what is still good
    if config.is_cloud():
        for k in _CLOUD_STRIPPED_KEYS:
            out[k] = DEFAULTS[k]
    return out


def _keep_broken(p=None):
    target = p if p is not None else PATH
    broken = _broken_for(target)
    try:
        text = target.read_text(encoding="utf-8")
        if not broken.exists() or broken.read_text(encoding="utf-8") != text:
            broken.write_text(text, encoding="utf-8")
            print(f"settings.json could not be read: a copy is kept in {broken}; using the default settings")
    except OSError:
        pass


def broken_copy(user_id=None):
    """The kept copy of a damaged settings file of the last 7 days (else None): the Settings page says so."""
    import time
    p = _path_for(user_id)
    if p is None:
        return None
    broken = _broken_for(p)
    try:
        if broken.exists() and time.time() - broken.stat().st_mtime < 7 * 86400:
            return str(broken)
    except OSError:
        pass
    return None


def update(changes, user_id=None):
    """Validate and save; raises ValueError naming the bad setting."""
    with _lock:
        return _update(changes, user_id=user_id)


def _apply_pref_changes(prefs, changes):
    """Apply [{group, key?, value}] to the stored view choices: one key of a group, or a whole group (no key).
    The screen sends only what changed, so two windows (or a window and the daily update) never undo each
    other's choices by sending a whole old copy back."""
    out = dict(prefs or {})
    for ch in changes if isinstance(changes, list) else []:
        if not isinstance(ch, dict) or not isinstance(ch.get("group"), str):
            continue
        g, key, value = ch["group"], ch.get("key"), ch.get("value")
        if isinstance(key, str):
            grp = out.get(g)
            grp = dict(grp) if isinstance(grp, dict) else {}
            grp[key] = value
            out[g] = grp
        else:
            out[g] = value
    return _clean_prefs(out) or {}


def _update(changes, user_id=None):
    p = _path_for(user_id)
    if p is None:
        raise PermissionError("Sign in required to save settings.")
    cur = read(user_id=user_id)
    changes = dict(changes)
    if "prefs_changes" in changes:
        cur["prefs"] = _apply_pref_changes(cur.get("prefs"), changes.pop("prefs_changes"))
    from . import config as _cfg
    if _cfg.is_cloud():
        al = (cur.get("prefs") or {}).get("alerts")
        if isinstance(al, dict) and al.get("ntfy_server"):
            from . import alerts as _al
            al["ntfy_server"] = _al.validate_ntfy_server(str(al["ntfy_server"]))
    for k, v in changes.items():
        if k not in DEFAULTS:
            raise ValueError(f"unknown setting: {k}")
        if isinstance(v, str):
            v = v.strip()
            if k == "server_url":
                v = v.rstrip("/")
        if k == "prefs":
            v = _clean_prefs(v)
            if v is None:
                raise ValueError("invalid value for prefs")
        elif not _valid(k, v):
            if k == "sec_email":
                raise ValueError("That doesn't look like an email address.")
            if k == "server_url":
                raise ValueError("Enter a full http:// or https:// address (for example https://stock-terminal.example.ts.net).")
            raise ValueError(f"invalid value for {k}")
        cur[k] = v
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(cur, indent=2), encoding="utf-8")
    tmp.replace(p)
    return cur
