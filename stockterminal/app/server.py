"""Local web API for the Stock Terminal app (served only on 127.0.0.1)."""
import bisect
import datetime as dt
import difflib
import html as html_mod
import json
import re
import os
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path

import anyio
import pandas as pd
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from .. import ai, alerts, allocation, analysis, auth, config, costs, db, quality, dividends, etf, events, intraday, market, own, pf_history, portfolio, quote, screener, sectors, settings, tax, trading212, watchlist, xray
from ..config import DATA_DIR, DB_PATH, ROOT, module_cmd
from ..mapping import INDUSTRY_SIC, ITEMS, is_broker_dealer
from ..metrics import NEEDS_POSITIVE_BASE
from ..segments import clean_label as _clean_seg_label
from . import estimates

STATIC = Path(__file__).parent / "static"
app = FastAPI(title="Stock Terminal")
app.mount("/static", StaticFiles(directory=STATIC), name="static")

_LOCAL = {"127.0.0.1", "localhost", "::1", "testserver"}       # testserver: FastAPI's test client


def _host_of(value):
    from urllib.parse import urlsplit
    try:
        return (urlsplit(value if "//" in value else "//" + value).hostname or "").lower()
    except ValueError:
        return ""


def _allowed_hosts():
    """Hostnames allowed to talk to this server: localhost by default, plus any hostnames explicitly listed in
    STOCKTERMINAL_ALLOWED_HOSTS (comma-separated, e.g. a private Tailscale hostname for cloud hosting)."""
    extra = os.environ.get("STOCKTERMINAL_ALLOWED_HOSTS", "")
    if not extra.strip():
        return _LOCAL
    hosts = set(_LOCAL)
    for part in extra.split(","):
        h = _host_of(part.strip())
        if h:
            hosts.add(h)
    return hosts


_CLOUD_LOCKED_SETTINGS = {"sec_email", "server_url", "daily_update", "earnings_watch", "update_check"}
_RATE_LOCK = threading.Lock()
_RATE_HITS: dict[tuple[str, str], list[float]] = {}


def _require_local() -> None:
    if config.is_cloud():
        raise HTTPException(404, "Not available in cloud mode.")


def _require_cloud() -> None:
    if not config.is_cloud():
        raise HTTPException(404, "Only available in cloud mode.")


def _current_user(request: Request) -> dict | None:
    return getattr(request.state, "user", None)


def _require_user(request: Request) -> dict | None:
    """In local mode: no-op (returns None). In cloud mode: requires an authenticated session."""
    if not config.is_cloud():
        return None
    user = _current_user(request)
    if not user:
        raise HTTPException(401, "Sign in with Google to use this feature.")
    return user


def _require_admin(request: Request) -> dict | None:
    """In local mode: no-op (returns None). In cloud mode: requires an authenticated admin."""
    if not config.is_cloud():
        return None
    user = _require_user(request)
    if user.get("role") != "admin":
        raise HTTPException(403, "Admin access is required for this action.")
    return user


_TRUSTED_PROXIES = {"127.0.0.1", "::1", "testclient"}


def _is_trusted_proxy(request: Request) -> bool:
    peer = (request.client.host if request.client else "") or ""
    return peer in _TRUSTED_PROXIES


def _client_ip(request: Request) -> str:
    if _is_trusted_proxy(request):
        for hdr in ("cf-connecting-ip", "x-forwarded-for"):
            val = request.headers.get(hdr, "").strip()
            if val:
                return val.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "") or "unknown"


def _rate_limit(bucket: str, key: str, limit: int, window_sec: float) -> None:
    now = time.monotonic()
    cutoff = now - window_sec
    with _RATE_LOCK:
        hits = [t for t in _RATE_HITS.get((bucket, key), []) if t > cutoff]
        if len(hits) >= limit:
            _RATE_HITS[(bucket, key)] = hits
            raise HTTPException(429, "Too many requests right now. Please wait a moment and try again.")
        hits.append(now)
        _RATE_HITS[(bucket, key)] = hits


def _download_response(filename: str, raw: bytes, media_type: str) -> Response:
    safe = re.sub(r'["\\\r\n]+', "_", filename)
    return Response(
        content=raw,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{safe}"',
            "X-Export-Filename": safe,
            "Cache-Control": "no-store",
        },
    )


_STATE_CHANGING = {"POST", "PUT", "DELETE", "PATCH"}


@app.middleware("http")
async def only_this_app(request: Request, call_next):
    """The server answers only the app itself (and explicitly allowed cloud hostnames): a web page elsewhere that
    calls this server gets nothing, so it cannot read your portfolio or change it.
    In cloud mode, also enforces strict same-origin CSRF checks on state-changing requests and binds the
    authenticated user's ID into the request context."""
    allowed = _allowed_hosts()
    host = request.headers.get("host")
    origin = request.headers.get("origin")
    host_h = _host_of(host) if host else ""
    if (host and host_h not in allowed) or (origin and origin != "null" and _host_of(origin) not in allowed):
        return Response("Only the Stock Terminal app itself can use this server.", status_code=403)

    cloud = config.is_cloud()
    if cloud and request.method in ("GET", "HEAD"):
        pub_origin = (os.environ.get("STOCKTERMINAL_PUBLIC_ORIGIN") or "").strip().rstrip("/")
        pub_host = _host_of(pub_origin) if pub_origin else ""
        if pub_host and not pub_host.startswith("www.") and host_h == f"www.{pub_host}":
            qs = f"?{request.url.query}" if request.url.query else ""
            return RedirectResponse(f"{pub_origin}{request.url.path}{qs}", status_code=301)

    if cloud and request.method in _STATE_CHANGING:
        sfs = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sfs == "cross-site":
            return Response("Cross-site state-changing request refused.", status_code=403)
        if origin == "null":
            return Response("Missing origin for state-changing request.", status_code=403)
        if origin:
            if host_h and _host_of(origin) != host_h:
                return Response("Origin mismatch.", status_code=403)
        else:
            ref = request.headers.get("referer")
            if ref:
                ref_h = _host_of(ref)
                if ref_h not in allowed or (host_h and ref_h != host_h):
                    return Response("Referer mismatch.", status_code=403)

    path = request.url.path
    user = None
    if cloud and not path.startswith("/static/"):
        raw_tok = request.cookies.get(auth.SESSION_COOKIE)
        if raw_tok:
            try:
                hit, user = auth.get_session_user_cached(raw_tok)
                if not hit:
                    user = await anyio.to_thread.run_sync(auth.get_session_user, raw_tok)
            except Exception:  # noqa: BLE001
                user = None
    request.state.user = user
    if cloud and auth.require_login() and user is None:
        if path.startswith("/api/") and path != "/api/health" and not path.startswith("/api/auth/"):
            from fastapi.responses import JSONResponse
            return JSONResponse(
                {"detail": "Sign in required."},
                status_code=401,
                headers={
                    "Cache-Control": "private, no-store",
                    "Vary": "Cookie",
                    "X-Content-Type-Options": "nosniff",
                    "X-Frame-Options": "DENY",
                    "Referrer-Policy": "same-origin",
                },
            )

    tok = auth.set_current_user_id(user["id"] if user else None)
    try:
        resp = await call_next(request)
    finally:
        auth.reset_current_user_id(tok)

    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    if path.startswith("/static/new/assets/"):
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif path == "/static/logo.svg":
        resp.headers.setdefault("Cache-Control", "public, max-age=86400")
    elif cloud and not path.startswith("/static/"):
        cc = (resp.headers.get("cache-control") or "").lower()
        if "public" not in cc:
            resp.headers["Cache-Control"] = "private, no-store"
            vary = resp.headers.get("vary") or ""
            if "cookie" not in vary.lower():
                resp.headers["Vary"] = f"{vary}, Cookie".lstrip(", ")
    return resp


app.add_middleware(GZipMiddleware, minimum_size=1000)


db.connect().close()  # apply schema migrations / name cleanup once at startup
if not config.is_cloud():
    try:
        alerts.migrate_settings()  # per-stock alert settings of before 2026-11-18 -> one key per stock (alerts.py)
    except Exception:  # noqa: BLE001  the old keys are still read as they are
        pass


# --------------------------------------------------------------------------- authentication (cloud mode)
def _oauth_redirect_uri(request: Request) -> str:
    trusted = _is_trusted_proxy(request)
    origin = auth.public_origin(
        request.url.scheme,
        request.headers.get("host", "127.0.0.1"),
        request.headers.get("x-forwarded-proto", "") if trusted else "",
        request.headers.get("cf-visitor", "") if trusted else "",
    )
    return f"{origin}/api/auth/google/callback"


@app.get("/api/health")
def health_check():
    """Lightweight liveness check for Cloudflare Tunnel / systemd / uptime monitors."""
    from fastapi.responses import JSONResponse
    from .. import __version__
    try:
        with db.read_conn(DB_PATH) as conn:
            conn.execute("SELECT 1").fetchone()
    except Exception:  # noqa: BLE001
        return JSONResponse({"ok": False, "mode": config.app_mode()}, status_code=503,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse({"ok": True, "mode": config.app_mode(), "version": __version__},
                        headers={"Cache-Control": "no-store"})


@app.get("/api/auth/me")
def auth_me(request: Request):
    """Current authentication state (always 200; user=null for guests or local mode)."""
    from fastapi.responses import JSONResponse
    cloud = config.is_cloud()
    user = _current_user(request) if cloud else None
    ai_enabled = bool(ai.status().get("connected"))
    quota = auth.ai_quota_status(user["id"], user["role"]) if (cloud and user and ai_enabled) else None
    etf_count = _meta_cached("etf_count", lambda: (
        q("SELECT COUNT(*) AS n FROM etfs")[0]["n"]
    ))
    payload = {
        "mode": config.app_mode(),
        "oauth_enabled": auth.oauth_configured() if cloud else False,
        "invite_only": auth.invite_only() if cloud else False,
        "require_login": auth.require_login() if cloud else False,
        "ai_enabled": ai_enabled,
        "etf_count": etf_count,
        "user": user,
        "ai_quota": quota,
        "settings": settings.read() if ((not cloud) or (user is not None)) else None,
    }
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})


@app.get("/api/auth/google/start")
def auth_google_start(request: Request, next: str = "/"):
    _require_cloud()
    try:
        url = auth.start_google_oauth(redirect_uri=_oauth_redirect_uri(request), next_path=next)
    except auth.AuthError as e:
        raise HTTPException(e.status_code, str(e))
    return RedirectResponse(url, status_code=302, headers={"Cache-Control": "no-store"})


@app.get("/api/auth/google/callback")
def auth_google_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    import urllib.parse
    _require_cloud()
    if error:
        code_q = urllib.parse.quote("cancelled" if error == "access_denied" else "oauth_failed")
        return RedirectResponse(f"/?auth_error={code_q}", status_code=302, headers={"Cache-Control": "no-store"})
    try:
        _, raw_token, next_path = auth.complete_google_oauth(
            code=code,
            state=state,
            redirect_uri=_oauth_redirect_uri(request),
            user_agent=request.headers.get("user-agent", ""),
        )
    except auth.AuthError as e:
        code_q = urllib.parse.quote(e.code or "auth_error")
        return RedirectResponse(f"/?auth_error={code_q}", status_code=302, headers={"Cache-Control": "no-store"})

    resp = RedirectResponse(next_path, status_code=302, headers={"Cache-Control": "no-store"})
    trusted = _is_trusted_proxy(request)
    secure = auth.is_https_request(
        request.url.scheme,
        request.headers.get("x-forwarded-proto", "") if trusted else "",
        request.headers.get("cf-visitor", "") if trusted else "",
    )
    resp.set_cookie(
        key=auth.SESSION_COOKIE,
        value=raw_token,
        max_age=auth.SESSION_TTL_DAYS * 86400,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    return resp


@app.post("/api/auth/logout")
def auth_logout(request: Request):
    from fastapi.responses import JSONResponse
    raw_tok = request.cookies.get(auth.SESSION_COOKIE)
    if raw_tok:
        try:
            auth.delete_session(raw_tok)
        except Exception:  # noqa: BLE001
            pass
    resp = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
    resp.delete_cookie(auth.SESSION_COOKIE, path="/")
    return resp


def _catch_up():
    """If the daily update (normally the 07:00 scheduled task) has not run today, run it now in the
    background, a little after start so the first page loads first. daily.py's lock file prevents two runs."""
    from .. import daily
    time.sleep(20)
    if daily.due_today():
        subprocess.Popen(module_cmd("stockterminal.daily"), cwd=ROOT,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


_ticker_list_lock = threading.Lock()


def _ensure_ticker_list():
    """Search needs the SEC's list of every company (table tickers). A fresh install has none until something
    loads it, so search found nothing ("NVDA: not found"). Load it now when it is missing (one ~1 MB download)."""
    if not _ticker_list_lock.acquire(blocking=False):
        return
    try:
        conn = db.connect()
        try:
            if conn.execute("SELECT 1 FROM tickers LIMIT 1").fetchone() is None:
                from .. import sec
                sec.load_tickers(conn)
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001 - offline or SEC refused: tried again at the next start or email change
        print(f"SEC company list: {e}")
    finally:
        _ticker_list_lock.release()


@app.on_event("startup")
def _start_catch_up():
    if os.environ.get("STOCKTERMINAL_SELFTEST"):
        # the self-test starts this server on the real data folder only to check that pages answer. It must not
        # start the daily update or the ratio recalculation there: the recalculation made /api/screener too slow,
        # the self-test failed, the app update rolled back, and the next update tried again, without end
        return
    threading.Thread(target=_ensure_ticker_list, daemon=True).start()
    threading.Thread(target=_ratios_upgrade, daemon=True).start()
    if not config.is_cloud():
        # In cloud mode, systemd timers (stockterminal-daily.timer & stockterminal-earnings.timer) own background jobs.
        threading.Thread(target=_catch_up, daemon=True).start()
        threading.Thread(target=_earnings_watch_loop, daemon=True).start()


def _earnings_watch_loop():
    """The earnings watch normally runs every 5 minutes as a scheduled task. There is one such task per PC, and it
    works on one copy's data (say the installed app). Any other copy that is open (a git test copy, or a Mac or
    Linux copy without the task) would never notice results, so while the app is open it runs the watch itself
    whenever the last run of this copy is more than 8 minutes old. Copies whose task runs do nothing extra."""
    from .. import earnings_watch
    time.sleep(60)                                     # let the first pages load first
    while True:
        try:
            last = earnings_watch.LAST_RUN.stat().st_mtime if earnings_watch.LAST_RUN.exists() else 0
            if time.time() - last > 8 * 60:
                subprocess.Popen(module_cmd("stockterminal.earnings_watch"), cwd=ROOT, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception as e:  # noqa: BLE001 - tried again in 5 minutes
            print(f"earnings watch: {e}")
        time.sleep(5 * 60)


def _ratios_upgrade():
    """Data from a starter pack or copy made by older code gets its ratios recalculated once (metrics.py)."""
    try:
        from .. import metrics
        if metrics.recalc_if_outdated():
            conn = db.connect()
            try:
                db.bump_data_version(conn)
            finally:
                conn.close()
            screener.invalidate()                   # the Screener / Sectors table is built again
    except Exception as e:  # noqa: BLE001
        print(f"ratios upgrade: {e}")

# --------------------------------------------------------------------------- catalogs
METRICS = [
    # (key, label, group, format)
    ("revenue_yoy", "Revenue growth", "Growth", "pct"),
    ("gross_profit_yoy", "Gross profit growth", "Growth", "pct"),
    ("operating_income_yoy", "Operating income growth", "Growth", "pct"),
    ("ebitda_yoy", "EBITDA growth", "Growth", "pct"),
    ("net_income_yoy", "Net income growth", "Growth", "pct"),
    ("eps_diluted_yoy", "EPS growth", "Growth", "pct"),
    ("operating_cf_yoy", "Operating cash flow growth", "Growth", "pct"),
    ("fcf_yoy", "Free cash flow growth", "Growth", "pct"),
    ("dps_yoy", "Dividend per share growth", "Growth", "pct"),
    ("shares_diluted_yoy", "Share count change", "Growth", "pct"),
    ("revenue_cagr_3y", "Revenue CAGR 3Y", "Growth (CAGR)", "pct"),
    ("revenue_cagr_5y", "Revenue CAGR 5Y", "Growth (CAGR)", "pct"),
    ("revenue_cagr_10y", "Revenue CAGR 10Y", "Growth (CAGR)", "pct"),
    ("operating_income_cagr_5y", "Operating income CAGR 5Y", "Growth (CAGR)", "pct"),
    ("net_income_cagr_5y", "Net income CAGR 5Y", "Growth (CAGR)", "pct"),
    ("eps_diluted_cagr_3y", "EPS CAGR 3Y", "Growth (CAGR)", "pct"),
    ("eps_diluted_cagr_5y", "EPS CAGR 5Y", "Growth (CAGR)", "pct"),
    ("eps_diluted_cagr_10y", "EPS CAGR 10Y", "Growth (CAGR)", "pct"),
    ("fcf_cagr_5y", "FCF CAGR 5Y", "Growth (CAGR)", "pct"),
    ("dps_cagr_5y", "Dividend CAGR 5Y", "Growth (CAGR)", "pct"),
    ("gross_margin", "Gross margin", "Margins", "pct"),
    ("operating_margin", "Operating margin", "Margins", "pct"),
    ("ebitda_margin", "EBITDA margin", "Margins", "pct"),
    ("net_margin", "Net margin", "Margins", "pct"),
    ("fcf_margin", "FCF margin", "Margins", "pct"),
    ("rnd_to_revenue", "R&D / revenue", "Margins", "pct"),
    ("sbc_to_revenue", "Stock comp / revenue", "Margins", "pct"),
    ("capex_to_revenue", "Capex / revenue", "Margins", "pct"),
    ("effective_tax_rate", "Effective tax rate", "Margins", "pct"),
    ("roe", "Return on equity (ROE)", "Returns", "pct"),
    ("roa", "Return on assets (ROA)", "Returns", "pct"),
    ("roic", "Return on invested capital (ROIC)", "Returns", "pct"),
    ("net_cash", "Net cash (debt)", "Balance sheet", "usd"),
    ("net_debt_ebitda", "Net debt / EBITDA", "Balance sheet", "x"),
    ("debt_to_equity", "Debt / equity", "Balance sheet", "x"),
    ("current_ratio", "Current ratio", "Balance sheet", "x"),
    ("fcf_per_share", "FCF per share", "Per share", "usdps"),
    ("revenue_per_share", "Revenue per share", "Per share", "usdps"),
    ("book_value_per_share", "Book value per share", "Per share", "usdps"),
    ("capital_returned", "Buybacks + dividends", "Capital return", "usd"),
    ("capital_returned_to_fcf", "Capital returned / FCF", "Capital return", "pct"),
    ("payout_ratio", "Dividend payout ratio", "Capital return", "pct"),
    # banks only (computed only when the company is a bank)
    ("net_interest_income_yoy", "Net interest income growth", "Bank", "pct"),
    ("noninterest_income_yoy", "Fee income growth", "Bank", "pct"),
    ("pre_provision_profit_yoy", "Pre-provision profit growth", "Bank", "pct"),
    ("efficiency_ratio", "Efficiency ratio (costs / revenue)", "Bank", "pct"),
    ("nii_share_of_revenue", "Net interest income / revenue", "Bank", "pct"),
    ("nii_to_assets", "Net interest income / assets", "Bank", "pct"),
    ("provision_to_loans", "Provisions / loans", "Bank", "pct"),
    ("loans_to_deposits", "Loans / deposits", "Bank", "pct"),
    ("equity_to_assets", "Equity / assets", "Bank", "pct"),
    ("rotce", "Return on tangible equity (ROTCE)", "Bank", "pct"),
    ("tangible_book_value_per_share", "Tangible book value per share", "Bank", "usdps"),
    # insurers only
    ("loss_ratio", "Loss ratio (claims / premiums)", "Insurance", "pct"),
    ("premiums_earned_yoy", "Premiums earned growth", "Insurance", "pct"),
    ("investment_income_to_revenue", "Investment income / revenue", "Insurance", "pct"),
    # REITs only
    ("ffo_yoy", "FFO growth", "REIT", "pct"),
    ("ffo_per_share_yoy", "FFO per share growth", "REIT", "pct"),
    ("ffo_margin", "FFO / revenue", "REIT", "pct"),
    ("ffo_payout_ratio", "Dividends / FFO", "REIT", "pct"),
]
VALUATION = [
    ("pe_ttm", "P/E", "x"), ("ps_ttm", "P/S", "x"), ("pfcf_ttm", "P/FCF", "x"), ("pocf_ttm", "P/OCF", "x"),
    ("ev_ebitda_ttm", "EV/EBITDA", "x"), ("ev_sales_ttm", "EV/Sales", "x"), ("pb", "P/B", "x"),
    ("earnings_yield", "Earnings yield", "pct"), ("fcf_yield", "FCF yield", "pct"),
    ("dividend_yield", "Dividend yield", "pct"), ("market_cap", "Market cap", "usd"),
    ("enterprise_value", "Enterprise value", "usd"), ("p_ffo_ttm", "P/FFO (REIT)", "x"),
]
VALUATION_KEYS = {k for k, _, _ in VALUATION}
ANALYST_FIELDS = [
    ("forward_pe", "Forward P/E", "x"), ("target_upside", "Price target upside", "pct"),
    ("rev_growth_next", "Est. revenue growth, next FY", "pct"), ("eps_growth_next", "Est. EPS growth, next FY", "pct"),
    ("peg", "PEG ratio", "x"), ("rating_mean", "Analyst rating (1 = strong buy, 5 = strong sell)", "num"),
]
KIND_FMT = {"flow": "usd", "instant": "usd", "shares": "shares", "shares_instant": "shares",
            "eps": "usdps", "per_share": "usdps"}
BOLD = {"net_interest_income", "pre_provision_profit", "deposits", "loans", "real_estate_properties_net",
        "revenue", "gross_profit", "operating_income", "net_income", "eps_diluted", "total_assets",
        "total_liabilities", "total_equity", "operating_cf", "fcf", "total_debt", "cash_and_sti"}
STATEMENT_NAMES = {"income": "Income statement", "balance": "Balance sheet", "cashflow": "Cash flow"}
BREAKDOWNS = {"product": "Products & services", "business_segment": "Business segments",
              "geography": "Geography"}


def q(sql, params=()):
    return db.read_query(sql, params, path=DB_PATH)


def _has_ticker(t: str) -> bool:
    for tbl in ("companies", "etfs", "prices", "tickers"):
        try:
            if q(f"SELECT 1 FROM {tbl} WHERE ticker=? LIMIT 1", (t,)):
                return True
        except sqlite3.Error:
            pass
    return False


def _resolve_ticker(ticker: str) -> str:
    """Upper-case ticker; normalize dotted NYSE class-share aliases (BRK.B -> BRK-B, BF.B -> BF-B)
    when the dotted form is not in the database and the hyphenated form is."""
    t = (ticker or "").strip().upper()
    if not t or "." not in t:
        return t
    for tbl in ("companies", "etfs", "prices"):
        try:
            if q(f"SELECT 1 FROM {tbl} WHERE ticker=? LIMIT 1", (t,)):
                return t
        except sqlite3.Error:
            pass
    alt = t.replace(".", "-")
    if _has_ticker(alt):
        return alt
    return t


def company(ticker):
    t = _resolve_ticker(ticker)
    rows = q("SELECT * FROM companies WHERE ticker=?", (t,))
    if rows:
        rows[0]["name"] = rows[0].get("display_name") or db.readable_name(rows[0]["name"])
        rows[0]["sector"] = db.sector_of(rows[0].get("sector"), rows[0].get("sic"))
    return rows[0] if rows else None


def cik_of(ticker):
    c = company(ticker)
    if not c:
        raise HTTPException(404, f"{ticker} is not loaded")
    return c["cik"]


def cq_date(cq):
    """'2026Q3' -> '2026-09-30' (calendar quarter end)."""
    y, n = int(cq[:4]), int(cq[-1])
    return f"{y}-{['03-31', '06-30', '09-30', '12-31'][n - 1]}"


def period_label(ptype, fy, fq):
    if ptype == "FY":
        return f"FY{fy}"
    if fq and fq >= 5:      # a quarter of a transition period (change of fiscal year: Ferguson 2025, FedEx 2026)
        return f"{'TTM ' if ptype == 'TTM' else ''}Q{fq - 4} transition FY{str(fy)[2:]}"
    if ptype == "Q":
        return f"Q{fq} FY{str(fy)[2:]}"
    return f"TTM Q{fq} FY{str(fy)[2:]}"


# --------------------------------------------------------------------------- data-quality flags
_flag_cache: dict[int, tuple[int, dict]] = {}


def _pack_flags(flags: dict) -> list:
    return [[k[0], k[1], k[2], k[3], msg] for k, msg in flags.items()]


def _unpack_flags(packed) -> dict:
    return {(r[0], r[1], r[2], r[3]): r[4] for r in (packed or ())}


def _compute_flags(cik) -> dict:
    from .. import validate
    uri = f"file:{DB_PATH.resolve().as_posix()}?mode=ro"
    c = sqlite3.connect(uri, uri=True, timeout=30) if DB_PATH.exists() else sqlite3.connect(DB_PATH, timeout=30)
    try:
        db.attach_raw(c, readonly=True)
        fin = pd.read_sql_query("SELECT * FROM financials WHERE cik=?", c, params=(cik,))
        flags = {}
        if not fin.empty:
            ch = validate.checks(c, cik, fin)
            for r in ch[~ch.ok].itertuples():
                m = re.match(r"FY (\d{4}) (\w+)", r.period)
                if r.check.startswith("Q1..Q4") and m:
                    y, item = int(m.group(1)), m.group(2)
                    msg = f"Quarters do not add up to the full year ({r.detail}), usually a restatement"
                    flags[(item, "FY", y, None)] = msg
                    for k in (1, 2, 3, 4):
                        flags[(item, "Q", y, k)] = msg
                m2 = re.match(r"(FY|Q) \(?(\d{4})(?:, (\d))?", r.period)
                if m2 and not r.check.startswith("Q1..Q4"):
                    ptype, y, fq = m2.group(1), int(m2.group(2)), m2.group(3)
                    items = {"GP = Rev - COGS": ["gross_profit"], "NI = pretax - tax": ["net_income"],
                             "NI (IS) = NI (cash flow)": ["net_income"], "no gaps": []}.get(
                        r.check, ["total_assets", "total_liabilities", "total_equity"])
                    for it in items:
                        flags[(it, ptype, y, int(fq) if fq else None)] = f"Check '{r.check}' failed ({r.detail})"
            _, m = validate.segment_check(c, cik)
            if len(m):
                for r in m[(m.item == "revenue") & (m["diff_%"].abs() > 0.5)].to_dict("records"):
                    fq = None if pd.isna(r["fiscal_quarter"]) else int(r["fiscal_quarter"])
                    flags[(f"seg:{r['breakdown']}", r["period_type"], int(r["fiscal_year"]), fq)] = (
                        f"Segments add up to {r['sum'] / 1e9:,.1f}B vs total revenue {r['total'] / 1e9:,.1f}B "
                        f"({r['diff_%']:+.1f}%), usually a reorganisation or unallocated corporate revenue")
        return flags
    finally:
        c.close()


def _persist_flags(ticker: str, packed: list) -> None:
    """Attach computed validation flags onto the ticker's persisted `company_snapshot` row (best-effort)."""
    t = ticker.upper()
    sver = db.screener_version(path=DB_PATH)
    with _snap_lock:
        hit = _snap_mem.get(t)
        if hit is not None:
            snap = dict(hit[1], flags=packed)
            _snap_mem[t] = (hit[0], snap)
    try:
        rows = q("SELECT payload FROM company_snapshot WHERE ticker=?", (t,))
        if not rows:
            return
        snap = json.loads(rows[0]["payload"])
        snap["flags"] = packed
        _save_company_snapshots({t: snap}, sver)
    except Exception:  # noqa: BLE001
        pass


def flags_for(cik, ticker: str | None = None):
    """{(item, ptype, fy, fq): message} from the validation checks. Cached in RAM (keyed by data_version)
    and persisted inside `company_snapshot` so Compare, Financials, and Segments stay fast across restarts."""
    dv = db.data_version(path=DB_PATH)
    hit = _flag_cache.get(cik)
    if hit and hit[0] == dv:
        return hit[1]
    t = ticker.upper() if ticker else None
    if t is None:
        r = q("SELECT ticker FROM companies WHERE cik=? AND ticker IS NOT NULL LIMIT 1", (cik,))
        t = r[0]["ticker"].upper() if r else None
    if t:
        snaps = _get_company_snapshots([t])
        snap = snaps.get(t) or {}
        if "flags" in snap:
            flags = _unpack_flags(snap["flags"])
            if len(_flag_cache) > 800:
                _flag_cache.clear()
            _flag_cache[cik] = (dv, flags)
            return flags
    flags = _compute_flags(cik)
    if len(_flag_cache) > 800:
        _flag_cache.clear()
    _flag_cache[cik] = (dv, flags)
    if t:
        _persist_flags(t, _pack_flags(flags))
    return flags


# --------------------------------------------------------------------------- search
_tickers = {"stamp": None, "rows": []}
_tickers_lock = threading.Lock()


def _ticker_rows():
    stamp = db.data_version(path=DB_PATH)
    if _tickers["stamp"] == stamp and _tickers["rows"]:
        return _tickers["rows"]
    with _tickers_lock:
        if _tickers["stamp"] == stamp and _tickers["rows"]:
            return _tickers["rows"]
        rows = q("SELECT ticker, name, cik FROM tickers")
        sec_listed = {r["ticker"] for r in rows}
        # loaded = read from the SEC (companies), or is a fund / non-SEC ticker with prices. A company in the SEC list with prices
        # only (a load that could not reach the SEC) counts as not loaded, so opening it loads it properly.
        # Recursive skip-scan on PK (ticker, date) does ~567 index seeks instead of scanning 4.8M price rows.
        price_tickers = {r["t"] for r in q(
            "WITH RECURSIVE pt(t) AS ("
            "  SELECT MIN(ticker) FROM prices "
            "  UNION ALL "
            "  SELECT (SELECT MIN(ticker) FROM prices WHERE ticker > pt.t) FROM pt WHERE pt.t IS NOT NULL"
            ") SELECT t FROM pt WHERE t IS NOT NULL"
        )}
        loaded = {r["ticker"] for r in q("SELECT ticker FROM companies WHERE ticker IS NOT NULL")} | \
                 {r["ticker"] for r in q("SELECT ticker FROM etfs")} | \
                 (price_tickers - sec_listed)
        nice = {r["ticker"]: r["display_name"] for r in q("SELECT ticker, display_name FROM companies "
                                                         "WHERE display_name IS NOT NULL AND ticker IS NOT NULL")}
        for r in rows:
            r["name"] = nice.get(r["ticker"]) or db.readable_name(r["name"])
            r["loaded"] = r["ticker"] in loaded
            r["_n"] = (r["name"] or "").lower()
        known = {r["ticker"] for r in rows}
        etfs = {r["ticker"]: r["name"] for r in q("SELECT ticker, name FROM etfs")}
        for t in loaded - known:               # e.g. ETFs loaded with prices only
            rows.append(dict(ticker=t, name=etfs.get(t) or t, cik=None, loaded=True, _n=(etfs.get(t) or t).lower()))
            known.add(t)
        for t, n in etf.POPULAR.items():        # well-known funds, findable by name before they are loaded
            if t not in known:
                rows.append(dict(ticker=t, name=n, cik=None, loaded=False, _n=n.lower(), popular=True))
        for r in rows:
            r["etf"] = r["ticker"] in etfs or bool(r.get("popular"))
            if etfs.get(r["ticker"]):      # Yahoo's fund name reads better than the SEC's upper case
                r["name"] = etfs[r["ticker"]]
                r["_n"] = r["name"].lower()
        _tickers.update(stamp=stamp, rows=rows)
        return _tickers["rows"]


@app.get("/api/find")
def find(q: str = "", limit: int = 12):
    return _search(q, limit)


_SUFFIX = re.compile(r"[,.]|\b(inc|corp|corporation|co|company|ltd|limited|plc|holdings?|group|the|n\.?v|s\.?a|llc|lp)\b")


# brand names people type that are not in the company's official name
ALIASES = {"google": "GOOGL", "youtube": "GOOGL", "facebook": "META", "instagram": "META", "whatsapp": "META",
           "jp morgan": "JPM", "jpmorgan": "JPM", "coca cola": "KO", "coke": "KO", "pepsi": "PEP", "walmart": "WMT",
           "tsmc": "TSM", "berkshire": "BRK-B", "disney": "DIS", "mcdonalds": "MCD", "exxon": "XOM",
           "j&j": "JNJ", "johnson and johnson": "JNJ", "p&g": "PG", "amd": "AMD", "intel": "INTC", "tesla": "TSLA"}


def _core_name(n):
    return " ".join(_SUFFIX.sub(" ", n).split())


def _search(text, limit):
    text = text.strip()
    rows = _ticker_rows()
    if not text:
        return [dict(ticker=r["ticker"], name=r["name"], loaded=True, etf=r["etf"]) for r in rows if r["loaded"]][:limit]
    t, low = text.upper(), text.lower()
    core = _core_name(low)
    m = re.fullmatch(r"([A-Z]{1,5})\s*[./\s]\s*([A-Z]{1,2})", t)
    if m and any(r["ticker"] == f"{m[1]}-{m[2]}" for r in rows):
        t = f"{m[1]}-{m[2]}"                     # BRK.B, BRK/B or "brk b": how other sites write BRK-B
        low = t.lower()
    scored = []
    name_hit = False
    alias = ALIASES.get(" ".join(low.replace("-", " ").replace("'", "").split()))
    for r in rows:
        s = 0
        if r["ticker"] == t:
            s = 100
        elif alias and r["ticker"] == alias:
            s = 95
        elif r["ticker"].startswith(t):
            s = 80 - len(r["ticker"])
        elif r["_n"].startswith(low):
            s = 70
        elif f" {low}" in f" {r['_n']}":
            s = 60
        elif low in r["_n"]:
            s = 45
        elif len(core) >= 4:
            # typos ("nvdia"): compare without words like "inc" that every name has ("apple inc" is not "people inc")
            ratio = difflib.SequenceMatcher(None, core, _core_name(r["_n"])[:len(core) + 3]).ratio()
            if ratio > 0.75:
                s = 30 * ratio
                name_hit = name_hit or ratio > 0.85          # a clear typo of a name ("nvdia")
        if s:
            name_hit = name_hit or 60 <= s <= 70 or s == 95   # the text is (the start of) a word in a name
            scored.append((s + (25 if r["loaded"] else 0), s, r))
    if any(base >= 60 for _, base, _ in scored):
        # real hits found: leave out the middle of a word ("apple" in "Pineapple") and the typo guesses
        scored = [x for x in scored if x[1] >= 60]
    scored = [(sc, r) for sc, _, r in scored]
    scored.sort(key=lambda x: -x[0])
    out = [dict(ticker=r["ticker"], name=r["name"], loaded=r["loaded"], etf=r["etf"]) for _, r in scored[:limit]]
    # offer an unknown ticker only when the text looks like one, not when it is part of a company name
    # (US tickers have at most 5 letters plus a share class: "GOOGLE" is a name, not a ticker)
    # A five-letter word with companies found for it is a typo of a name ("appel"), not a fund (VFIAX)
    typo = len(t) == 5 and bool(out)
    if re.fullmatch(r"[A-Z]{1,5}([.\-][A-Z]{1,2})?", t) and not name_hit and not typo and not any(o["ticker"] == t for o in out):
        out.append(dict(ticker=t, name=f"Not found. Load {t} as an ETF or fund (prices only)", loaded=False))
    return out


def _norm_ticker(ticker):
    """BRK.B -> BRK-B when that is the ticker we know (SEC and Yahoo write share classes with a dash)."""
    t = ticker.strip().upper()
    m = re.fullmatch(r"([A-Z]{1,5})\s*[./\s]\s*([A-Z]{1,2})", t)
    if m and any(r["ticker"] == f"{m[1]}-{m[2]}" for r in _ticker_rows()):
        return f"{m[1]}-{m[2]}"
    return t


# --------------------------------------------------------------------------- loading new tickers
_jobs = {}


def _run_job(ticker, module="stockterminal.fetch"):
    job = _jobs[ticker]
    cmd = module_cmd(module, ticker, unbuffered=True)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    p = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, creationflags=flags)
    for line in p.stdout:
        job["lines"].append(line.rstrip())
    p.wait()
    job["state"] = "done" if p.returncode == 0 else "error"
    job["finished"] = time.time()


@app.post("/api/client-error")
def client_error(body: dict, request: Request):
    """An error on a page of the screen (it shows "Something went wrong" instead of a blank window):
    kept in data/logs/app_errors.log, newest at the bottom, so it can be looked up afterwards."""
    if config.is_cloud():
        _rate_limit("client_error", _client_ip(request), limit=10, window_sec=60)
    log = DATA_DIR / "logs" / "app_errors.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    if log.exists() and log.stat().st_size > 1_000_000:          # keep it small: start again after ~1 MB
        log.replace(log.with_suffix(".old.log"))
    with log.open("a", encoding="utf-8") as f:
        f.write(f"{dt.datetime.now():%Y-%m-%d %H:%M:%S}  {str(body.get('page', ''))[:200]}\n"
                f"  {str(body.get('message', ''))[:1000]}\n{str(body.get('stack', ''))[:6000]}\n\n")
    return {"ok": True}


@app.exception_handler(Exception)
async def _server_error(request, exc):
    """Any request that fails: logged for "Report a problem" (stockterminal/report.py), then the usual 500."""
    from fastapi.responses import JSONResponse
    try:
        from .. import report
        report.log_error(f"{request.method} {request.url.path}", exc)
    except Exception:  # noqa: BLE001 - logging must never hide the real error
        pass
    detail = "Internal server error." if config.is_cloud() else f"{type(exc).__name__}: {str(exc)[:300]}"
    return JSONResponse({"detail": detail}, status_code=500)


@app.get("/api/report")
def problem_report(page: str = "", note: str = ""):
    """Settings > About > Report a problem: the report text to read, copy or open as a GitHub issue. Never sent by itself."""
    _require_local()
    from .. import report
    return report.build(page or None, note or None)


@app.post("/api/load/{ticker}")
def load(ticker: str, request: Request, _admin: dict | None = Depends(_require_admin)):
    if config.is_cloud():
        _rate_limit("load", (_admin or {}).get("id") or _client_ip(request), limit=12, window_sec=600)
    t = _norm_ticker(ticker)
    if _jobs.get(t, {}).get("state") == "running":
        return _jobs[t]
    _jobs[t] = dict(ticker=t, state="running", lines=[], started=time.time())
    threading.Thread(target=_run_job, args=(t,), daemon=True).start()
    return _jobs[t]


_index_jobs = {}


@app.post("/api/load-index/{name}")
def load_index_start(name: str):
    """Home "Get started": load a list of companies in the background, the same job as "Load S&P 500.bat"
    (resumable: starting it again continues where it stopped)."""
    _require_local()
    if name not in ("popular", "sp500"):
        raise HTTPException(404, "unknown list")
    j = _index_jobs.get(name)
    if not (j and j["proc"].poll() is None):
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        args = module_cmd("stockterminal.load_index", name, *(["--no-backfill"] if name == "popular" else []), unbuffered=True)
        _index_jobs[name] = dict(proc=subprocess.Popen(args, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                                       creationflags=flags), started=time.time())
    return load_index_status(name)


@app.get("/api/load-index/{name}")
def load_index_status(name: str):
    from .. import load_index as li
    try:
        tickers = li.index_tickers(name) if name in li.BUILTIN or (li.INDEX_DIR / f"{name}.csv").exists() else []
    except SystemExit:
        tickers = []
    counts = li.Progress(name).counts(tickers) if tickers else {}
    j = _index_jobs.get(name)
    done = sum(v for k, v in counts.items() if k not in ("todo", "failed"))
    return dict(name=name, running=bool(j and j["proc"].poll() is None), total=len(tickers), done=done,
                failed=counts.get("failed", 0))


@app.get("/api/job/{ticker}")
def job(ticker: str):
    return _jobs.get(_norm_ticker(ticker), dict(state="none", lines=[]))


# --------------------------------------------------------------------------- keeping a ticker up to date
_last_update = {}  # ticker -> the result of its last update (for a click that had to wait for it)
_updating = {}     # ticker -> lock, so two clicks / tabs never update the same ticker at once


@app.post("/api/update/{ticker}")
def update_one(ticker: str, request: Request, force: int = 0):
    """force=1 (refresh button): live quote (cache bypassed), prices + daily valuation, analyst snapshot.
    force=0 (opening a page): only what is stale - prices older than the last trading day, analyst data
    older than 6 h. Both start the SEC check in the background when a new filing is due."""
    if config.is_cloud():
        if force:
            admin = _require_admin(request)
            _rate_limit("update_force", (admin or {}).get("id") or _client_ip(request), limit=20, window_sec=600)
        else:
            user = _current_user(request)
            if not user or user.get("role") != "admin":
                return dict(ticker=ticker.upper(), steps={}, seconds=0.0,
                            sec=dict(due=False, running=False, rules=False))
    from concurrent.futures import ThreadPoolExecutor
    from .. import update as up
    t = ticker.upper()
    lock = _updating.setdefault(t, threading.Lock())
    if not lock.acquire(blocking=False):
        lock.acquire()              # someone else is updating: wait for it and report its result
        lock.release()
        # the refresh button pressed while the page's automatic check ran: that check may have skipped the
        # prices, so run the forced update now instead of reporting nothing (it looked like nothing happened)
        if force:
            return update_one(ticker, request, force)
        return {**_last_update.get(t, dict(ticker=t, steps={})), "waited": True, "sec": _sec_state(t)}
    try:
        t0 = time.time()
        qt = quote.get_quote(t, refresh=bool(force))
        if qt is None and quote.status() == "offline":
            # no internet: each Yahoo / SEC step would wait for its own time-outs (6 to 11 s per page);
            # say so at once and keep showing the stored data
            steps = {"prices": dict(ok=False, error="offline", seconds=0.0)}
            _last_update[t] = dict(ticker=t, steps=steps, seconds=round(time.time() - t0, 2))
            return dict(ticker=t, steps=steps, seconds=round(time.time() - t0, 2), offline=True,
                        sec=dict(due=False, reason="offline", **_sec_state(t)))
        conn = up.connect()
        try:
            do_prices = force or up.prices_due(conn, t, qt)
            do_analyst = bool(company(t)) and (force or up.analyst_due(conn, t))
            sec_due, sec_reason = up.sec_due(conn, t)
        finally:
            conn.close()

        def run(name, fn):
            c = up.connect()
            try:
                return name, up.step(c, t, name, lambda: fn(c, t))
            finally:
                c.close()
        jobs = ([("prices", up.update_prices)] if do_prices else []) + \
               ([("analyst", up.update_analyst)] if do_analyst else [])
        with ThreadPoolExecutor(max_workers=2) as ex:      # the two Yahoo sources in parallel
            steps = dict(ex.map(lambda j: run(*j), jobs))
        if sec_due and _jobs.get(t, {}).get("state") != "running":
            _jobs[t] = dict(ticker=t, state="running", lines=[], started=time.time(), kind="sec")
            threading.Thread(target=_run_job, args=(t, "stockterminal.update"), daemon=True).start()
        elif force and _jobs.get(t, {}).get("state") != "running" and _rules_outdated(t):
            # statements made with older data rules (new lines since): recalculate them in the background,
            # the page reloads when it is done, as after a new filing
            _jobs[t] = dict(ticker=t, state="running", lines=[], started=time.time(), kind="sec", rules=True)
            threading.Thread(target=_run_job, args=(t, "stockterminal.standardize"), daemon=True).start()
        _last_update[t] = dict(ticker=t, steps=steps, seconds=round(time.time() - t0, 2))
        return dict(ticker=t, steps=steps, seconds=round(time.time() - t0, 2),
                    sec=dict(due=sec_due, reason=sec_reason, **_sec_state(t)))
    finally:
        lock.release()


def _rules_outdated(t):
    c = company(t)
    if not c or not c.get("cik") or not c.get("has_financials", True):
        return False
    from .. import standardize
    conn = db.connect()
    try:
        return standardize.rules_outdated(conn, c["cik"])
    finally:
        conn.close()


def _sec_state(t):
    j = _jobs.get(t) or {}
    running = j.get("state") == "running" and j.get("kind") == "sec"
    return dict(running=running, rules=running and bool(j.get("rules")))


# --------------------------------------------------------------------------- company & prices
def latest_by_item(table, col, cik, ptype, keys):
    ph = ",".join("?" * len(keys))
    rows = q(f"SELECT {col} AS k, value, end_date FROM {table} t WHERE cik=? AND period_type=? AND {col} IN ({ph}) "
             f"AND end_date=(SELECT MAX(end_date) FROM {table} t2 WHERE t2.cik=t.cik AND t2.{col}=t.{col} "
             f"AND t2.period_type=t.period_type)", (cik, ptype, *keys))
    # an item the company stopped reporting keeps its last (old) value: show nothing rather than
    # a number from years ago next to this year's numbers (Berkshire's last tagged cash is from 2017)
    newest = q(f"SELECT MAX(end_date) d FROM {table} WHERE cik=? AND period_type=?", (cik, ptype))
    if newest and newest[0]["d"]:
        cutoff = (dt.date.fromisoformat(newest[0]["d"]) - dt.timedelta(days=400)).isoformat()
        rows = [r for r in rows if r["end_date"] >= cutoff and
                (r["k"] not in NEEDS_POSITIVE_BASE or r["end_date"] == newest[0]["d"])]
    return {r["k"]: r["value"] for r in rows}


# --------------------------------------------------------------------------- live (regular-session) price
# Multiples whose numerator is the price / market cap scale with price; yields scale inversely.
SCALE = ("close", "market_cap", "pe_ttm", "ps_ttm", "pfcf_ttm", "pocf_ttm", "pb", "p_ffo_ttm", "p_ffo")
INVERSE = ("earnings_yield", "fcf_yield", "dividend_yield")


def regular_price(qt):
    """(price, NY date, live?) of the REGULAR session from a quote. Never pre/post/overnight."""
    r = (qt or {}).get("regular") or {}
    if not r.get("price") or not r.get("time"):
        return None
    from ..update import last_trading_day
    return r["price"], last_trading_day(qt), qt.get("market_state") == "REGULAR"


def live_valuation(row, price):
    """Stored valuation row re-priced at `price`: the denominators (EPS, sales, book, FCF, debt, cash)
    stay as of that row, only the price changes. Exact, because every stored ratio is linear in price."""
    if not row or not row.get("close") or not price:
        return row
    f = price / row["close"]
    out = dict(row)
    for k in SCALE:
        if out.get(k) is not None:
            out[k] = out[k] * f
    for k in INVERSE:
        if out.get(k) is not None:
            out[k] = out[k] / f
    if row.get("enterprise_value") is not None and row.get("market_cap") is not None:
        ev = row["enterprise_value"] + out["market_cap"] - row["market_cap"]
        for k in ("ev_ebitda_ttm", "ev_sales_ttm"):
            if row.get(k) is not None and row["enterprise_value"]:
                out[k] = row[k] * ev / row["enterprise_value"] if ev > 0 else None
        out["enterprise_value"] = ev
    return out


# --------------------------------------------------------------------------- company snapshots & live overlay
_snap_mem: dict[str, tuple[int, dict]] = {}
_snap_mem_dv: int = -1
_snap_lock = threading.Lock()
_snap_inflight: dict[str, threading.Event] = {}
_snap_bg: set[str] = set()
_meta_cache: dict[tuple, object] = {}


def _meta_cached(key, fn):
    ver = db.data_version(path=DB_PATH)
    full_key = (key, ver)
    if full_key in _meta_cache:
        return _meta_cache[full_key]
    if len(_meta_cache) > 4000:
        _meta_cache.clear()
    val = fn()
    _meta_cache[full_key] = val
    return val


def _compute_company_info_static(t: str) -> dict:
    """Database-only company_info(t, live=0) payload."""
    c = company(t) or dict(ticker=t, name=t, cik=None)
    px = q("SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 2", (t,))
    val = q("SELECT * FROM valuation_daily WHERE ticker=? ORDER BY date DESC LIMIT 1", (t,))
    out = dict(company=c, price=None, change=None, valuation=val[0] if val else None,
               is_etf=bool(q("SELECT 1 FROM etfs WHERE ticker=?", (t,))),
               ttm={}, metrics={}, has_financials=False, has_segments=False, has_prices=bool(px),
               has_dividends=bool(q("SELECT 1 FROM dividends WHERE ticker=? AND amount > 0 LIMIT 1", (t,))))
    # an SEC company stored with prices only (loaded while the SEC could not be reached): the page loads it properly
    out["needs_sec"] = c.get("cik") is None and not out["is_etf"] and bool(q("SELECT 1 FROM tickers WHERE ticker=?", (t,)))
    if px:
        out["price"], out["price_date"] = px[0]["close"], px[0]["date"]
        if len(px) > 1 and px[1]["close"]:
            out["change"] = px[0]["close"] / px[1]["close"] - 1
        if val and screener.stale_valuation(val[0]["date"], px[0]["date"]):
            # the same rule as the Screener: market cap and multiples from years ago are not shown
            out["valuation_stale"] = val[0]["date"]
            out["valuation"] = dict(date=px[0]["date"], close=px[0]["close"])
    if px and out["price"]:
        # 52-week range from daily closes (the same rule as the Screener and Watchlist), today's price included
        since = (dt.date.fromisoformat(str(out["price_date"])[:10]) - dt.timedelta(days=365)).isoformat()
        yr = q("SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL AND date >= ? ORDER BY date", (t, since))
        if yr:
            lo, hi = min(yr, key=lambda r: r["close"]), max(yr, key=lambda r: r["close"])
            now_px, now_d = out["price"], out["price_date"]
            low, low_d = (now_px, now_d) if now_px < lo["close"] else (lo["close"], lo["date"])
            high, high_d = (now_px, now_d) if now_px > hi["close"] else (hi["close"], hi["date"])
            short = yr[0]["date"] > (dt.date.fromisoformat(since) + dt.timedelta(days=14)).isoformat()
            out["range_52w"] = dict(low=low, low_date=low_d, high=high, high_date=high_d,
                                    from_low=now_px / low - 1 if low else None, from_high=now_px / high - 1 if high else None,
                                    since=yr[0]["date"] if short else None)
    if out["valuation"] and out["has_dividends"]:
        # forward yield everywhere (the same as the Dividends tab); trailing kept as dividend_yield_ttm
        v = out["valuation"] = dict(out["valuation"])
        v["dividend_yield_ttm"] = v.get("dividend_yield")
        with db.read_conn(DB_PATH) as c_ro:
            fy = dividends.forward_yield(c_ro, t, out["price"])
        if fy is not None:
            v["dividend_yield"] = fy
    if c.get("cik"):
        cik = c["cik"]
        out["ttm"] = latest_by_item("financials", "item", cik, "TTM",
                                    ["revenue", "gross_profit", "operating_income", "net_income", "eps_diluted",
                                     "fcf", "ebitda", "dps", "shares_diluted"])
        bal = latest_by_item("financials", "item", cik, "Q",
                             ["cash_and_sti", "total_debt", "total_equity", "shares_outstanding", "total_assets"])
        out["balance"] = bal
        out["metrics"] = latest_by_item("metrics", "metric", cik, "TTM",
                                        ["revenue_yoy", "eps_diluted_yoy", "gross_margin", "operating_margin",
                                         "net_margin", "fcf_margin", "roe", "roic", "net_cash", "net_debt_ebitda",
                                         "debt_to_equity", "current_ratio", "efficiency_ratio", "rotce",
                                         "loans_to_deposits", "tangible_book_value_per_share", "nii_to_assets"])
        # banks get bank key stats instead of FCF / margins / EV (see mapping.BANK_MARKERS)
        out["is_bank"] = bool(q("SELECT 1 FROM financials WHERE cik=? AND item='deposits' LIMIT 1", (cik,)))
        if out["is_bank"]:
            out["ttm"].update(latest_by_item("financials", "item", cik, "TTM", ["net_interest_income"]))
            out["balance"].update(latest_by_item("financials", "item", cik, "Q", ["deposits", "loans"]))
        # insurers (SEC industry code 63xx, see mapping.INDUSTRY_SIC) get insurer key stats instead of
        # FCF / margins / EV / net cash: the float (premiums held until claims are paid) distorts those
        out["is_insurer"] = not out["is_bank"] and bool(re.match(INDUSTRY_SIC["insurer"], str(c.get("sic") or "")))
        if out["is_insurer"]:
            out["ttm"].update(latest_by_item("financials", "item", cik, "TTM", ["premiums_earned", "net_investment_income"]))
            out["metrics"].update(latest_by_item("metrics", "metric", cik, "TTM",
                                                 ["loss_ratio", "premiums_earned_yoy", "book_value_per_share"]))
        # REITs (SIC 6798): expose FFO, FFO per share, P/FFO and REIT ratios on Overview
        out["is_reit"] = (not out["is_bank"] and not out["is_insurer"]
                          and bool(re.match(INDUSTRY_SIC["reit"], str(c.get("sic") or ""))))
        if out["is_reit"]:
            out["ttm"].update(latest_by_item("financials", "item", cik, "TTM", ["ffo", "ffo_per_share"]))
            if out["ttm"].get("ffo_per_share") is None and out["ttm"].get("ffo") is not None and (out["ttm"].get("shares_diluted") or 0) > 0:
                out["ttm"]["ffo_per_share"] = out["ttm"]["ffo"] / out["ttm"]["shares_diluted"]
            out["metrics"].update(latest_by_item("metrics", "metric", cik, "TTM",
                                                 ["ffo_yoy", "ffo_per_share_yoy", "ffo_margin", "ffo_payout_ratio"]))
            if out["valuation"]:
                v = out["valuation"] = dict(out["valuation"])
                if v.get("p_ffo_ttm") is None and out.get("price") and (out["ttm"].get("ffo_per_share") or 0) > 0:
                    v["p_ffo_ttm"] = out["price"] / out["ttm"]["ffo_per_share"]
                if v.get("p_ffo_ttm") is not None:
                    v["p_ffo"] = v["p_ffo_ttm"]
        # broker-dealers (SIC 6211): customer cash / margin-loan swings distort FCF and OCF ratios
        out["is_broker"] = (not out["is_bank"] and not out["is_insurer"] and not out["is_reit"]
                            and is_broker_dealer(c.get("sic"), c.get("industry")))
        if out["is_broker"]:
            out["metrics"].pop("fcf_margin", None)
            out["metrics"].pop("net_debt_ebitda", None)
            if out["valuation"]:
                v = out["valuation"] = dict(out["valuation"])
                for k in ("pfcf_ttm", "pocf_ttm", "fcf_yield"):
                    if k in v:
                        v[k] = None
        if (not out["is_bank"] and not out["is_insurer"] and not out["is_broker"]
                and out["metrics"].get("net_debt_ebitda") is None
                and bal.get("cash_and_sti") is not None and (out["ttm"].get("ebitda") or 0) > 0):
            out["metrics"]["net_debt_ebitda"] = ((bal.get("total_debt") or 0) - bal["cash_and_sti"]) / out["ttm"]["ebitda"]
        out["has_financials"] = bool(out["ttm"])
        out["currency"] = reporting_currency(cik)
        out["annual_only"] = annual_only(cik)
        out["converted_from"] = converted_from(cik)
        out["has_segments"] = bool(q("SELECT 1 FROM segment_financials WHERE cik=? LIMIT 1", (cik,)))
        rng = q("SELECT MIN(fiscal_year) a, MAX(fiscal_year) b FROM financials WHERE cik=? AND period_type='FY'", (cik,))
        out["fy_range"] = rng[0] if rng else None
        dq = q("SELECT checked_at, score, checks, failed, details FROM data_quality WHERE cik=?", (cik,))
        if dq:
            out["quality"] = {**dq[0], "details": quality.tidy(json.loads(dq[0]["details"] or "{}"))}
        from .. import accuracy
        out["accuracy"] = accuracy.summary(q("SELECT * FROM accuracy_check WHERE ticker=?", (t,)))
        mc = q("SELECT date, ours, yahoo, diff, reason, text, jumps FROM mcap_check WHERE ticker=?", (t,))
        if mc:
            out["mcap_check"] = {**mc[0], "jumps": json.loads(mc[0]["jumps"] or "[]")}
    out["analyst"] = estimates.brief(t, c, out["price"])
    return out


def _compare_seg_label(ticker: str, raw_label: str) -> str:
    """Format a Compare segment series label cleanly without SEC footnotes or duplicate 'revenue'."""
    lab = _clean_seg_label(raw_label)
    if re.search(r"\brevenues?\s*$", lab, re.I):
        return f"{ticker}: {lab}"
    return f"{ticker}: {lab} revenue"


def _compute_company_fields_single(t: str, cik):
    """Per-ticker available Compare fields + latest FY revenue segments (stored in company_snapshot)."""
    have = set()
    segs = []
    if cik:
        have |= {"item:" + r["k"] for r in q("SELECT DISTINCT item k FROM financials WHERE cik=?", (cik,))}
        have |= {"metric:" + r["k"] for r in q("SELECT DISTINCT metric k FROM metrics WHERE cik=? AND value IS NOT NULL", (cik,))}
        for r in q("SELECT DISTINCT breakdown, member_key, member_label FROM segment_financials "
                   "WHERE cik=? AND in_partition=1 AND item='revenue' AND period_type='FY' "
                   "AND fiscal_year >= (SELECT MAX(fiscal_year)-1 FROM segment_financials WHERE cik=?)", (cik, cik)):
            segs.append(dict(key=f"seg:{r['breakdown']}:{r['member_key']}:revenue",
                             label=_compare_seg_label(t, r["member_label"]), fmt="usd"))
    counts = q(f"SELECT {', '.join(f'COUNT({k}) AS {k}' for k, _, _ in VALUATION)} FROM valuation_daily WHERE ticker=?", (t,))
    have |= {"val:" + k for k, _, _ in VALUATION if counts and counts[0][k]}
    if q("SELECT 1 FROM analyst_estimates WHERE ticker=? LIMIT 1", (t,)):
        have |= {"est:" + k for k, _, _ in ANALYST_FIELDS}
    return sorted(have), segs


def _build_company_snapshot(t: str) -> dict:
    info = _compute_company_info_static(t)
    c = info.get("company") or {}
    cik = c.get("cik")
    flds, segs = _compute_company_fields_single(t, cik)
    ann = estimates.annual_only(t, c) if cik else []
    return dict(info=info, fields=flds, segments_fy=segs, estimates_annual=ann)


def _save_company_snapshots(snaps: dict[str, dict], ver: int) -> None:
    if not snaps:
        return
    try:
        conn = db.connect(with_raw=False)
        try:
            db.ensure_snapshot_tables(conn)
            now = db.now_iso()
            conn.executemany(
                "INSERT OR REPLACE INTO company_snapshot (ticker, built_at, data_version, payload) VALUES (?,?,?,?)",
                [(t, now, ver, json.dumps(p, separators=(",", ":"))) for t, p in snaps.items()],
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:  # noqa: BLE001  read-only or locked DB still returns computed snapshot
        pass


def _refresh_company_snapshots_bg(tickers: list[str], ver: int) -> None:
    with _snap_lock:
        todo = [t for t in tickers if t not in _snap_bg]
        _snap_bg.update(todo)
    if not todo:
        return

    def _worker():
        try:
            built = {}
            for t in todo:
                snap = _build_company_snapshot(t)
                info = snap["info"]
                if info.get("has_financials") or info.get("is_etf") or info.get("has_prices"):
                    built[t] = snap
                    with _snap_lock:
                        _snap_mem[t] = (ver, snap)
            _save_company_snapshots(built, ver)
        except Exception:  # noqa: BLE001
            pass
        finally:
            with _snap_lock:
                for t in todo:
                    _snap_bg.discard(t)

    threading.Thread(target=_worker, daemon=True, name="company-snap-refresh").start()


def _get_company_snapshots(tickers: list[str]) -> dict[str, dict]:
    """Fetch precomputed snapshots for `tickers` in 1 batched SQL query (RAM -> company_snapshot -> build).
    A single-ticker update drops ONLY that ticker from `company_snapshot` and bumps `data_version` (leaving
    all other tickers' snapshots valid without rebuilding them); bulk updates bump `screener_version`."""
    global _snap_mem_dv
    ts = [t.upper() for t in tickers if t]
    if not ts:
        return {}
    dv = db.data_version(path=DB_PATH)
    sver = db.screener_version(path=DB_PATH)
    out: dict[str, dict] = {}
    stale: list[str] = []
    missing: list[str] = []

    with _snap_lock:
        if _snap_mem_dv != dv:
            # A ticker updated in DB: drop RAM cache so we re-check company_snapshot in 1 ms;
            # untouched tickers are still fresh in company_snapshot and won't be rebuilt.
            _snap_mem.clear()
            _snap_mem_dv = dv
        for t in ts:
            hit = _snap_mem.get(t)
            if hit is not None:
                h_ver, snap = hit
                out[t] = snap
                if h_ver != sver:
                    stale.append(t)
            else:
                missing.append(t)

    if missing:
        try:
            ph = ",".join("?" * len(missing))
            rows = q(f"SELECT ticker, data_version, payload FROM company_snapshot WHERE ticker IN ({ph})", missing)
        except sqlite3.OperationalError:
            rows = []
        found = set()
        for r in rows:
            t = r["ticker"]
            snap = json.loads(r["payload"])
            s_ver = r["data_version"] if r["data_version"] is not None else 0
            out[t] = snap
            found.add(t)
            with _snap_lock:
                if len(_snap_mem) > 800:
                    _snap_mem.clear()
                _snap_mem[t] = (s_ver, snap)
            if s_ver != sver:
                stale.append(t)
        missing = [t for t in missing if t not in found]

    if missing:
        wait_events = []
        mine = []
        with _snap_lock:
            for t in missing:
                ev = _snap_inflight.get(t)
                if ev is not None:
                    wait_events.append(ev)
                else:
                    mine.append(t)
            my_ev = threading.Event() if mine else None
            if my_ev is not None:
                for t in mine:
                    _snap_inflight[t] = my_ev
        if mine:
            try:
                to_save = {}
                for t in mine:
                    snap = _build_company_snapshot(t)
                    out[t] = snap
                    info = snap["info"]
                    if info.get("has_financials") or info.get("is_etf") or info.get("has_prices"):
                        to_save[t] = snap
                        with _snap_lock:
                            if len(_snap_mem) > 800:
                                _snap_mem.clear()
                            _snap_mem[t] = (sver, snap)
                _save_company_snapshots(to_save, sver)
            finally:
                with _snap_lock:
                    for t in mine:
                        if _snap_inflight.get(t) is my_ev:
                            _snap_inflight.pop(t, None)
                my_ev.set()
        if wait_events:
            deadline = time.monotonic() + 30.0
            for ev in dict.fromkeys(wait_events):
                rem = deadline - time.monotonic()
                if rem <= 0:
                    break
                ev.wait(timeout=rem)
            with _snap_lock:
                for t in missing:
                    if t not in out and t in _snap_mem:
                        out[t] = _snap_mem[t][1]
            still = [t for t in missing if t not in out]
            for t in still:
                out[t] = _build_company_snapshot(t)

    if stale:
        _refresh_company_snapshots_bg(stale, sver)
    return out


def _apply_live_company_info(static_info: dict, qt) -> dict:
    """Return a copy of `static_info` with live price overlay (matches uncached company_info(t, live=1))."""
    out = dict(static_info)
    if out.get("analyst"):
        a = out["analyst"] = dict(out["analyst"])
        d = a.get("earnings_date")
        a["earnings_upcoming"] = bool(d and d >= dt.date.today().isoformat())
    if not qt:
        return out
    out["quote"] = qt
    rp = regular_price(qt)
    if not (rp and out.get("has_prices")):
        return out
    price, day, is_live = rp
    old_price = out.get("price")
    out.update(price=price, price_date=day, price_live=is_live, change=qt["regular"].get("change_pct"))
    if out.get("valuation"):
        v0 = out["valuation"]
        v = {**live_valuation(v0, price), "date": day}
        if v0.get("close") and price and v0.get("dividend_yield_ttm") is not None:
            v["dividend_yield_ttm"] = v0["dividend_yield_ttm"] / (price / v0["close"])
        out["valuation"] = v
    if out.get("range_52w") and price:
        r52 = dict(out["range_52w"])
        low, low_d = (price, day) if price < r52["low"] else (r52["low"], r52["low_date"])
        high, high_d = (price, day) if price > r52["high"] else (r52["high"], r52["high_date"])
        r52.update(low=low, low_date=low_d, high=high, high_date=high_d,
                   from_low=price / low - 1 if low else None, from_high=price / high - 1 if high else None)
        out["range_52w"] = r52
    if out.get("analyst") and price:
        a = out["analyst"]
        mean = a.get("target_mean")
        a["target_upside"] = (mean / price - 1) if mean and price else None
        if a.get("forward_pe") is None and a.get("forward_eps") and a["forward_eps"] > 0:
            a["forward_pe"] = price / a["forward_eps"]
        elif old_price and a.get("forward_pe") and a.get("forward_eps") and a["forward_eps"] > 0:
            # only rescale if forward_pe was computed from old_price / forward_eps
            if abs(a["forward_pe"] - old_price / a["forward_eps"]) < 1e-6:
                a["forward_pe"] = price / a["forward_eps"]
    return out


@app.get("/api/company/{ticker}")
def company_info(ticker: str, live: int = 0):
    """live=0: database snapshot (instant). live=1: plus the live regular-session price (Yahoo, cached 30 s)
    and every price-based statistic recalculated with it."""
    t = _resolve_ticker(ticker)
    snap = _get_company_snapshots([t])[t]
    qt = quote.get_quote(t) if live else None
    return _apply_live_company_info(snap["info"], qt)


@app.get("/api/peers/{ticker}")
def peers(ticker: str, n: int = 5, live: int = 0):
    """Similar companies for the Overview: same industry (else same sector), closest in market cap, with a few
    numbers from the Screener table (kept in memory, so this is instant once the Screener has been built).
    live=1: market cap, P/E and 1-year return at live prices, like the page header."""
    t = _resolve_ticker(ticker)
    rows = screener.rows()
    me = next((r for r in rows if r["ticker"] == t), None)
    if not me:
        return dict(ticker=t, by=None, peers=[])
    import math
    size = lambda r: abs(math.log((r.get("market_cap") or 1) / (me.get("market_cap") or 1)))   # noqa: E731
    out, by = [], None
    for key in ("industry", "sector"):
        if me.get(key):
            same = [r for r in rows if r["ticker"] != t and r.get(key) == me[key] and r.get("market_cap")]
            if len(same) >= 2 or key == "sector":
                out, by = sorted(same, key=size)[:n], key
                if out:
                    break
    if live:
        me, *out = _live_rows([me, *out])
    keep = ("ticker", "name", "market_cap", "pe", "revenue_yoy", "operating_margin", "r_1y", "roe", "pb", "kind")
    return dict(ticker=t, by=by, group=me.get(by) if by else None,
                me={k: me.get(k) for k in keep}, peers=[{k: r.get(k) for k in keep} for r in out])


@app.get("/api/chart-events/{ticker}")
def chart_events(ticker: str):
    """Markers for the price chart: the days results were filed with the SEC (10-Q / 10-K, with the reported
    EPS where known), every dividend (ex-date and amount) and every stock split (S)."""
    t = _resolve_ticker(ticker)
    c = company(t) or {}
    earn = []
    if c.get("cik"):
        eps = {r["quarter_end"]: r["eps_actual"] for r in q(
            "SELECT quarter_end, eps_actual FROM earnings_surprises WHERE ticker=?", (t,))}
        for r in q("SELECT filing_date, report_date, form FROM filings WHERE cik=? AND form IN ('10-Q', '10-K') "
                   "AND filing_date IS NOT NULL ORDER BY filing_date", (c["cik"],)):
            earn.append(dict(date=r["filing_date"], form=r["form"], period=r["report_date"],
                             eps=eps.get(r["report_date"])))
    divs = q("SELECT date, amount FROM dividends WHERE ticker=? ORDER BY date", (t,))
    splits = q("SELECT date, ratio FROM splits WHERE ticker=? ORDER BY date", (t,))
    return dict(earnings=earn, dividends=divs, splits=splits)


@app.get("/api/dividends/{ticker}")
def dividend_info(ticker: str, live: int = 0):
    """Dividends tab: yield, annual dividend, growth, streaks, payout ratios, per year and every payment
    (database). live=1: with the live price and the next announced dividend (Yahoo, cached)."""
    t = _resolve_ticker(ticker)
    c = company(t) or {}
    price = None
    if live:
        rp = regular_price(quote.get_quote(t))
        price = rp[0] if rp else None
    conn = db.connect()
    try:
        out = dividends.summary(conn, t, c.get("cik"), price)
    finally:
        conn.close()
    if live and out.get("has_dividends") and not out.get("stopped"):
        nxt = dividends.next_dividend(t)
        if nxt and nxt.get("ex_date") and out.get("last_ex") and nxt["ex_date"] > out["last_ex"]:
            out["next"] = nxt                                 # announced, not in the payment history yet
        elif nxt and nxt.get("pay_date") and nxt.get("ex_date") == out.get("last_ex"):
            out["last_pay"] = nxt["pay_date"]
    return out


@app.get("/api/insiders/{ticker}")
def insider_trades(ticker: str, request: Request, refresh: int = 0):
    """Ownership tab: insider trades from the SEC's Form 4 filings (stockterminal/insiders.py). refresh=1 downloads
    the Form 4s not stored yet (at most insiders.MAX_NEW per call; `left` says how many are still to come)."""
    from .. import insiders
    if config.is_cloud() and refresh:
        user = _current_user(request)
        if not user or user.get("role") != "admin":
            refresh = 0
    t = _resolve_ticker(ticker)
    c = company(t) or {}
    if not c.get("cik"):
        return dict(available=False, reason="Insider trades come from the SEC; this stock has no SEC filings in the app.")
    conn = db.connect()
    try:
        got, error = dict(new=0, left=0), None
        if refresh:
            try:
                got = insiders.update(conn, c["cik"])
            except Exception as e:  # noqa: BLE001  offline: what is stored
                error = "Could not reach the SEC" if "403" not in str(e) else "The SEC refused the request (enter your email in Settings)"
        out = insiders.summary(conn, c["cik"])
    finally:
        conn.close()
    foreign = annual_only(c["cik"])
    return dict(out, available=True, left=got.get("left", 0), error=error, foreign=foreign)


@app.get("/api/investors/{ticker}")
def big_investors(ticker: str, request: Request, refresh: int = 0):
    """Ownership tab: the largest holders (Yahoo) and the famous investors that hold this stock (their 13F filings
    at the SEC, stockterminal/investors.py; downloaded in the background once a week)."""
    from .. import investors
    from ..quote import yahoo_symbol
    if config.is_cloud() and refresh:
        user = _current_user(request)
        if not user or user.get("role") != "admin":
            refresh = 0
    t = _resolve_ticker(ticker)
    c = company(t) or {}
    conn = db.connect()
    try:
        yahoo = investors.yahoo_holders(conn, yahoo_symbol(t), refresh=bool(refresh))
        famous, state = None, None
        if c.get("cik"):
            state = investors.refresh_in_background(conn) if refresh else None
            names = [c.get("name"), c.get("display_name")] + [r[0] for r in conn.execute("SELECT name FROM tickers WHERE ticker=?", (t,))]
            famous = investors.famous_for(conn, c["cik"], names)
    finally:
        conn.close()
    return dict(yahoo=yahoo, famous=famous, state=state, followed=[dict(cik=k, name=v) for k, v in investors.FAMOUS])


@app.get("/api/earnings-history/{ticker}")
def earnings_history(ticker: str, refresh: int = 0):
    """Earnings tab: every reported quarter against the analyst estimate (EPS and revenue), the price move and the
    next results (stockterminal/earnings_hist.py). refresh=1 asks Yahoo again when something new can be there."""
    from .. import earnings_hist
    t = _resolve_ticker(ticker)
    conn = db.connect()
    try:
        return earnings_hist.build(conn, t, company(t), refresh_now=bool(refresh))
    finally:
        conn.close()


@app.get("/api/analyst/{ticker}")
def analyst(ticker: str, live: int = 0):
    t = _resolve_ticker(ticker)
    c = company(t)
    px = q("SELECT close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 1", (t,))
    rp = regular_price(quote.get_quote(t)) if live and px else None
    return estimates.full(t, c, rp[0] if rp else (px[0]["close"] if px else None))


@app.get("/api/quote/{ticker}")
def live_quote(ticker: str, request: Request):
    """Live regular + extended-hours (pre / post / overnight) price. Display only, may be null."""
    if config.is_cloud():
        _rate_limit("quote", _client_ip(request), limit=60, window_sec=60)
    t = _resolve_ticker(ticker)
    return dict(ticker=t, quote=quote.get_quote(t))


@app.get("/api/quotes")
def live_quotes(request: Request, tickers: str = ""):
    if config.is_cloud():
        _rate_limit("quotes", _client_ip(request), limit=30, window_sec=60)
    return quote.get_quotes([t for t in tickers.split(",") if t][:100])


@app.get("/api/market")
def market_overview(request: Request, range: str = "1D", live: int = 1):
    """SPY, QQQ, DIA and IWM (S&P 500, Nasdaq 100, Dow, Russell 2000) with a live quote and a small chart.
    live=0 returns cached/stored quotes and charts immediately without network I/O."""
    if live and config.is_cloud():
        _rate_limit("market", _client_ip(request), limit=30, window_sec=60)
    return market.overview(range, live=bool(live))


@app.get("/api/intraday")
def intraday_compare(tickers: str, request: Request, range: str = "1D"):
    """Intraday prices for Compare (1D: 5-minute bars, 5D: 30-minute bars), straight from Yahoo and only
    kept in memory for a few minutes (see market.py). {ticker: {t: [unix seconds], close: [...]} or null}."""
    if config.is_cloud():
        _rate_limit("intraday", _client_ip(request), limit=30, window_sec=60)
    if range not in ("1D", "5D"):
        raise HTTPException(400, "range must be 1D or 5D")
    return {t: market._history(t, range) for t in [x for x in tickers.upper().split(",") if x][:10]}


@app.get("/api/logo/{ticker}")
def logo(ticker: str, bg: str = "light"):
    """A company's or ETF's logo (logos.py), downloaded the first time it is asked for. None: an empty 1x1
    picture, and the screen shows the ticker on its own. bg: the version for a light or a dark background."""
    from .. import logos
    if not config.is_cloud() and not settings.read().get("show_logos", True):
        raise HTTPException(404, "logos are off")
    p = logos.get(ticker, bg if bg in ("light", "dark") else "light")
    if not p:      # an empty 1x1 picture instead of a 404, so the browser console stays clean; the screen sees the size
        return Response(_NO_LOGO, media_type="image/png", headers={"Cache-Control": "public, max-age=3600", "X-No-Logo": "1"})
    return FileResponse(p, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


_NO_LOGO = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944"
                         "4154789c6360606060000000050001a5f645400000000049454e44ae426082")


@app.get("/api/etf-overlap")
def etf_overlap(a: str, b: str):
    """Holdings overlap between two stored ETFs (weight = sum of min(w_a, w_b))."""
    ta, tb = _resolve_ticker(a), _resolve_ticker(b)
    have = {r["ticker"] for r in q("SELECT ticker FROM etfs WHERE ticker IN (?,?)", (ta, tb))}
    missing = [x for x in (ta, tb) if x not in have]
    if missing:
        raise HTTPException(404, f"ETF not found in database: {', '.join(missing)}")
    conn = db.connect()
    try:
        return etf.holdings_overlap(conn, ta, tb)
    finally:
        conn.close()


@app.get("/api/etf/{ticker}")
def etf_info(ticker: str, live: int = 0):
    """ETF page: fund profile, returns, risk and dividends (database), plus the live quote when live=1."""
    t = _resolve_ticker(ticker)
    conn = db.connect()
    try:
        out = etf.summary(conn, t)
    finally:
        conn.close()
    if live:
        qt = quote.get_quote(out["ticker"])
        rp = regular_price(qt)
        if qt:
            out["quote"] = qt
        if rp and out.get("has_prices"):
            out.update(price=rp[0], price_date=rp[1], price_live=rp[2], change=qt["regular"].get("change_pct"))
    return out


@app.get("/api/held-by/{ticker}")
def held_by(ticker: str, limit: int = 8):
    """The ETFs in the database that hold this stock, biggest weight first (the "Held by" chips on the stock page;
    the Ownership tab asks for up to 50)."""
    t = _resolve_ticker(ticker)
    rows = q("SELECT h.etf, h.weight, e.name FROM etf_holdings h LEFT JOIN etfs e ON e.ticker = h.etf "
             "WHERE h.ticker=? AND h.weight IS NOT NULL ORDER BY h.weight DESC LIMIT ?", (t, max(1, min(int(limit), 50))))
    return dict(etfs=[dict(ticker=r["etf"], name=r["name"], weight=r["weight"]) for r in rows])


@app.get("/api/etf/{ticker}/holdings")
def etf_holdings(ticker: str, live: int = 0):
    """Every holding of an ETF with today's price. A list from the SEC report (months old) is re-weighted
    with today's prices: shares x price now, compared with the value on the report date."""
    t = _resolve_ticker(ticker)
    e = q("SELECT name, category, total_assets, pe, holdings_as_of, holdings_source, sectors, countries, asset_mix "
          "FROM etfs WHERE ticker=?", (t,))
    if not e:
        raise HTTPException(404, "not an ETF in the database")
    e = e[0]
    rows = q("""SELECT h.rank, h.ticker, h.name, h.shares, h.value, h.weight, h.asset, h.country,
                       COALESCE(c.display_name, c.name, k.name) AS sec_name, c.sector, c.ticker IS NOT NULL AS loaded
                FROM etf_holdings h LEFT JOIN companies c ON c.ticker=h.ticker LEFT JOIN tickers k ON k.ticker=h.ticker
                WHERE h.etf=? ORDER BY h.rank""", (t,))
    for r in rows:
        sec_name = r.pop("sec_name")
        if sec_name and (r["name"] or "").isupper():     # the daily files write names in capitals
            r["name"] = db.readable_name(sec_name)
        r["loaded"] = bool(r["loaded"])
    reweighted = False
    if live and rows:
        qs = quote.get_quotes([r["ticker"] for r in rows if r["ticker"]])
        for r in rows:
            rq = qs.get(r["ticker"]) if r["ticker"] else None
            if rq and rq.get("regular"):
                r["price"], r["change"] = rq["regular"].get("price"), rq["regular"].get("change_pct")
        if e["holdings_source"] == "sec":
            # value now = value on the report date x (price now / price then); lines without a price keep theirs
            vals = [r["value"] * (r["price"] / (r["value"] / r["shares"]))
                    if r.get("price") and r["value"] and r["shares"] else (r["value"] or 0) for r in rows]
            tot_then = sum(r["value"] or 0 for r in rows)
            tot_now = sum(vals)
            priced = sum(r["value"] or 0 for r in rows if r.get("price"))
            if tot_now and tot_then and priced / tot_then > 0.9:
                scale = sum(r["weight"] for r in rows)      # keep the report's total (incl. cash) at the same level
                for r, v in zip(rows, vals):
                    r["weight_report"] = r["weight"]
                    r["weight"] = v / tot_now * scale
                rows.sort(key=lambda r: -r["weight"])
                reweighted = True
    # sectors from our own company data when it covers the fund, otherwise Yahoo's (the same names either way)
    stocks = [r for r in rows if r["asset"] != "STIV"]           # not counted: cash and money market funds
    own = etf.sector_weights([(r["weight"], r["sector"]) for r in stocks])
    sectors = own or json.loads(e["sectors"] or "{}")
    return dict(ticker=t, name=e["name"], category=e["category"], total_assets=e["total_assets"], pe=e["pe"],
                as_of=e["holdings_as_of"], source=e["holdings_source"], reweighted=reweighted,
                count=len(stocks) or len(rows), top10=sum(r["weight"] for r in rows[:10]),
                sectors=sectors, sectors_source="own" if own else "yahoo",
                countries=json.loads(e["countries"] or "{}"), assets=json.loads(e["asset_mix"] or "{}"),
                holdings=rows)


_etf_list_cache = {}
_etf_lock = threading.Lock()
_etf_inflight: dict[tuple, threading.Event] = {}
_ETF_TTL = 300.0


def _etf_list_base():
    """Cached, single-flight coalesced static ETF list (DB rows + returns/yield). Invalidated on data_version."""
    key = (str(DB_PATH), db.data_version(path=DB_PATH))
    now = time.monotonic()
    with _etf_lock:
        if _etf_list_cache.get("key") == key and (now - _etf_list_cache.get("at", 0.0)) < _ETF_TTL:
            return _etf_list_cache["rows"]
        ev = _etf_inflight.get(key)
        if ev is None:
            ev = threading.Event()
            _etf_inflight[key] = ev
            owner = True
        else:
            owner = False
    if not owner:
        ev.wait(timeout=30.0)
        with _etf_lock:
            if _etf_list_cache.get("key") == key:
                return _etf_list_cache["rows"]
    try:
        rows = q("""SELECT e.ticker, e.name, e.family, e.category, e.expense_ratio, e.total_assets, e.yield_ AS yield,
                    (SELECT close FROM prices p WHERE p.ticker=e.ticker AND p.close IS NOT NULL ORDER BY date DESC LIMIT 1) AS close,
                    (SELECT close FROM prices p WHERE p.ticker=e.ticker AND p.close IS NOT NULL ORDER BY date DESC LIMIT 1 OFFSET 1) AS prev,
                    (SELECT MAX(date) FROM prices p WHERE p.ticker=e.ticker) AS date
                    FROM etfs e ORDER BY e.total_assets DESC""")
        for r in rows:                 # without a live quote: the change of the last stored day (the Today column says which)
            prev = r.pop("prev")
            r["change"] = r["close"] / prev - 1 if r["close"] and prev else None
        _etf_list_extra(rows)
        with _etf_lock:
            _etf_list_cache.clear()
            _etf_list_cache.update(key=key, at=time.monotonic(), rows=rows)
        return rows
    finally:
        if owner:
            with _etf_lock:
                if _etf_inflight.get(key) is ev:
                    _etf_inflight.pop(key, None)
            ev.set()


@app.get("/api/etfs")
def etf_list(live: int = 0):
    rows = [dict(r) for r in _etf_list_base()]
    if live and rows:
        qs = quote.get_quotes([r["ticker"] for r in rows])
        for r in rows:
            rp = regular_price(qs.get(r["ticker"]))
            if rp:
                r.update(close=rp[0], live=rp[2], change=qs[r["ticker"]]["regular"].get("change_pct"))
    return rows


_etf_extra_cache = {}


def _etf_list_extra(rows):
    """Per ETF: the dividend yield the way its own page works it out (last 12 months / price; Yahoo's figure
    differed: 1.00% on the list, 0.92% on the page) and total returns over 1, 3 and 5 years (per year for 3 and 5),
    for a sortable list. Kept until the database changes."""
    key = (str(DB_PATH), db.data_version(path=DB_PATH))
    if _etf_extra_cache.get("key") != key:
        out = {}
        with db.read_conn(DB_PATH) as conn:
            for r in rows:
                t = r["ticker"]
                px = conn.execute("SELECT date, close, adj_close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date",
                                  (t,)).fetchall()
                rets = {x["period"]: x for x in etf.returns([d for d, _, _ in px], [c for _, c, _ in px],
                                                            [a or c for _, c, a in px])} if px else {}
                div = etf.dividends(conn, t, px[-1][1] if px else None)
                out[t] = dict(yield_ttm=div.get("ttm_yield"),
                              r_1y=(rets.get("1Y") or {}).get("total"),
                              r_3y=(rets.get("3Y") or {}).get("total_ann"),
                              r_5y=(rets.get("5Y") or {}).get("total_ann"))
        _etf_extra_cache.clear()
        _etf_extra_cache.update(key=key, data=out)
    for r in rows:
        r.update(_etf_extra_cache["data"].get(r["ticker"], {}))
        if r.get("yield_ttm") is not None or r.get("close"):
            r["yield"] = r.pop("yield_ttm", None) if r.get("yield_ttm") is not None else r["yield"]
        r.pop("yield_ttm", None)


@app.get("/api/etfs/popular")
def etf_popular():
    """Well-known ETFs that are not loaded yet (the ETFs page offers them in one click)."""
    have = {r["ticker"] for r in q("SELECT ticker FROM etfs")} | {r["ticker"] for r in q("SELECT DISTINCT ticker FROM prices")}
    return [dict(ticker=t, name=n) for t, n in etf.POPULAR.items() if t not in have]


_prices_cache: dict[tuple, tuple[int, float, dict]] = {}
_prices_lock = threading.Lock()
_prices_inflight: dict[tuple, threading.Event] = {}
_PRICES_TTL = 300.0
_PRICES_MAX = 256


def _slice_prices(full: dict, since: str, ohlc: int) -> dict:
    i = bisect.bisect_left(full["dates"], since)
    out = dict(dates=full["dates"][i:], close=full["close"][i:],
               adj=full["adj"][i:], volume=full["volume"][i:])
    if ohlc and "open" in full:
        out.update(open=full["open"][i:], high=full["high"][i:], low=full["low"][i:])
    return out


@app.get("/api/prices/{ticker}")
def prices(ticker: str, ohlc: int = 0, since: str = ""):
    """Daily closes; ohlc=1 adds open, high and low (the candlestick chart). since=YYYY-MM-DD: only from that day
    (a Home block needs a year or five, not forty). Cached in memory per data_version with single-flight coalescing."""
    t = _resolve_ticker(ticker)
    ohlc_flag = 1 if ohlc else 0
    since = since if re.fullmatch(r"\d{4}-\d{2}-\d{2}", since or "") else "0000"
    db_key = str(DB_PATH)
    dv = db.data_version(path=DB_PATH)
    now = time.monotonic()
    ckey = (db_key, t, ohlc_flag, since)

    with _prices_lock:
        hit = _prices_cache.get(ckey)
        if hit is not None and hit[0] == dv and (now - hit[1]) < _PRICES_TTL:
            return hit[2]
        # If full history for this ticker is already warm in RAM, slice it in <0.1 ms instead of hitting SQLite
        if since != "0000":
            for cand_ohlc in ((ohlc_flag,) if ohlc_flag else (0, 1)):
                fhit = _prices_cache.get((db_key, t, cand_ohlc, "0000"))
                if fhit is not None and fhit[0] == dv and (now - fhit[1]) < _PRICES_TTL:
                    return _slice_prices(fhit[2], since, ohlc_flag)
        ev = _prices_inflight.get(ckey)
        if ev is None:
            ev = threading.Event()
            _prices_inflight[ckey] = ev
            owner = True
        else:
            owner = False

    if not owner:
        ev.wait(timeout=30.0)
        with _prices_lock:
            hit = _prices_cache.get(ckey)
            if hit is not None and hit[0] == dv:
                return hit[2]

    try:
        with db.read_conn(DB_PATH) as conn:
            if ohlc_flag:
                rows = conn.execute(
                    "SELECT date, open, high, low, close, adj_close, volume FROM prices "
                    "WHERE ticker=? AND close IS NOT NULL AND date >= ? ORDER BY date",
                    (t, since),
                ).fetchall()
                out = dict(
                    dates=[r[0] for r in rows], close=[r[4] for r in rows],
                    adj=[r[5] for r in rows], volume=[r[6] for r in rows],
                    open=[r[1] for r in rows], high=[r[2] for r in rows], low=[r[3] for r in rows],
                )
            else:
                rows = conn.execute(
                    "SELECT date, close, adj_close, volume FROM prices "
                    "WHERE ticker=? AND close IS NOT NULL AND date >= ? ORDER BY date",
                    (t, since),
                ).fetchall()
                out = dict(
                    dates=[r[0] for r in rows], close=[r[1] for r in rows],
                    adj=[r[2] for r in rows], volume=[r[3] for r in rows],
                )
        with _prices_lock:
            if len(_prices_cache) >= _PRICES_MAX:
                stale_keys = [k for k, v in _prices_cache.items() if v[0] != dv or k[0] != db_key]
                for k in stale_keys:
                    _prices_cache.pop(k, None)
                if len(_prices_cache) >= _PRICES_MAX:
                    _prices_cache.pop(next(iter(_prices_cache)), None)
            _prices_cache[ckey] = (dv, time.monotonic(), out)
        return out
    finally:
        if owner:
            with _prices_lock:
                if _prices_inflight.get(ckey) is ev:
                    _prices_inflight.pop(ckey, None)
            ev.set()


@app.get("/api/intraday/{symbol}")
def intraday_chart(symbol: str, request: Request, range: str = "1D", raw: int = 0):
    """The 1D / 5D price chart, live from Yahoo (minute prices incl. pre-market and after hours). raw=1: the symbol is
    already a Yahoo symbol (a holding such as VUSA.L), else a ticker of the app (BRK.B -> BRK-B)."""
    if config.is_cloud():
        _rate_limit("intraday", _client_ip(request), limit=30, window_sec=60)
    if not re.fullmatch(r"[\w.\-^=]{1,20}", symbol):
        raise HTTPException(400, "bad symbol")
    sym = symbol.upper() if raw else quote.yahoo_symbol(symbol)
    out = intraday.chart(sym, range, ticker=None if raw else symbol.upper())
    if not out:
        raise HTTPException(404, "no intraday prices (offline, or Yahoo has none for this symbol)")
    return out


_companies_lock = threading.Lock()
_companies_inflight: dict[tuple, threading.Event] = {}
_companies_cache: dict = {"stamp": None, "rows": None}


def _companies_base():
    """Stored company list with last-session close, market cap, P/E, and stored daily change; cached per data_version
    with single-flight coalescing. Built from `screener.rows()` first to avoid full `financials` index scans."""
    stamp = (str(DB_PATH), db.data_version(path=DB_PATH))
    with _companies_lock:
        if _companies_cache["stamp"] == stamp and _companies_cache["rows"] is not None:
            return _companies_cache["rows"]
        ev = _companies_inflight.get(stamp)
        if ev is None:
            ev = threading.Event()
            _companies_inflight[stamp] = ev
            owner = True
        else:
            owner = False
    if not owner:
        ev.wait(timeout=30.0)
        with _companies_lock:
            if _companies_cache["stamp"] == stamp and _companies_cache["rows"] is not None:
                return _companies_cache["rows"]
    try:
        srows = screener.rows() or []
        smap = {r["ticker"]: r for r in srows if r.get("ticker")}
        rows = []
        with db.read_conn(DB_PATH) as conn:
            co_rows = conn.execute(
                "SELECT cik, ticker, COALESCE(display_name, name) AS name, sector FROM companies"
            ).fetchall()
            for r in co_rows:
                cik, t, raw_name, sector = r[0], r[1], r[2], r[3]
                if t and t in smap:
                    sr = smap[t]
                    rows.append(dict(
                        ticker=t,
                        name=sr.get("name") or db.readable_name(raw_name),
                        sector=sr.get("sector") or sector,
                        close=sr.get("price"),
                        market_cap=sr.get("market_cap"),
                        pe_ttm=sr.get("pe"),
                        date=sr.get("as_of"),
                        in_screener=1,
                        change=sr.get("change"),
                    ))
                    continue
                in_scr = 0
                if t:
                    in_scr = 1 if conn.execute(
                        "SELECT 1 FROM financials WHERE cik=? LIMIT 1", (cik,)
                    ).fetchone() else 0
                v = conn.execute(
                    "SELECT close, market_cap, pe_ttm, date FROM valuation_daily "
                    "WHERE ticker=? ORDER BY date DESC LIMIT 1",
                    (t,),
                ).fetchone() if t else None
                change = None
                two = []
                if t:
                    two = conn.execute(
                        "SELECT close, date FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 2",
                        (t,),
                    ).fetchall()
                    if len(two) == 2 and two[0][0] and two[1][0]:
                        change = two[0][0] / two[1][0] - 1
                rows.append(dict(
                    ticker=t,
                    name=db.readable_name(raw_name),
                    sector=sector,
                    close=v[0] if (v and v[0] is not None) else (two[0][0] if two else None),
                    market_cap=v[1] if v else None,
                    pe_ttm=v[2] if v else None,
                    date=v[3] if (v and v[3]) else (two[0][1] if two else None),
                    in_screener=in_scr,
                    change=change,
                ))
        rows.sort(key=lambda x: (x["market_cap"] is None, -(x["market_cap"] or 0)))
        with _companies_lock:
            _companies_cache.update(stamp=stamp, rows=rows)
        return rows
    finally:
        if owner:
            with _companies_lock:
                if _companies_inflight.get(stamp) is ev:
                    _companies_inflight.pop(stamp, None)
            ev.set()


@app.get("/api/companies")
def companies(live: int = 0):
    # in_screener: the same companies as the Screener (a ticker and financials), so counts agree
    base = _companies_base()
    if not live:
        return base
    rows = [dict(r) for r in base]
    qs = quote.get_quotes([r["ticker"] for r in rows if r["ticker"]], regular_only=True)
    for r in rows:
        rp = regular_price(qs.get(r["ticker"]))
        if rp:
            if r["close"]:
                r.update({**live_valuation(r, rp[0]), "date": rp[1], "live": rp[2],
                          "change": qs[r["ticker"]]["regular"].get("change_pct")})
            else:
                r.update({"close": rp[0], "date": rp[1], "live": rp[2],
                          "change": qs[r["ticker"]]["regular"].get("change_pct")})
    return rows


# --------------------------------------------------------------------------- statements & metrics
def _edgar_url(cik, accn, primary_doc=None):
    """Direct SEC EDGAR URL for a filing (document if known, else its index page)."""
    clean = str(accn or "").strip()
    nodash = clean.replace("-", "")
    if not nodash or cik is None:
        return None
    if primary_doc:
        return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{nodash}/{primary_doc}"
    return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{nodash}/{clean}-index.htm"


def _table(rows, key_col, ptype, flags):
    periods = {}
    for r in rows:
        k = r["end_date"]
        periods[k] = dict(key=k, end=r["end_date"], fy=r["fiscal_year"], fq=r["fiscal_quarter"],
                          cq=r["calendar_quarter"], label=period_label(ptype, r["fiscal_year"], r["fiscal_quarter"]))
    values = {}
    for r in rows:
        cell = dict(v=r["value"])
        if "source" in r:
            cell.update(src=r["source"], m=r["method"], filed=r["filed"])
            if r.get("accn"):
                cell["accn"] = r["accn"]
            if r["original_value"] is not None and r["value"] and \
                    abs(r["original_value"] - r["value"]) > 1e-6 * max(1, abs(r["value"])):
                cell["orig"] = r["original_value"]
        f = flags.get((r[key_col], ptype, r["fiscal_year"], r["fiscal_quarter"]))
        if f:
            cell["flag"] = f
        values.setdefault(r[key_col], {})[r["end_date"]] = cell
    return sorted(periods.values(), key=lambda p: p["end"]), values


def reporting_currency(cik):
    """Currency of the statements: USD, or EUR / DKK / ... for a foreign company (ASML)."""
    return _meta_cached(("cur", cik), lambda: (
        (lambda r: r[0]["unit"] if r else "USD")(
            q("SELECT unit FROM financials WHERE cik=? AND item='revenue' AND unit IS NOT NULL LIMIT 1", (cik,))
        )
    ))


def converted_from(cik):
    """The company's own reporting currency when its statements were converted to US dollars (ASML: EUR).
    Reads `companies.converted_from` first so split databases never need to open `raw_facts.db`."""
    def _calc():
        if reporting_currency(cik) != "USD":
            return None
        try:
            c = q("SELECT converted_from FROM companies WHERE cik=?", (cik,))
            if c and c[0].get("converted_from"):
                return c[0]["converted_from"]
        except sqlite3.OperationalError:
            pass
        try:
            r = q("SELECT unit FROM xbrl_facts WHERE cik=? AND taxonomy='us-gaap' AND tag='Assets' LIMIT 1", (cik,))
            return r[0]["unit"] if r and r[0]["unit"] != "USD" else None
        except sqlite3.OperationalError:
            return None
    return _meta_cached(("conv", cik), _calc)


def annual_only(cik):
    """True for a company that reports once a year (foreign filers on 20-F / 40-F): no quarterly numbers."""
    return _meta_cached(("ann", cik), lambda: (
        bool(q("SELECT 1 FROM financials WHERE cik=? AND period_type='FY' LIMIT 1", (cik,))) and
        not q("SELECT 1 FROM financials WHERE cik=? AND period_type='Q' AND item IN ('revenue','net_income') LIMIT 1", (cik,))
    ))


def _costs_include_nonop(values: dict) -> bool:
    """True when Total Costs & Expenses exceeds operating costs (Revenue - Operating Income) by >2% of revenue,
    indicating it includes interest or other non-operating items and belongs below Operating Income."""
    rev_map = values.get("revenue") or {}
    ce_map = values.get("costs_and_expenses") or {}
    op_map = values.get("operating_income") or {}
    common = sorted(set(rev_map) & set(ce_map) & set(op_map), reverse=True)[:3]
    checked, hits = 0, 0
    for pk in common:
        rev = rev_map[pk].get("v")
        ce = ce_map[pk].get("v")
        op = op_map[pk].get("v")
        if rev is None or ce is None or op is None or rev <= 0:
            continue
        checked += 1
        if ce > (rev - op) + 0.02 * abs(rev):
            hits += 1
    return hits > 0 and hits * 2 >= checked


@app.get("/api/statements/{ticker}")
def statements(ticker: str, period: str = "FY"):
    t = _resolve_ticker(ticker)
    cik = cik_of(t)
    rows = q("SELECT * FROM financials WHERE cik=? AND period_type=?", (cik, period))
    periods, values = _table(rows, "item", period, flags_for(cik, t))
    used_accns = {c["accn"] for by_p in values.values() for c in by_p.values() if c.get("accn")}
    filings_map = {}
    if used_accns:
        frows = q("SELECT accn, form, filing_date, report_date, primary_doc FROM filings WHERE cik=?", (cik,))
        by_accn = {fr["accn"]: fr for fr in frows}
        for accn in used_accns:
            fr = by_accn.get(accn)
            filings_map[accn] = dict(
                form=fr["form"] if fr else None,
                filed=fr["filing_date"] if fr else None,
                report_date=fr["report_date"] if fr else None,
                url=_edgar_url(cik, accn, fr["primary_doc"] if fr else None),
            )
    out = []
    for i in ITEMS:
        if i["key"] in values:
            out.append(dict(key=i["key"], label=i["label"], statement=i["statement"],
                            fmt=KIND_FMT[i["kind"]], bold=i["key"] in BOLD,
                            derived=not i["tags"], values=values[i["key"]]))
    if _costs_include_nonop(values):
        ci = next((idx for idx, r in enumerate(out) if r["key"] == "costs_and_expenses"), None)
        pi = next((idx for idx, r in enumerate(out) if r["key"] == "pretax_income"), None)
        if ci is not None and pi is not None and ci < pi:
            row = out.pop(ci)
            out.insert(pi - 1, row)
    return dict(periods=periods, rows=out, statements=STATEMENT_NAMES, currency=reporting_currency(cik),
                converted_from=converted_from(cik), annual_only=annual_only(cik), filings=filings_map)


@app.get("/api/metrics/{ticker}")
def metrics(ticker: str, period: str = "FY"):
    cik = cik_of(_resolve_ticker(ticker))
    rows = q("SELECT * FROM metrics WHERE cik=? AND period_type=?", (cik, period))
    periods, values = _table(rows, "metric", period, {})
    out = [dict(key=k, label=l, group=g, fmt=f, values=values[k]) for k, l, g, f in METRICS if k in values]
    return dict(periods=periods, rows=out, currency=reporting_currency(cik),
                converted_from=converted_from(cik), annual_only=annual_only(cik))


@app.get("/api/filings/{ticker}")
def company_filings(ticker: str):
    """Stored SEC filings for one company, newest first, with direct SEC EDGAR document links."""
    t = _resolve_ticker(ticker)
    cik = cik_of(t)
    rows = q("SELECT accn, form, filing_date, report_date, primary_doc FROM filings WHERE cik=? "
             "ORDER BY filing_date DESC, accn DESC", (cik,))
    return dict(
        cik=cik,
        ticker=t,
        edgar_browse_url=f"https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={int(cik):010d}&owner=exclude&count=40",
        filings=[
            dict(
                accn=r["accn"],
                form=r["form"],
                filing_date=r["filing_date"],
                report_date=r["report_date"],
                primary_doc=r["primary_doc"],
                url=_edgar_url(cik, r["accn"], r["primary_doc"]),
            )
            for r in rows
        ],
    )


@app.get("/api/segments/{ticker}")
def segments(ticker: str, period: str = "FY", breakdown: str = "", item: str = "revenue"):
    t = _resolve_ticker(ticker)
    cik = cik_of(t)
    avail = q("SELECT breakdown, item, COUNT(*) n FROM segment_financials WHERE cik=? AND in_partition=1 "
              "GROUP BY breakdown, item", (cik,))
    bds = [b for b in BREAKDOWNS if any(a["breakdown"] == b and a["item"] == "revenue" for a in avail)]
    if not bds:
        return dict(breakdowns=[], members=[], periods=[])
    bd = breakdown if breakdown in bds else bds[0]
    rows = q("SELECT * FROM segment_financials WHERE cik=? AND breakdown=? AND item=? AND period_type=?",
             (cik, bd, item, period))
    flags = flags_for(cik, t)
    periods = {}
    members = {}
    for r in rows:
        periods[r["end_date"]] = dict(key=r["end_date"], end=r["end_date"], fy=r["fiscal_year"],
                                      fq=r["fiscal_quarter"], cq=r["calendar_quarter"],
                                      label=period_label(period, r["fiscal_year"], r["fiscal_quarter"]),
                                      flag=flags.get((f"seg:{bd}", period, r["fiscal_year"], r["fiscal_quarter"])))
        m = members.setdefault(r["member_key"], dict(key=r["member_key"], label=_clean_seg_label(r["member_label"]), values={}))
        m["values"][r["end_date"]] = dict(v=r["value"], part=r["in_partition"], m=r["method"], src=r["source"])
    tot = {r["end_date"]: r["value"] for r in
           q("SELECT end_date, value FROM financials WHERE cik=? AND item=? AND period_type=?", (cik, item, period))}
    mem = sorted(members.values(), key=lambda m: -(m["values"][max(m["values"])]["v"] or 0))
    return dict(breakdowns=[dict(key=b, label=BREAKDOWNS[b]) for b in bds], breakdown=bd,
                items=sorted({a["item"] for a in avail if a["breakdown"] == bd}),
                periods=sorted(periods.values(), key=lambda p: p["end"]), members=mem, totals=tot)


@app.get("/api/valuation/{ticker}")
def valuation(ticker: str, live: int = 0):
    t = _resolve_ticker(ticker)
    rows = q("SELECT * FROM valuation_daily WHERE ticker=? ORDER BY date", (t,))
    if not rows:
        return dict(dates=[], series={}, fields=[])
    rp = regular_price(quote.get_quote(t)) if live else None
    if rp:   # today's point at the live regular-session price (replaces a stored row for the same day)
        price, day, _ = rp
        last = rows[-1]
        if day and day >= last["date"]:
            row = {**live_valuation(last, price), "date": day}
            rows = rows[:-1] + [row] if day == last["date"] else rows + [row]
    return dict(dates=[r["date"] for r in rows],
                series={k: [r[k] for r in rows] for k, _, _ in VALUATION + [("close", "", "")]},
                fields=[dict(key=k, label=l, fmt=f) for k, l, f in VALUATION])


@app.get("/api/dcf/{ticker}")
def dcf(ticker: str, live: int = 0):
    """Everything the DCF on the Valuation tab starts from: free cash flow (TTM and per fiscal year), stock-based
    pay, shares, debt, cash and the growth rates the defaults come from. The model itself runs in the screen,
    so moving a number answers at once. Shares and net debt are the ones behind the app's market cap and EV."""
    t = _resolve_ticker(ticker)
    c = company(t)
    if not c or not c.get("cik"):
        return dict(ok=False, reason="no_financials")
    cik = c["cik"]
    info = company_info(t, live)
    val = info.get("valuation") or {}
    kind = "bank" if info.get("is_bank") else "insurer" if info.get("is_insurer") else None
    ttm = latest_by_item("financials", "item", cik, "TTM", ["fcf", "revenue", "sbc", "operating_cf", "capex"])
    bal = latest_by_item("financials", "item", cik, "Q",
                         ["cash_and_sti", "total_debt", "noncontrolling_interest", "shares_outstanding"])
    if not ttm.get("fcf") and not bal:      # annual-only filers (20-F): the latest fiscal year instead
        bal = latest_by_item("financials", "item", cik, "FY",
                             ["cash_and_sti", "total_debt", "noncontrolling_interest", "shares_outstanding"])
    rows = q("SELECT fiscal_year fy, item, value, end_date FROM financials WHERE cik=? AND period_type='FY' "
             "AND item IN ('fcf','revenue','sbc','credit_loss_provision','net_income','d_and_a','capex') "
             "ORDER BY fiscal_year", (cik,))
    years = {}
    for r in rows:
        y = years.setdefault(r["fy"], dict(fy=r["fy"], end=r["end_date"]))
        y[r["item"]] = r["value"]
    history = [y for _, y in sorted(years.items()) if y.get("fcf") is not None][-10:]
    if not ttm.get("fcf") and history:
        last = history[-1]
        ttm = dict(fcf=last.get("fcf"), revenue=last.get("revenue"), sbc=last.get("sbc"), from_fy=last["fy"])

    def cagr(key, n=5):
        h = [y for y in history if y.get(key) is not None]
        if len(h) <= n:
            n = len(h) - 1
        if n < 3:
            return None
        a, b = h[-1 - n][key], h[-1][key]
        return (b / a) ** (1 / n) - 1 if a and a > 0 and b and b > 0 else None

    # analysts: revenue growth of the coming fiscal years, and their EPS growth per year for the next 5 years
    est = estimates.full(t, c) or {}
    rev_est = [dict(fy=a["fy"], growth=a.get("revenue_growth")) for a in est.get("annual", [])
               if a.get("est") and a.get("revenue_growth") is not None]
    ltg = next((g.get("stock") for g in est.get("growth", []) if g.get("period") == "LTG"), None)

    price = info.get("price")
    shares = val.get("shares_outstanding") or bal.get("shares_outstanding")
    debt, cash, nci = bal.get("total_debt") or 0, bal.get("cash_and_sti") or 0, bal.get("noncontrolling_interest") or 0
    return dict(ok=True, ticker=t, kind=kind, price=price, price_date=info.get("price_date"),
                beta=c.get("beta"),
                market_cap=val.get("market_cap"), shares=shares, debt=debt, cash=cash, minority=nci,
                net_debt=debt - cash + nci, ttm=ttm, history=history,
                cagr=dict(revenue=cagr("revenue"), fcf=cagr("fcf")), revenue_est=rev_est[:3], ltg=ltg,
                lender=None if kind else _dcf_lender(cik, ttm))


def _dcf_lender(cik, ttm):
    """A company that lends to its customers but is not a bank (MercadoLibre, PayPal): its operating cash flow adds
    back the expected loan losses as "non-cash", while the money it lends out sits under investing, so free cash flow
    never pays for the loans. The DCF then starts from free cash flow minus those losses (what a loan book that stops
    growing costs each year) and charges each projected year for the growth of the loan book.
    Only when the loan book is a real part of the company and its new loans are really under investing: a lender
    that keeps them in operating cash flow (SoFi, CarMax) already pays for them in free cash flow."""
    bal = latest_by_item("financials", "item", cik, "Q", ["loans_receivable", "loan_funding_debt", "total_assets"])
    if not bal.get("loans_receivable"):
        bal = latest_by_item("financials", "item", cik, "FY", ["loans_receivable", "loan_funding_debt", "total_assets"])
    t = latest_by_item("financials", "item", cik, "TTM", ["credit_loss_provision"])
    loans, assets = bal.get("loans_receivable"), bal.get("total_assets")
    prov = t.get("credit_loss_provision") if ttm.get("from_fy") is None else None
    rows = q("SELECT fiscal_year fy, item, value FROM financials WHERE cik=? AND period_type='FY' AND item IN "
             "('loans_receivable','credit_loss_provision','operating_cf','investing_cf','capex','net_income','d_and_a') "
             "ORDER BY fiscal_year", (cik,))
    fy = {}
    for r in rows:
        fy.setdefault(r["fy"], {})[r["item"]] = r["value"]
    years = sorted(y for y, v in fy.items() if v.get("loans_receivable") is not None)
    if len(years) < 2 or years[-1] - years[-2] != 1:
        return None
    a, b = fy[years[-2]], fy[years[-1]]
    if prov is None:
        prov = b.get("credit_loss_provision")
    ocf = b.get("operating_cf") or 0
    if not (loans and assets and prov and prov > 0 and ocf > 0):
        return None
    if loans < 0.05 * assets or prov < 0.05 * ocf:      # a few bad trade receivables, not a lender
        return None
    lent = b["loans_receivable"] - a["loans_receivable"] + (b.get("credit_loss_provision") or 0)
    outside = -(b.get("investing_cf") or 0) - (b.get("capex") or 0)     # net outflow under investing besides capex
    # the new loans are under investing when investing shows the outflow, or when operating cash flow is not held
    # back by them: at least about what the company earns plus depreciation. PayPal sells investments in the same
    # years, so its investing cash flow can be positive although the loans are there; SoFi and CarMax lend from
    # operating cash flow, which then falls far below their earnings.
    earned = (b.get("net_income") or 0) + (b.get("d_and_a") or 0)
    if lent <= 0 or (outside < 0.5 * lent and not (earned > 0 and ocf >= 0.9 * earned)):
        return None
    funded = bal.get("loan_funding_debt")
    # what the lender earns in cash without growing its balance sheet: net income (credit losses already taken
    # off) + depreciation - capex. Its operating cash flow also holds the customer money and loans flowing in.
    e = latest_by_item("financials", "item", cik, "FY" if ttm.get("from_fy") else "TTM", ["net_income", "d_and_a", "capex"])
    earnings = (e["net_income"] + (e.get("d_and_a") or 0) - (e.get("capex") or 0)) if e.get("net_income") is not None else None
    return dict(provision=prov, earnings=earnings, loans=loans, debt_share=min(1.0, funded / loans) if funded and funded > 0 else None,
                lent_fy=dict(fy=years[-1], lent=lent, investing=outside))


# --------------------------------------------------------------------------- compare / chart builder
@app.get("/api/fields")
def fields(tickers: str = ""):
    groups = [dict(group="Financials: " + STATEMENT_NAMES[s], fields=[
        dict(key=f"item:{i['key']}", label=i["label"], fmt=KIND_FMT[i["kind"]]) for i in ITEMS if i["statement"] == s])
        for s in STATEMENT_NAMES]
    mg = {}
    for k, l, g, f in METRICS:
        mg.setdefault(g, []).append(dict(key=f"metric:{k}", label=l, fmt=f))
    groups += [dict(group=g, fields=v) for g, v in mg.items()]
    groups.append(dict(group="Valuation (at quarter end)",
                       fields=[dict(key=f"val:{k}", label=l, fmt=f) for k, l, f in VALUATION]))
    groups.append(dict(group="Analyst estimates (daily snapshots)", fields=[
        dict(key=f"est:{k}", label=l, fmt=f) for k, l, f in ANALYST_FIELDS]))
    ts = [_resolve_ticker(x) for x in tickers.upper().split(",") if x]
    if ts:
        snaps = _get_company_snapshots(ts)
        seg = []
        for t in ts:
            for s in (snaps.get(t, {}).get("segments_fy") or []):
                lab = s.get("label") or ""
                if ": " in lab:
                    tk, rest = lab.split(": ", 1)
                    rest = re.sub(r"\s+revenue$", "", rest, flags=re.I)
                    lab = _compare_seg_label(tk, rest)
                seg.append({**s, "label": lab})
        if seg:
            groups.append(dict(group="Segments (revenue)", fields=seg))
        # only the fields at least one of these companies has data for (no bank lines for Apple and
        # Microsoft, no financials at all for ETFs)
        have = {k for t in ts for k in (snaps.get(t, {}).get("fields") or [])}
        groups = [dict(g, fields=[f for f in g["fields"] if f["key"] in have or f["key"].startswith("seg:")])
                  for g in groups]
        groups = [g for g in groups if g["fields"]]
    return groups


def _fields_with_data(ts):
    ph = ",".join("?" * len(ts))
    ciks = [r["cik"] for r in q(f"SELECT cik FROM companies WHERE ticker IN ({ph})", ts)]
    have = set()
    if ciks:
        cph = ",".join("?" * len(ciks))
        have |= {"item:" + r["k"] for r in q(f"SELECT DISTINCT item k FROM financials WHERE cik IN ({cph})", ciks)}
        have |= {"metric:" + r["k"] for r in q(f"SELECT DISTINCT metric k FROM metrics WHERE cik IN ({cph}) "
                                                f"AND value IS NOT NULL", ciks)}
    counts = q(f"SELECT {', '.join(f'COUNT({k}) AS {k}' for k, _, _ in VALUATION)} FROM valuation_daily "
               f"WHERE ticker IN ({ph})", ts)
    have |= {"val:" + k for k, _, _ in VALUATION if counts and counts[0][k]}
    if q(f"SELECT 1 FROM analyst_estimates WHERE ticker IN ({ph}) LIMIT 1", ts):
        have |= {"est:" + k for k, _, _ in ANALYST_FIELDS}
    return have


# metric -> the line item whose consistency check decides its warning sign
METRIC_INPUT = {"gross_margin": "gross_profit", "net_margin": "net_income", "roe": "net_income",
                "operating_margin": "operating_income", "fcf_margin": "fcf"}


def _flag_of(flags, item, period, fy, fq):
    """Warning text for one point of a chart (TTM: any of its four quarters)."""
    if period != "TTM":
        return flags.get((item, period, fy, fq))
    if fq is None:
        return None
    for _ in range(4):
        f = flags.get((item, "Q", fy, fq))
        if f:
            return f
        fy, fq = (fy, fq - 1) if fq > 1 else (fy - 1, 4)
    return None


_Q_END = {"1": "03-31", "2": "06-30", "3": "09-30", "4": "12-31"}


@app.get("/api/series")
def series(tickers: str, field: str, period: str = "TTM"):
    """Values per ticker on a calendar-quarter timeline: {ticker: [[date, value, label, warning], ...]}."""
    ts = [x for x in tickers.upper().split(",") if x]
    out = {t: [] for t in ts}
    if not ts:
        return out
    kind, _, name = field.partition(":")
    if kind in ("item", "metric"):
        ph = ",".join("?" * len(ts))
        cos = {r["ticker"]: r for r in q(f"SELECT cik, ticker FROM companies WHERE ticker IN ({ph})", ts)}
        ciks = [cos[t]["cik"] for t in ts if t in cos and cos[t].get("cik")]
        if not ciks:
            return out
        table, col = ("financials", "item") if kind == "item" else ("metrics", "metric")
        item = name if kind == "item" else METRIC_INPUT.get(name) or next(
            (i["key"] for i in sorted(ITEMS, key=lambda i: -len(i["key"])) if name.startswith(i["key"] + "_")), None)
        cph = ",".join("?" * len(ciks))
        by_cik: dict[int, list] = {}
        for r in q(f"SELECT cik, calendar_quarter, fiscal_year, fiscal_quarter, value, end_date FROM {table} "
                   f"WHERE cik IN ({cph}) AND {col}=? AND period_type=? ORDER BY cik, end_date",
                   (*ciks, name, period)):
            if r["value"] is not None:
                by_cik.setdefault(r["cik"], []).append(r)
        snaps = _get_company_snapshots(ts) if item else {}
        dv = db.data_version(path=DB_PATH) if item else 0
        sver = db.screener_version(path=DB_PATH) if item else 0
        to_persist: dict[str, dict] = {}
        for t in ts:
            c = cos.get(t)
            if not c or not c.get("cik"):
                continue
            if item:
                cik_i = c["cik"]
                snap_i = snaps.get(t) or {}
                hit = _flag_cache.get(cik_i)
                if hit and hit[0] == dv:
                    flags = hit[1]
                elif "flags" in snap_i:
                    flags = _unpack_flags(snap_i["flags"])
                    _flag_cache[cik_i] = (dv, flags)
                else:
                    flags = _compute_flags(cik_i)
                    _flag_cache[cik_i] = (dv, flags)
                    if snap_i:
                        updated_snap = dict(snap_i, flags=_pack_flags(flags))
                        to_persist[t] = updated_snap
                        with _snap_lock:
                            _snap_mem[t] = (sver, updated_snap)
            else:
                flags = {}
            out[t] = [
                [cq_date(r["calendar_quarter"]), r["value"],
                 period_label(period, r["fiscal_year"], r["fiscal_quarter"]),
                 _flag_of(flags, item, period, r["fiscal_year"], r["fiscal_quarter"]) if item else None,
                 r["end_date"]]
                for r in by_cik.get(c["cik"], ())
            ]
        if to_persist:
            _save_company_snapshots(to_persist, sver)
        return out
    if kind == "val" and name in VALUATION_KEYS:      # only known columns: the name goes into the query
        ph = ",".join("?" * len(ts))
        rows = q(f"SELECT ticker, "
                 f"substr(date, 1, 4) || 'Q' || ((CAST(substr(date, 6, 2) AS INTEGER) - 1) / 3 + 1) AS qtr, "
                 f"MAX(date) AS max_d, {name} AS v "
                 f"FROM valuation_daily WHERE ticker IN ({ph}) AND {name} IS NOT NULL "
                 f"GROUP BY ticker, qtr ORDER BY ticker, max_d", ts)
        for r in rows:
            if r["v"] is not None:
                qtr = r["qtr"]
                yr, qn = qtr[:4], qtr[5:]
                end_d = f"{yr}-{_Q_END[qn]}" if qn in _Q_END else r["max_d"]
                out[r["ticker"]].append([end_d, float(r["v"]), qtr])
        return out
    for t in ts:
        c = company(t)
        pts = []
        if kind == "seg" and c:
            bd, key, item = name.split(":")
            for r in q("SELECT calendar_quarter, fiscal_year, fiscal_quarter, value, end_date FROM segment_financials "
                       "WHERE cik=? AND breakdown=? AND member_key=? AND item=? AND period_type=? ORDER BY end_date",
                       (c["cik"], bd, key, item, period)):
                pts.append([cq_date(r["calendar_quarter"]), r["value"],
                            period_label(period, r["fiscal_year"], r["fiscal_quarter"]), None, r["end_date"]])
        elif kind == "est":
            pts = estimates.snapshot_series(t, c, name)
        out[t] = [p for p in pts if p[1] is not None]
    return out


@app.get("/api/peers")
def peers(tickers: str, n: int = 5):
    """Compare's "Add peers": the largest companies in the same industry (then sector) as these tickers."""
    ts = [_resolve_ticker(x) for x in tickers.upper().split(",") if x][:20]
    return sectors.peers(screener.rows(), ts, max(1, min(n, 10)))


@app.get("/api/estimates_annual")
def estimates_annual(tickers: str):
    """Per ticker the yearly revenue / EPS list of the Estimates tab: reported years plus analyst estimates
    (est=True) for the coming fiscal years. Compare draws the estimates as (E) bars."""
    raw_ts = [x for x in tickers.upper().split(",") if x]
    canon = {t: _resolve_ticker(t) for t in raw_ts}
    snaps = _get_company_snapshots(list(dict.fromkeys(canon.values())))
    return {t: snaps[canon[t]].get("estimates_annual", []) for t in raw_ts}


# ---------------------------------------------------------------- export (Compare: chart as PNG, data as CSV)
# Written by the server, not downloaded by the browser: downloads often do not work inside the app window.
def export_dir():
    """The user's Downloads folder, or data/exports when there is none."""
    d = Path.home() / "Downloads"
    if not d.is_dir():
        d = DATA_DIR / "exports"
        d.mkdir(parents=True, exist_ok=True)
    return d


@app.post("/api/export")
def export_file(payload: dict):
    import base64
    kind = payload.get("kind")
    if kind not in ("png", "csv"):
        raise HTTPException(400, "kind must be png or csv")
    name = re.sub(r"[^\w\-. ,()+&]+", "_", str(payload.get("name") or "chart")).strip(" ._")[:80] or "chart"
    data = payload.get("data") or ""
    if kind == "png":
        raw = base64.b64decode(data.split(",", 1)[-1])
        if not raw.startswith(b"\x89PNG"):
            raise HTTPException(400, "not a PNG image")
    else:
        raw = ("\ufeff" + data).encode("utf-8")      # BOM: Excel then reads the text as UTF-8
    if config.is_cloud():
        media = "image/png" if kind == "png" else "text/csv; charset=utf-8"
        return _download_response(f"{name}.{kind}", raw, media)
    d = export_dir()
    path = d / f"{name}.{kind}"
    n = 2
    while path.exists():
        path = d / f"{name} ({n}).{kind}"
        n += 1
    path.write_bytes(raw)
    return dict(path=str(path))


@app.post("/api/tax/export")
def tax_export(payload: dict, _user: dict | None = Depends(_require_user)):
    """Box 3 overview of one year as CSV (Excel) or PDF, written to Downloads locally or downloaded in cloud mode."""
    fmt = payload.get("format")
    if fmt not in ("csv", "pdf"):
        raise HTTPException(400, "format must be csv or pdf")
    try:
        name, raw = tax.export(payload.get("year"), fmt, payload.get("page") or {})
    except ValueError as e:
        raise HTTPException(400, str(e))
    if config.is_cloud():
        media = "application/pdf" if fmt == "pdf" else "text/csv; charset=utf-8"
        return _download_response(f"{name}.{fmt}", raw, media)
    d = export_dir()
    path = d / f"{name}.{fmt}"
    n = 2
    while path.exists():
        path = d / f"{name} ({n}).{fmt}"
        n += 1
    path.write_bytes(raw)
    return dict(path=str(path))


@app.post("/api/reveal")
def reveal(payload: dict):
    """Open the export folder with the file selected (only files in the export folder, and only in the local window)."""
    _require_local()
    if close_window is None:
        return dict(ok=False)
    path = Path(str(payload.get("path") or ""))
    if path.parent.resolve() != export_dir().resolve() or not path.exists():
        raise HTTPException(400, "not an exported file")
    if sys.platform == "win32":
        subprocess.Popen(["explorer", "/select,", str(path)])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path.parent)])
    return dict(ok=True)


# ---------------------------------------------------------------- screener (see stockterminal/screener.py)
def _warm_all_caches():
    """Load read-heavy shared caches into RAM from DB snapshots so visitors never hit cold I/O."""
    from .. import heatmap
    for fn in (screener.rows, _companies_base, _ticker_rows, heatmap.members, _refresh_fresh_status):
        try:
            fn()
        except Exception:  # noqa: BLE001  an empty or odd database only means the page builds it when opened
            pass


def _screener_warm():
    time.sleep(1)
    _warm_all_caches()
    if os.environ.get("STOCKTERMINAL_SELFTEST"):
        return
    last_dv = db.data_version(path=DB_PATH)
    # Quietly watch data_version every 5 min so post-daily-update reloads warm RAM before visitors arrive.
    while True:
        time.sleep(300)
        try:
            cur_dv = db.data_version(path=DB_PATH)
            if cur_dv != last_dv:
                last_dv = cur_dv
                _warm_all_caches()
        except Exception:  # noqa: BLE001
            pass


@app.on_event("startup")
def _start_screener_warm():
    threading.Thread(target=_screener_warm, daemon=True).start()


@app.get("/api/data-health")
def data_health(_admin: dict | None = Depends(_require_admin)):
    """Every company with a number that cannot be right (stockterminal/health.py), worst first.
    A maintenance page: admins only in cloud mode (blueprint §10), open in local mode."""
    from .. import health
    return health.summary(screener.rows())


def _live_rows(rows):
    """Screener rows re-priced at live (regular-session) prices; rows without a quote stay as stored."""
    qs = quote.get_quotes([r["ticker"] for r in rows], regular_only=True)
    out = []
    for r in rows:
        rp = regular_price(qs.get(r["ticker"]))
        out.append(screener.reprice(r, rp[0], qs[r["ticker"]]["regular"].get("change_pct"), rp[2], rp[1]) if rp else r)
    return out


@app.get("/api/screener")
def screener_rows(live: int = 0):
    """Every loaded company with ~75 numbers (database only, kept in memory). live=1: live prices (one
    batched quote request) and every price-based number recalculated with them."""
    rows = screener.rows()
    out = rows
    if live and rows:
        out = _live_rows(rows)
    return dict(fields=[dict(key=k, label=l, group=g, fmt=f, tip=t) for k, l, g, f, t in screener.FIELDS],
                rows=[screener.public(r) for r in out], live=bool(live))


@app.get("/api/screener/fields")
def screener_fields():
    """The Screener's numbers (key, label, group, explanation) without the rows: what search offers as numbers."""
    return [dict(key=k, label=l, group=g, fmt=f, tip=t) for k, l, g, f, t in screener.FIELDS if f != "text"]


@app.get("/api/screener/sparks")
def screener_sparks(t: str = ""):
    """Mini charts for the Screener's Charts view: about three months of daily closes (at most 60 points) for up to
    60 tickers at a time (only the tiles on screen ask). {ticker: [close, ...]}, oldest first."""
    ticks = [x.strip().upper() for x in (t or "").split(",") if re.fullmatch(r"[A-Za-z0-9.\-]{1,12}", x.strip())][:60]
    if not ticks:
        return {}
    since = (dt.date.today() - dt.timedelta(days=92)).isoformat()
    ph = ",".join("?" * len(ticks))
    hist: dict[str, list[float]] = {}
    for r in q(f"SELECT ticker, close FROM prices WHERE ticker IN ({ph}) AND date>=? AND close IS NOT NULL "
               "ORDER BY ticker, date", (*ticks, since)):
        hist.setdefault(r["ticker"], []).append(r["close"])
    out = {}
    for k, xs in hist.items():
        stepn = max(1, -(-len(xs) // 60))
        out[k] = xs[::stepn] + ([xs[-1]] if (len(xs) - 1) % stepn else [])
    return out


_qc_lock = threading.Lock()
_qc_spark: dict[str, tuple[float, list, list]] = {}   # ticker -> (time, dates, closes) of about 3 months of daily closes
_qc_index: dict = {"id": None, "rows": {}}
_QC_TTL = 3600.0


def _qc_closes(t):
    """About three months of daily closes (at most 64 points), cached an hour per ticker (one small query)."""
    now = time.monotonic()
    with _qc_lock:
        hit = _qc_spark.get(t)
        if hit and now - hit[0] < _QC_TTL:
            return hit[1], hit[2]
    since = (dt.date.today() - dt.timedelta(days=92)).isoformat()
    xs = [(r["date"], r["close"]) for r in q("SELECT date, close FROM prices WHERE ticker=? AND date>=? AND close IS NOT NULL ORDER BY date", (t, since))]
    stepn = max(1, -(-len(xs) // 64))
    pts = xs[::stepn] + ([xs[-1]] if xs and (len(xs) - 1) % stepn else [])
    dates, closes = [d for d, _ in pts], [c for _, c in pts]
    with _qc_lock:
        if len(_qc_spark) > 3000:                     # keep the 2 GB server small: drop the oldest half
            for k in sorted(_qc_spark, key=lambda k: _qc_spark[k][0])[:1500]:
                _qc_spark.pop(k, None)
        _qc_spark[t] = (now, dates, closes)
    return dates, closes


def _qc_row(t):
    """The Screener row of a company (the in-memory table, indexed once per table version)."""
    rows = screener.rows()
    with _qc_lock:
        if _qc_index["id"] is not id(rows):
            _qc_index.update(id=id(rows), rows={r["ticker"]: r for r in rows})
        return _qc_index["rows"].get(t)


@app.get("/api/quote-card/{ticker}")
def quote_card(ticker: str, request: Request):
    """The ticker hover card (blueprint §4.5): name, exchange, sector > industry, price + change (regular session,
    from the shared quote cache), about three months of daily closes for the mini chart, and four key numbers
    (stocks: market cap, P/E, revenue growth, gross margin; ETFs: assets, expense ratio, yield, 1-year return).
    Shared data only, nothing personal; the closes are cached an hour per ticker."""
    if not re.fullmatch(r"[A-Za-z0-9.\-^=]{1,12}", ticker or ""):
        raise HTTPException(400, "Unknown ticker")
    if config.is_cloud():
        _rate_limit("quote_card", _client_ip(request), limit=240, window_sec=60)
    t = _norm_ticker(ticker)
    row = _qc_row(t)
    etf_row = None if row else next((r for r in _etf_list_base() if r["ticker"] == t), None)
    if not row and not etf_row:
        c = q("SELECT name FROM tickers WHERE ticker=? LIMIT 1", (t,)) if t else []
        if not c:
            raise HTTPException(404, "Unknown ticker")
    co = q("SELECT exchange FROM companies WHERE ticker=? LIMIT 1", (t,)) if row else []
    dates, closes = _qc_closes(t)
    price = change = None
    live = False
    qt = quote.cached(t) or quote.get_quote(t)
    rp = regular_price(qt)
    if rp:
        price, live = rp[0], rp[2]
        change = ((qt or {}).get("regular") or {}).get("change_pct")
    if price is None:
        src = row or etf_row or {}
        price = src.get("price") if row else src.get("close")
        change = src.get("change")
    if closes and price and live:
        closes = closes + [price]
        dates = dates + [dt.date.today().isoformat()]
    if etf_row:
        stats = [dict(key="assets", label="Assets", value=etf_row.get("total_assets"), fmt="big"),
                 dict(key="expense_ratio", label="Expense", value=etf_row.get("expense_ratio"), fmt="pct2"),
                 dict(key="yield", label="Yield", value=etf_row.get("yield"), fmt="pct2"),
                 dict(key="r_1y", label="1Y", value=etf_row.get("r_1y"), fmt="signed")]
    elif row:
        stats = [dict(key="market_cap", label="Market cap", value=row.get("market_cap"), fmt="big"),
                 dict(key="pe", label="P/E", value=row.get("pe"), fmt="x"),
                 dict(key="revenue_yoy", label="Rev YoY", value=row.get("revenue_yoy"), fmt="signed"),
                 dict(key="gross_margin", label="Gross margin", value=row.get("gross_margin"), fmt="pct")]
    else:
        stats = []
    return dict(
        ticker=t, etf=bool(etf_row), loaded=bool(row or etf_row),
        name=(row or etf_row or {}).get("name") or (db.readable_name(c[0]["name"]) if not (row or etf_row) else "") or t,
        exchange=(co[0]["exchange"] if co else None) or None,
        sector=(row or {}).get("sector"), industry=(row or {}).get("industry"), category=(etf_row or {}).get("category"),
        price=price, change=change, live=live, extended=(qt or {}).get("extended"),
        spark=closes, spark_from=dates[0] if dates else None, spark_to=dates[-1] if dates else None,
        stats=[x for x in stats if x["value"] is not None],
    )


@app.get("/api/sectors")
def sectors_overview():
    """The Sectors page: every sector with its medians (stockterminal/sectors.py, from the Screener table)."""
    return sectors.overview(screener.rows())


@app.get("/api/sectors/performance")
def sectors_performance(request: Request, sector: str | None = None, live: int = 0):
    """Sectors (or the industries of one sector) with their market-cap-weighted return over 1D, 1W, 1M, 3M, YTD,
    1Y and 5Y (stockterminal/sectors.py: performance). live=1: today's move from live prices."""
    rows = screener.rows()
    if live and rows:
        if config.is_cloud():
            _rate_limit("sector_perf", _client_ip(request), limit=30, window_sec=60)
        rows = _live_rows(rows)
    out = sectors.performance(rows, sector)
    if sector and not out["groups"]:
        raise HTTPException(404, "No such sector")
    return out


@app.get("/api/heatmap")
def heatmap_rows(request: Request, universe: str = "sp500", live: int = 0):
    """The Markets heatmap (stockterminal/heatmap.py): one row per company of S&P 500 / Nasdaq 100 / All US with
    market cap, returns, P/E and dividend yield. live=1: today's move from live prices."""
    from .. import heatmap
    rows = screener.rows()
    out = heatmap.build(rows, universe)
    if live and out["rows"]:
        if config.is_cloud():
            _rate_limit("heatmap", _client_ip(request), limit=30, window_sec=60)
        mine = {r["ticker"] for r in out["rows"]}
        # re-price the full Screener rows (they carry the bases of the returns), then keep the heatmap's fields
        out["rows"] = heatmap.build(_live_rows([r for r in rows if r["ticker"] in mine]), "all")["rows"]
    return out


@app.get("/api/sectors/names")
def sectors_names():
    """Every sector and industry (Ctrl+K finds them)."""
    return sectors.names(screener.rows())


@app.get("/api/sectors/group")
def sectors_group(sector: str, industry: str | None = None):
    """One sector (with its industries) or one industry: medians and every company with its ranks."""
    out = sectors.group(screener.rows(), sector, industry)
    if out is None:
        raise HTTPException(404, "No companies in this group")
    return out


@app.get("/api/sectors/rank/{ticker}")
def sectors_rank(ticker: str):
    """Where one company ranks in its industry and sector (the stock page)."""
    canon = _resolve_ticker(ticker)
    out = sectors.position(screener.rows(), canon)
    if out is None:
        with db.read_conn(DB_PATH) as conn:
            exists = conn.execute("SELECT 1 FROM companies WHERE ticker=? LIMIT 1", (canon,)).fetchone()
        if exists:
            return dict(ticker=canon, sector="", industry="", sector_n=0, industry_n=0, metrics=[], items=[])
        raise HTTPException(404, "Company not in the Screener table")
    return out


@app.get("/api/compare_table")
def compare_table(tickers: str, live: int = 0):
    raw_ts = [t for t in tickers.upper().split(",") if t]
    canon = {t: _resolve_ticker(t) for t in raw_ts}
    uniq = list(dict.fromkeys(canon.values()))
    snaps = _get_company_snapshots(uniq)
    qs = quote.get_quotes(uniq) if (live and uniq) else {}
    return {t: _apply_live_company_info(snaps[canon[t]]["info"], qs.get(canon[t]) if live else None) for t in raw_ts}


# ---------------------------------------------------------------- settings (see stockterminal/settings.py)
@app.get("/api/settings")
def get_settings():
    return settings.read()


_git_commit_cache: dict = {"checked": False, "value": None}
_git_commit_lock = threading.Lock()


def _cached_git_commit():
    with _git_commit_lock:
        if _git_commit_cache["checked"]:
            return _git_commit_cache["value"]
    val = None
    try:
        r = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True,
                           timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode == 0:
            val = r.stdout.strip() or None
    except Exception:  # noqa: BLE001 - no git: the version alone is enough
        val = None
    with _git_commit_lock:
        _git_commit_cache.update(checked=True, value=val)
    return val


@app.get("/api/about")
def about():
    """Settings > About: the app version (stockterminal/__init__.py) and, in a git copy, the exact commit."""
    from .. import __version__
    from ..config import FROZEN
    from ..datasetup import last_import
    cloud = config.is_cloud()
    kind = "installed app" if FROZEN else ("cloud server" if cloud else "test copy")
    return dict(version=__version__, commit=_cached_git_commit(), data_dir="" if cloud else str(DATA_DIR),
                imported=None if cloud else last_import(), kind=kind, mode=config.app_mode(),
                window=close_window is not None)


@app.get("/api/changelog")
def changelog():
    """Parsed CHANGELOG.md releases for the Settings > About changelog dialog."""
    from .. import __version__, release_notes
    try:
        releases = release_notes.all_releases()
    except Exception:  # noqa: BLE001
        releases = []
    return dict(version=__version__, releases=releases)


@app.post("/api/data/open-folder")
def open_data_folder():
    """Settings > Data folder: show the folder in Explorer / Finder (only in the app window on this computer)."""
    _require_local()
    if close_window is None:
        return dict(opened=False)
    if sys.platform == "win32":
        os.startfile(str(DATA_DIR))  # noqa: S606 - our own data folder
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(DATA_DIR)])
    return dict(opened=True)


close_window = None   # set by app/__main__.py when the app runs in its own window (None in --serve / browser mode)


@app.get("/api/app/update")
def app_update_check(refresh: int = 0):
    """Is a newer version of the app available? (stockterminal/appupdate.py; cached an hour unless refresh=1)"""
    _require_local()
    from .. import appupdate
    return {**appupdate.check(refresh=bool(refresh)), "window": close_window is not None}


@app.post("/api/app/update")
def app_update_install():
    """Download and check the newer version (git pull, packages, self-test; rolled back when the test fails)."""
    _require_local()
    from .. import appupdate
    res = appupdate.install()
    if res.get("installing") and close_window is not None:     # the installer replaces the app: close this window
        threading.Timer(3, close_window).start()
    return res


@app.post("/api/app/restart")
def app_restart():
    """Open a fresh copy of the app (new code) and close this window. In a browser: nothing to restart here."""
    _require_local()
    if close_window is None:
        return dict(restarted=False)
    from .. import appupdate
    appupdate.restart_later()
    threading.Timer(0.5, close_window).start()
    return dict(restarted=True)


focus_window = None   # set by app/__main__.py: brings the app window to the front


@app.post("/api/app/focus")
def app_focus():
    """A second start of the app asks the open one to come to the front (app/__main__.py already_open); data says which
    data folder this copy uses, so a test copy next to the installed app still starts."""
    _require_local()
    if focus_window is not None:
        threading.Thread(target=focus_window, daemon=True).start()
    return dict(data=str(DATA_DIR), window=focus_window is not None)


pick_path = None      # set by app/__main__.py: opens the window's own folder / file chooser


_fresh_lock = threading.Lock()
_fresh_inflight: dict[tuple, threading.Event] = {}
_fresh_bg_running = False
_fresh = {"stamp": None, "prices": None, "filings": None}


def _backfill_filings_date_bg(target_path: Path):
    global _fresh_bg_running
    with _fresh_lock:
        if _fresh_bg_running:
            return
        _fresh_bg_running = True

    def _worker():
        global _fresh_bg_running
        try:
            with db.read_conn(target_path) as conn:
                fdate = conn.execute("SELECT MAX(filing_date) FROM filings").fetchone()[0] \
                    or conn.execute("SELECT MAX(filed) FROM financials").fetchone()[0]
            if fdate:
                with _fresh_lock:
                    _fresh["filings"] = fdate
                try:
                    wconn = db.connect(with_raw=False)
                    try:
                        db.ensure_snapshot_tables(wconn)
                        db.set_meta(wconn, "latest_filings_date", fdate)
                    finally:
                        wconn.close()
                except Exception:  # noqa: BLE001
                    pass
        except Exception:  # noqa: BLE001
            pass
        finally:
            with _fresh_lock:
                _fresh_bg_running = False

    threading.Thread(target=_worker, daemon=True, name="filings-date-backfill").start()


def _refresh_fresh_status():
    stamp = (str(DB_PATH), db.data_version(path=DB_PATH))
    with _fresh_lock:
        if _fresh["stamp"] == stamp:
            return _fresh["prices"], _fresh["filings"]
        ev = _fresh_inflight.get(stamp)
        if ev is None:
            ev = threading.Event()
            _fresh_inflight[stamp] = ev
            owner = True
        else:
            owner = False
    if not owner:
        ev.wait(timeout=15.0)
        with _fresh_lock:
            return _fresh["prices"], _fresh["filings"]
    try:
        with db.read_conn(DB_PATH) as conn:
            prices_date = conn.execute("SELECT MAX(date) FROM prices WHERE ticker IN ('SPY','AAPL','MSFT')").fetchone()[0] \
                or conn.execute("SELECT MAX(date) FROM prices").fetchone()[0]
            filings_date = db.get_meta("latest_filings_date", conn=conn)
            if not filings_date:
                n_cos = conn.execute("SELECT COUNT(*) FROM companies").fetchone()[0]
                if n_cos <= 50:
                    filings_date = conn.execute("SELECT MAX(filing_date) FROM filings").fetchone()[0] \
                        or conn.execute("SELECT MAX(filed) FROM financials").fetchone()[0]
                else:
                    with _fresh_lock:
                        filings_date = _fresh["filings"]
                    if not filings_date:
                        row = conn.execute("SELECT MAX(substr(updated_at, 1, 10)) FROM companies").fetchone()
                        filings_date = row[0] if row else None
                    _backfill_filings_date_bg(DB_PATH)
        with _fresh_lock:
            _fresh.update(stamp=stamp, prices=prices_date, filings=filings_date)
        return prices_date, filings_date
    finally:
        with _fresh_lock:
            if _fresh_inflight.get(stamp) is ev:
                _fresh_inflight.pop(stamp, None)
        ev.set()


@app.get("/api/data/status")
def data_status():
    """Top bar: how fresh the numbers are (newest stored daily close, Yahoo live or offline) and the progress
    of a ratio recalculation that runs in the background after a starter pack or an app update."""
    from .. import metrics
    prices_date, filings_date = _refresh_fresh_status()
    r = metrics.RECALC
    return dict(prices_date=prices_date, filings_date=filings_date, quotes=quote.status(),
                recalc=dict(done=r["done"], total=r["total"]) if r["total"] else None)


@app.get("/api/data/setup")
def data_setup_status():
    """Settings > Data and accounts / welcome screen: companies here, the starter pack on the download page,
    and the progress of getting data (stockterminal/datasetup.py)."""
    _require_local()
    from .. import datasetup
    return {**datasetup.status(), "window": close_window is not None, "can_browse": pick_path is not None}


@app.post("/api/data/setup")
def data_setup_start(body: dict):
    """{source: 'download'} = the S&P 500 starter pack; {source: 'path', path} = another copy or a .zip."""
    _require_local()
    from .. import datasetup
    try:
        return datasetup.start(body.get("source"), body.get("path"))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))


@app.delete("/api/data/setup")
def data_setup_cancel():
    _require_local()
    from .. import datasetup
    datasetup.cancel_waiting()
    return {"ok": True}


@app.post("/api/data/browse")
def data_browse(body: dict):
    """The window's chooser: a folder (another copy) or a file (a starter pack .zip). None when cancelled."""
    _require_local()
    if pick_path is None:
        raise HTTPException(400, "Type the path instead: there is no app window to choose with.")
    return {"path": pick_path(body.get("kind") == "file")}


@app.get("/api/settings/broken")
def settings_broken():
    """A damaged settings.json was replaced by the defaults: where its copy is (shown on the Settings page)."""
    if config.is_cloud():
        return dict(copy=None)
    return dict(copy=settings.broken_copy())


@app.put("/api/settings")
def put_settings(changes: dict, _user: dict | None = Depends(_require_user)):
    if config.is_cloud():
        changes = {k: v for k, v in (changes or {}).items() if k not in _CLOUD_LOCKED_SETTINGS}
        if not changes:
            return settings.read()
    try:
        out = settings.update(changes)
    except PermissionError as e:
        raise HTTPException(401, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    if changes.get("sec_email"):         # the SEC may have refused the company list without an email: try again
        threading.Thread(target=_ensure_ticker_list, daemon=True).start()
    return out


# ---------------------------------------------------------------- Trading 212 link (see stockterminal/trading212.py)
# The key and secret stay on the server side: the screen only gets status() (account, currency, last 4 of the key).
@app.get("/api/t212/status")
def t212_status(_user: dict | None = Depends(_require_user)):
    return trading212.status()


@app.put("/api/t212/connect")
def t212_connect(body: dict, _user: dict | None = Depends(_require_user)):
    try:
        out = trading212.connect(body.get("key"), body.get("secret"))
    except trading212.T212Error as e:
        raise HTTPException(400, str(e))
    trading212.sync_in_background()          # first sync right away (the whole history, can take a minute)
    return out


@app.delete("/api/t212/connect")
def t212_disconnect(_user: dict | None = Depends(_require_user)):
    return trading212.disconnect()


@app.get("/api/portfolio")
def portfolio_page(live: int = 0, quotes: int = 0, _user: dict | None = Depends(_require_user)):
    """Portfolio page; live=1 asks Trading 212 (and Yahoo) for current numbers, quotes=1 refreshes only Yahoo daily
    moves + FX rate on stored positions, else instant database + warm cache only."""
    return portfolio.build(live=bool(live), quotes=bool(quotes))


@app.get("/api/portfolio/holding/{t212_ticker}")
def portfolio_holding(t212_ticker: str, live: int = 0, _user: dict | None = Depends(_require_user)):
    """One holding's page: position, trades, dividends, price history (Yahoo) and profile."""
    out = portfolio.holding(t212_ticker, live=bool(live))
    if not out.get("found"):
        raise HTTPException(404, "This holding is not in your Trading 212 portfolio.")
    return out


@app.put("/api/portfolio/holding/{t212_ticker}/symbol")
def portfolio_symbol(t212_ticker: str, body: dict, _user: dict | None = Depends(_require_user)):
    """Choose a holding's Yahoo symbol by hand ({symbol: "VUSA.L"}, empty = automatic again)."""
    conn = db.personal_conn()
    try:
        row = conn.execute("SELECT instrument_currency FROM pf_positions WHERE t212_ticker=?", (t212_ticker,)).fetchone()
        info = portfolio.set_symbol(conn, t212_ticker, body.get("symbol"), row[0] if row else None)
    except own.OwnError as e:
        raise HTTPException(400, str(e))
    finally:
        conn.close()
    return dict(ok=True, symbol=info and info["symbol"])


@app.get("/api/portfolio/allocation")
def portfolio_allocation(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Sector / country / region / currency split, ETFs looked through, next to the FTSE All-World."""
    return allocation.build(refresh=bool(refresh))


@app.get("/api/portfolio/xray")
def portfolio_xray(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """ETF X-ray: the companies you really own, your own shares plus what is inside your ETFs."""
    return xray.build(refresh=bool(refresh))


@app.get("/api/portfolio/calendar")
def portfolio_calendar(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Earnings and dividend dates of your holdings (Yahoo) and dividends received lately (Trading 212)."""
    return events.portfolio_calendar(refresh=bool(refresh))


@app.get("/api/catalysts")
def catalysts(refresh: int = 0, ahead_days: int = 92, _user: dict | None = Depends(_require_user)):
    """Unified upcoming earnings and dividend timeline across portfolio holdings and all watchlists."""
    return events.unified_catalysts(refresh=bool(refresh), ahead_days=max(7, min(int(ahead_days), 183)))


@app.get("/api/portfolio/income")
def portfolio_income(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Projected 12-month dividend income by month and holding (Trading 212 or manual trades)."""
    from .. import pf_income
    return pf_income.build(refresh=bool(refresh))


@app.get("/api/portfolio/costs")
def portfolio_costs(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Trade costs from Trading 212 (by kind, year and holding) and the yearly cost (TER) of your ETFs."""
    return costs.build(refresh=bool(refresh))


@app.get("/api/portfolio/trades")
def portfolio_trades(_user: dict | None = Depends(_require_user)):
    """Every filled trade of the synced Trading 212 account, newest first (the Trades tab)."""
    conn = db.personal_conn()
    try:
        hide = portfolio.hidden()
        cols = ("t212_ticker", "name", "side", "fill_type", "quantity", "price", "instrument_currency", "filled_at",
                "account_currency", "net_value", "realised_pl", "fees")
        rows = [dict(zip(cols, r)) for r in conn.execute(
            f"SELECT {', '.join(cols)} FROM pf_trades WHERE fill_id IS NOT NULL AND filled_at IS NOT NULL "
            "ORDER BY filled_at DESC, id DESC")]
    finally:
        conn.close()
    for r in rows:
        r["hidden"] = r["t212_ticker"] in hide
        if r["hidden"]:
            r["name"] = "Hidden holding"
    return dict(trades=rows)


@app.get("/api/portfolio/analysis")
def portfolio_analysis(refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Your portfolio as one company (P/E, yield, growth, margins vs the world) and its risk."""
    return analysis.build(refresh=bool(refresh))


# ---------------------------------------------------------------- alerts (see stockterminal/alerts.py)
_alert_runs: dict[str, bool] = {}
_alert_lock = threading.Lock()


def _alert_key(user: dict | None) -> str:
    return (user or {}).get("id") or "_local"


@app.get("/api/alerts")
def alerts_list(limit: int = 300, offset: int = 0, ticker: str = "", q: str = "", kind: str = "", origin: str = "",
                unread: int = 0, light: int = 0, user: dict | None = Depends(_require_user)):
    """Stored alerts (newest first, filtered), the unread count for the bell, and whether a check is running.
    light=1: without the rules and the watched list (the bell, Home and the stock pages ask every minute)."""
    running = bool(_alert_runs.get(_alert_key(user)))
    return dict(alerts.listing(limit=max(1, min(limit, 1000)), offset=max(0, offset), ticker=ticker.strip() or None,
                               q=q.strip() or None, kind=kind or None, origin=origin or None, unread=bool(unread),
                               light=bool(light)), running=running)


@app.get("/api/alerts/stocks")
def alerts_stocks(_user: dict | None = Depends(_require_user)):
    """Every stock with alerts (holdings, watched, others with their own settings): the Rules page's "Your stocks"."""
    return alerts.stocks()


@app.get("/api/alerts/stock/{ticker}")
def alerts_stock(ticker: str, _user: dict | None = Depends(_require_user)):
    """One stock for the bell on its page: its own settings, where it comes from, its latest alerts."""
    return alerts.stock(_resolve_ticker(ticker))


@app.post("/api/alerts/read")
def alerts_read(payload: dict, _user: dict | None = Depends(_require_user)):
    """Mark alerts read: {ids: [...]}, {ticker: "NVDA"} (all of one stock) or {} (all)."""
    alerts.mark_read(payload.get("ids") or None, ticker=payload.get("ticker") or None)
    return dict(ok=True)


@app.post("/api/alerts/check")
def alerts_check(user: dict | None = Depends(_require_user)):
    """Check now (in the background: Yahoo per holding can take a minute); the page polls /api/alerts."""
    ak = _alert_key(user)
    uid = (user or {}).get("id")
    with _alert_lock:
        already = bool(_alert_runs.get(ak))
        if not already:
            _alert_runs[ak] = True
    if not already:
        def run():
            with auth.as_user(uid):
                try:
                    alerts.check(refresh=True, say=lambda m: None)
                except Exception:  # noqa: BLE001  stored as the last check's problem, shown on the page
                    pass
                finally:
                    with _alert_lock:
                        _alert_runs[ak] = False
        threading.Thread(target=run, daemon=True).start()
    return dict(running=True)


@app.post("/api/alerts/test")
def alerts_test(_user: dict | None = Depends(_require_user)):
    """A test message to the phone (ntfy), with the topic saved in Settings."""
    rules, _ = alerts.config()
    try:
        title, body, tags = alerts.test_message()
        alerts.push(rules, title, body, priority=4, tags=tags)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, str(e))
    return dict(ok=True)


@app.get("/api/news")
def news_list(request: Request, ticker: str = "", symbol: str = "", refresh: int = 0):
    """News of one stock (stockterminal/news.py): ?ticker=BRK.B (the app's ticker) or ?symbol=ASML.AS (Yahoo);
    refresh=0 answers from what is stored, refresh=1 asks Yahoo when it is older than half an hour."""
    if config.is_cloud() and refresh:
        _rate_limit("news", _client_ip(request), limit=20, window_sec=60)
    from .. import news
    from ..quote import yahoo_symbol
    sym = symbol.strip() or (yahoo_symbol(ticker.strip()) if ticker.strip() else "")
    if not sym or len(sym) > 20:
        raise HTTPException(400, "give a ticker or a Yahoo symbol")
    return news.get(sym, refresh=bool(refresh))


# ---------------------------------------------------------------- AI Overview (stockterminal/ai.py)
# The Google AI Studio API key stays in data/ai.json on this machine only;
# the browser only sees status() (connected, model, models, last 4 chars of the key).
@app.get("/api/ai/status")
def ai_status(request: Request):
    st = ai.status()
    if config.is_cloud():
        user = _current_user(request)
        st["quota"] = auth.ai_quota_status(user["id"], user["role"]) if (user and st.get("connected")) else None
    return st


@app.put("/api/ai/connect")
def ai_connect(body: dict):
    _require_local()
    if ai.status().get("managed"):
        raise HTTPException(400, "AI is configured by the server environment.")
    try:
        return ai.connect(
            api_key=body.get("api_key", ""),
            model=body.get("model", ""),
            keep_key=bool(body.get("keep_key")),
        )
    except ai.AIError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/ai/connect")
def ai_disconnect():
    _require_local()
    if ai.status().get("managed"):
        raise HTTPException(400, "AI is configured by the server environment.")
    return ai.disconnect()


@app.put("/api/ai/model")
def ai_set_model(body: dict):
    _require_local()
    try:
        return ai.set_model(body.get("model", ""))
    except ai.AIError as e:
        raise HTTPException(400, str(e))


@app.post("/api/ai/models/refresh")
def ai_refresh_models():
    _require_local()
    try:
        return ai.refresh_models()
    except ai.AIError as e:
        raise HTTPException(400, str(e))


@app.get("/api/ai/overview/{ticker}")
def ai_overview_get(ticker: str):
    """Cached AI overview for one stock (offline; never contacts Google AI Studio)."""
    return ai.get_overview(_resolve_ticker(ticker))


@app.post("/api/ai/overview/{ticker}")
def ai_overview_generate(ticker: str, request: Request, user: dict | None = Depends(_require_user)):
    """Generate (or regenerate) an AI overview for one stock via Google AI Studio."""
    t = _resolve_ticker(ticker)
    quota = None
    if config.is_cloud() and user:
        _rate_limit("ai_overview", user["id"], limit=12, window_sec=600)
        try:
            quota = auth.consume_ai_quota(user["id"], user["role"])
        except auth.QuotaExceededError as e:
            raise HTTPException(429, str(e))
    try:
        res = ai.generate_overview(t)
    except ai.AIError as e:
        if config.is_cloud() and user:
            auth.refund_ai_quota(user["id"])
        raise HTTPException(400, str(e))
    except Exception:
        if config.is_cloud() and user:
            auth.refund_ai_quota(user["id"])
        raise
    if quota is not None:
        res = {**res, "quota": quota}
    return res


@app.post("/api/alerts/summary")
def alerts_summary(payload: dict, _user: dict | None = Depends(_require_user)):
    """The morning summary as it would look now ({weekly: true} for the weekly one), and sent to the phone when
    {send: true} and a topic is set (stockterminal/summary.py)."""
    from .. import summary
    rules, _ = alerts.config()
    conn = db.personal_conn()
    try:
        msg = summary.build(conn, weekly=bool(payload.get("weekly")))
    finally:
        conn.close()
    if not msg:
        raise HTTPException(400, "No portfolio yet: connect Trading 212 in Settings first.")
    sent = False
    if payload.get("send"):
        try:
            alerts.push(rules, msg[0], msg[1], priority=2, tags=["sunrise"])
            sent = True
        except Exception as e:  # noqa: BLE001
            raise HTTPException(400, str(e))
        # one sent by hand counts as today's (or this week's), so the morning check does not send it again
        summary.mark_sent(weekly=bool(payload.get("weekly")))
    return dict(title=msg[0], body=msg[1], sent=sent)


@app.get("/api/earnings/{ticker}")
def earnings_latest(ticker: str):
    """The company's latest results seen by the earnings watch (last 14 days): the stock page's results bar.
    {report: null} when there is none."""
    from .. import earnings_watch
    return dict(report=earnings_watch.for_ticker(_resolve_ticker(ticker)))


@app.get("/api/tax")
def tax_overview(_user: dict | None = Depends(_require_user)):
    """Box 3 rules per year and your Trading 212 numbers per year (see stockterminal/tax.py)."""
    return tax.build()


@app.get("/api/portfolio/history")
def portfolio_history(refresh: int = 1, _user: dict | None = Depends(_require_user)):
    """Value and time-weighted return over time plus benchmarks; refresh=1 updates Yahoo history first."""
    return pf_history.build(refresh=bool(refresh))


# ---------------------------------------------------------------- your own trades, without Trading 212 (stockterminal/own.py)
# Every change rebuilds the portfolio tables from your trades, so the Portfolio page (and its chart) shows it at once.
def _own(fn):
    conn = db.personal_conn()
    try:
        return fn(conn)
    except own.OwnError as e:
        raise HTTPException(400, str(e))
    finally:
        conn.close()


def _own_done(conn, extra=None):
    rebuilt = own.rebuild(conn)          # first: the state (warnings, positions) is what the rebuild left
    out = own.state(conn)
    out["rebuild"] = rebuilt
    out.update(extra or {})
    return out


@app.get("/api/portfolio/own")
def own_trades(_user: dict | None = Depends(_require_user)):
    return _own(own.state)


@app.post("/api/portfolio/own/trades")
def own_add(body: dict, _user: dict | None = Depends(_require_user)):
    return _own(lambda c: _own_done(c, dict(added=own.add(c, body.get("date"), body.get("symbol"), body.get("side"),
                                                          body.get("quantity"), body.get("price"), body.get("fees"),
                                                          body.get("note")))))


@app.put("/api/portfolio/own/trades/{trade_id}")
def own_update(trade_id: int, body: dict, _user: dict | None = Depends(_require_user)):
    return _own(lambda c: _own_done(c, dict(updated=own.update(c, trade_id, body.get("date"), body.get("symbol"),
                                                               body.get("side"), body.get("quantity"), body.get("price"),
                                                               body.get("fees"), body.get("note")))))


@app.delete("/api/portfolio/own/trades/{trade_id}")
def own_delete(trade_id: int, _user: dict | None = Depends(_require_user)):
    return _own(lambda c: (own.delete(c, trade_id), _own_done(c))[1])


@app.post("/api/portfolio/own/import")
def own_import(body: dict, _user: dict | None = Depends(_require_user)):
    """body: {"csv": the file's text}. Returns how many trades were added and which lines were skipped and why."""
    return _own(lambda c: (lambda r: _own_done(c, dict(imported=r)))(own.import_csv(c, body.get("csv"))))


@app.put("/api/portfolio/own/currency")
def own_currency(body: dict, _user: dict | None = Depends(_require_user)):
    return _own(lambda c: (own.set_currency(c, body.get("currency")), _own_done(c))[1])


@app.post("/api/portfolio/own/rebuild")
def own_rebuild(_user: dict | None = Depends(_require_user)):
    """Use your own trades again (after Trading 212 was disconnected), with fresh Yahoo prices."""
    return _own(_own_done)


@app.get("/api/portfolio/own/lookup")
def own_lookup(q: str, _user: dict | None = Depends(_require_user)):
    """What a ticker you type is on Yahoo (name, currency, price), for the trade form."""
    try:
        return own.lookup(q)
    except own.OwnError as e:
        raise HTTPException(400, str(e))


@app.get("/api/t212/sync")
def t212_sync_status(_user: dict | None = Depends(_require_user)):
    return trading212.sync_status()


@app.post("/api/t212/sync")
def t212_sync(_user: dict | None = Depends(_require_user)):
    if not trading212.status()["connected"]:
        raise HTTPException(400, "Trading 212 is not connected. Connect it in Settings.")
    return trading212.sync_in_background()


@app.get("/api/t212/summary")
def t212_summary(_user: dict | None = Depends(_require_user)):
    try:
        return trading212.summary()
    except trading212.T212Error as e:
        raise HTTPException(400, str(e))


# ---------------------------------------------------------------- watchlists (see stockterminal/watchlist.py)
def _wl(fn, *args):
    conn = db.personal_conn()
    try:
        return fn(conn, *args)
    except KeyError as e:
        raise HTTPException(404, str(e.args[0] if e.args else e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    finally:
        conn.close()


def _last_price(t):
    """Live regular price, else the last stored close, else None (for 'price when added')."""
    rp = regular_price(quote.get_quote(t))
    if rp:
        return rp[0]
    px = q("SELECT close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 1", (t,))
    return px[0]["close"] if px else None


@app.get("/api/watchlists")
def wl_lists(_user: dict | None = Depends(_require_user)):
    return dict(lists=_wl(watchlist.lists))


@app.post("/api/watchlists")
def wl_create(payload: dict, _user: dict | None = Depends(_require_user)):
    """New list; with `ticker` that ticker goes straight onto it."""
    def go(conn):
        lid = watchlist.create(conn, payload.get("name") or watchlist.DEFAULT_NAME)
        if payload.get("ticker"):
            t = _norm_ticker(watchlist.clean_ticker(payload["ticker"]))
            watchlist.add(conn, lid, t, _last_price(t))
        return dict(id=lid, lists=watchlist.lists(conn))
    return _wl(go)


@app.put("/api/watchlists/order")
def wl_order(payload: dict, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.reorder_lists, [int(i) for i in payload.get("ids") or [] if str(i).isdigit()])
    return dict(lists=_wl(watchlist.lists))


@app.put("/api/watchlists/{list_id}")
def wl_rename(list_id: int, payload: dict, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.rename, list_id, payload.get("name"))
    return dict(lists=_wl(watchlist.lists))


@app.delete("/api/watchlists/{list_id}")
def wl_delete(list_id: int, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.delete, list_id)
    return dict(lists=_wl(watchlist.lists))


@app.post("/api/watchlists/{list_id}/items")
def wl_add(list_id: int, payload: dict, _user: dict | None = Depends(_require_user)):
    def go(conn):
        t = _norm_ticker(watchlist.clean_ticker(payload.get("ticker")))
        watchlist.add(conn, list_id, t, _last_price(t))
        return dict(lists=watchlist.lists(conn))
    return _wl(go)


@app.delete("/api/watchlists/{list_id}/items/{ticker}")
def wl_remove(list_id: int, ticker: str, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.remove, list_id, ticker)
    return dict(lists=_wl(watchlist.lists))


@app.put("/api/watchlists/{list_id}/items/{ticker}")
def wl_update(list_id: int, ticker: str, payload: dict, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.update_item, list_id, ticker, {k: v for k, v in payload.items() if k in ("buy_below", "note")})
    return dict(ok=True)


@app.put("/api/watchlists/{list_id}/order")
def wl_reorder(list_id: int, payload: dict, _user: dict | None = Depends(_require_user)):
    _wl(watchlist.reorder, list_id, payload.get("tickers") or [])
    return dict(ok=True)


WL_RETURNS = (("r_1w", 7), ("r_1m", 30), ("r_3m", 91), ("r_6m", 182), ("r_1y", 365))


def _wl_history(tickers, days=400):
    """{ticker: [(date, close)]} for the last `days` calendar days, one query."""
    if not tickers:
        return {}
    since = (dt.date.today() - dt.timedelta(days=days)).isoformat()
    out = {}
    ph = ",".join("?" * len(tickers))
    for r in q(f"SELECT ticker, date, close FROM prices WHERE ticker IN ({ph}) AND date>=? AND close IS NOT NULL "
               "ORDER BY ticker, date", (*tickers, since)):
        out.setdefault(r["ticker"], []).append((r["date"], r["close"]))
    return out


def _close_on(hist, day):
    """Last close on or before `day` (YYYY-MM-DD), or None when the history does not reach back that far."""
    best = None
    for d, c in hist:
        if d > day:
            break
        best = c
    return best


def _wl_row(t, item, info, hist, etf_row, name_of):
    c = info["company"] if info else {}
    v = (info or {}).get("valuation") or {}
    a = (info or {}).get("analyst") or {}
    qt = quote.cached(t)
    rp = regular_price(qt)
    price, live_now, change = (info or {}).get("price"), bool((info or {}).get("price_live")), (info or {}).get("change")
    if rp and not price:                    # not loaded yet: the live quote is all there is
        price, live_now, change = rp[0], rp[2], qt["regular"].get("change_pct")
    etf = bool(etf_row) or bool((info or {}).get("is_etf"))
    name = (etf_row or {}).get("name") or (c.get("name") if c.get("name") != t else None) or name_of.get(t) or t
    row = dict(ticker=t, name=name, etf=etf, loaded=bool(hist) or bool((info or {}).get("has_financials")),
               price=price, price_live=live_now, change=change, extended=(qt or {}).get("extended"),
               market_state=(qt or {}).get("market_state"),
               market_cap=v.get("market_cap"), pe=v.get("pe_ttm"), ps=v.get("ps_ttm"), pfcf=v.get("pfcf_ttm"),
               pocf=v.get("pocf_ttm"), ev_ebitda=v.get("ev_ebitda_ttm"), fcf_yield=v.get("fcf_yield"),
               div_yield=(etf_row or {}).get("yield_") if etf else v.get("dividend_yield"),
               assets=(etf_row or {}).get("total_assets"), expense_ratio=(etf_row or {}).get("expense_ratio"),
               fwd_pe=a.get("forward_pe"), target_upside=a.get("target_upside"), target=a.get("target_mean"),
               rating=a.get("rating_mean"), earnings_date=a.get("earnings_date") if a.get("earnings_upcoming") else None,
               rev_growth=((info or {}).get("metrics") or {}).get("revenue_yoy"),
               eps_growth=((info or {}).get("metrics") or {}).get("eps_diluted_yoy"),
               net_margin=((info or {}).get("metrics") or {}).get("net_margin"),
               sector=c.get("sector") or (etf_row or {}).get("category"),
               **{k: item[k] for k in ("added", "added_price", "buy_below", "note", "position")})
    if hist and price:
        # returns count back from the day of the price shown (like the price chart): today when live,
        # else the last close, so a weekend doesn't shift the start date
        today = dt.date.today() if live_now else dt.date.fromisoformat(hist[-1][0])
        for k, days in WL_RETURNS:
            base = _close_on(hist, (today - dt.timedelta(days=days)).isoformat())
            row[k] = price / base - 1 if base else None
        base = _close_on(hist, f"{today.year - 1}-12-31")
        row["r_ytd"] = price / base - 1 if base else None
        lo, hi = min(c for _, c in hist[-252:]), max(c for _, c in hist[-252:])
        row["low_52w"], row["high_52w"] = min(lo, price), max(hi, price)
        row["from_high"] = price / row["high_52w"] - 1 if row["high_52w"] else None
        spark = [c for d, c in hist if d >= (today - dt.timedelta(days=91)).isoformat()]
        step = max(1, len(spark) // 60)
        row["spark"] = spark[::step] + ([price] if spark else [])
    if price and item["added_price"]:
        row["since_added"] = price / item["added_price"] - 1
    if price and item["buy_below"]:
        row["to_buy"] = price / item["buy_below"] - 1          # <= 0: at or under your buy-below price
    return row


def _wl_row_from_screener(t, item, sr, hist, name_of, qt):
    r = sr
    rp = regular_price(qt) if qt else None
    if rp:
        r = screener.reprice(sr, rp[0], qt["regular"].get("change_pct"), rp[2], rp[1])
    price = r.get("price")
    live_now = bool(r.get("live"))
    change = r.get("change")
    ed = r.get("earnings_date")
    if ed and ed < dt.date.today().isoformat():
        ed = None
    row = dict(
        ticker=t,
        name=r.get("name") or name_of.get(t) or t,
        etf=False,
        loaded=True,
        price=price,
        price_live=live_now,
        change=change,
        extended=(qt or {}).get("extended"),
        market_state=(qt or {}).get("market_state"),
        market_cap=r.get("market_cap"),
        pe=r.get("pe"),
        ps=r.get("ps"),
        pfcf=r.get("pfcf"),
        pocf=r.get("pocf"),
        ev_ebitda=r.get("ev_ebitda"),
        fcf_yield=r.get("fcf_yield"),
        div_yield=r.get("div_yield"),
        assets=None,
        expense_ratio=None,
        fwd_pe=r.get("fwd_pe"),
        target_upside=r.get("target_upside"),
        target=r.get("target"),
        rating=r.get("rating"),
        earnings_date=ed,
        rev_growth=r.get("revenue_yoy"),
        eps_growth=r.get("eps_diluted_yoy"),
        net_margin=r.get("net_margin"),
        sector=r.get("sector"),
        r_1w=r.get("r_1w"),
        r_1m=r.get("r_1m"),
        r_3m=r.get("r_3m"),
        r_6m=r.get("r_6m"),
        r_ytd=r.get("r_ytd"),
        r_1y=r.get("r_1y"),
        from_high=r.get("from_high"),
        **{k: item[k] for k in ("added", "added_price", "buy_below", "note", "position")},
    )
    b = r.get("_bases") or {}
    if b.get("lo") is not None:
        row["low_52w"] = min(b["lo"], price) if price else b["lo"]
    if b.get("hi") is not None:
        row["high_52w"] = max(b["hi"], price) if price else b["hi"]
    if hist and price:
        today = dt.date.today() if live_now else dt.date.fromisoformat(hist[-1][0])
        spark = [c for d, c in hist if d >= (today - dt.timedelta(days=91)).isoformat()]
        step = max(1, len(spark) // 60)
        row["spark"] = spark[::step] + ([price] if spark else [])
    if price and item["added_price"]:
        row["since_added"] = price / item["added_price"] - 1
    if price and item["buy_below"]:
        row["to_buy"] = price / item["buy_below"] - 1
    return row


def _wl_row_from_etf(t, item, etf_row, hist, name_of, qt):
    rp = regular_price(qt) if qt else None
    price = rp[0] if rp else (hist[-1][1] if hist else None)
    live_now = bool(rp[2]) if rp else False
    change = qt["regular"].get("change_pct") if rp else (
        (hist[-1][1] / hist[-2][1] - 1) if hist and len(hist) > 1 and hist[-2][1] else None
    )
    row = dict(
        ticker=t,
        name=etf_row.get("name") or name_of.get(t) or t,
        etf=True,
        loaded=bool(hist),
        price=price,
        price_live=live_now,
        change=change,
        extended=(qt or {}).get("extended"),
        market_state=(qt or {}).get("market_state"),
        market_cap=None,
        pe=None,
        ps=None,
        pfcf=None,
        pocf=None,
        ev_ebitda=None,
        fcf_yield=None,
        div_yield=etf_row.get("yield_"),
        assets=etf_row.get("total_assets"),
        expense_ratio=etf_row.get("expense_ratio"),
        fwd_pe=None,
        target_upside=None,
        target=None,
        rating=None,
        earnings_date=None,
        rev_growth=None,
        eps_growth=None,
        net_margin=None,
        sector=etf_row.get("category"),
        **{k: item[k] for k in ("added", "added_price", "buy_below", "note", "position")},
    )
    if hist and price:
        today = dt.date.today() if live_now else dt.date.fromisoformat(hist[-1][0])
        for k, days in WL_RETURNS:
            base = _close_on(hist, (today - dt.timedelta(days=days)).isoformat())
            row[k] = price / base - 1 if base else None
        base = _close_on(hist, f"{today.year - 1}-12-31")
        row["r_ytd"] = price / base - 1 if base else None
        lo, hi = min(c for _, c in hist[-252:]), max(c for _, c in hist[-252:])
        row["low_52w"], row["high_52w"] = min(lo, price), max(hi, price)
        row["from_high"] = price / row["high_52w"] - 1 if row["high_52w"] else None
        spark = [c for d, c in hist if d >= (today - dt.timedelta(days=91)).isoformat()]
        step = max(1, len(spark) // 60)
        row["spark"] = spark[::step] + ([price] if spark else [])
    if price and item["added_price"]:
        row["since_added"] = price / item["added_price"] - 1
    if price and item["buy_below"]:
        row["to_buy"] = price / item["buy_below"] - 1
    return row


@app.get("/api/watchlists/{list_id}/rows")
def wl_rows(list_id: int, live: int = 0, _user: dict | None = Depends(_require_user)):
    """Every ticker on a list with price, returns, valuation and analyst numbers. live=1: live prices (one batched
    quote request) and the price-based numbers recalculated with them. Uses `screener.rows()` directly for loaded
    stocks so opening Home or Watchlist never rebuilds `company_snapshot` per ticker."""
    its = _wl(watchlist.items, list_id)
    ts = [i["ticker"] for i in its]
    if live and ts:
        quote.get_quotes(ts)
    etfs = {r["ticker"]: r for r in q(f"SELECT ticker, name, category, total_assets, expense_ratio, yield_ FROM etfs "
                                      f"WHERE ticker IN ({','.join('?' * len(ts))})", ts)} if ts else {}
    smap = {r["ticker"]: r for r in (screener.rows() or []) if r.get("ticker")} if ts else {}
    screener_ts = [t for t in ts if t in smap and t not in etfs]
    other_ts = [t for t in ts if t not in screener_ts]
    hist = {}
    if screener_ts:
        hist.update(_wl_history(screener_ts, days=95))
    if other_ts:
        hist.update(_wl_history(other_ts, days=400))
    need_names = any(t not in smap and t not in etfs for t in ts)
    name_of = {r["ticker"]: r["name"] for r in _ticker_rows()} if need_names else {}
    stored_ev = {}                          # earnings dates from the "Coming up" strip, when analysts have none
    if ts:
        today = dt.date.today().isoformat()
        for e in q(f"SELECT symbol, data FROM pf_events WHERE symbol IN ({','.join('?' * len(ts))})",
                   [quote.yahoo_symbol(t) for t in ts]):
            nxt = [d for d in (json.loads(e["data"] or "{}").get("earnings") or []) if d >= today]
            if nxt:
                stored_ev[e["symbol"]] = nxt[0]
    fallback_ts = [t for t in other_ts if t not in etfs and (t in hist or company(t))]
    fallback_snaps = _get_company_snapshots(fallback_ts) if fallback_ts else {}
    rows, fill = [], []
    for it in its:
        t = it["ticker"]
        qt = quote.cached(t)
        if t in smap and t not in etfs:
            r = _wl_row_from_screener(t, it, smap[t], hist.get(t), name_of, qt)
        elif t in etfs:
            r = _wl_row_from_etf(t, it, etfs[t], hist.get(t), name_of, qt)
        else:
            info = None
            snap = fallback_snaps.get(t)
            if snap:
                try:
                    info = _apply_live_company_info(snap["info"], qt if live else None)
                except Exception:  # noqa: BLE001  one broken company never breaks the list
                    info = None
            r = _wl_row(t, it, info, hist.get(t), None, name_of)
        if not r["earnings_date"] and not r["etf"]:
            r["earnings_date"] = stored_ev.get(quote.yahoo_symbol(t))
        if it["added_price"] is None and r["price"]:      # added while the price was unknown: start from now
            fill.append((r["price"], list_id, t))
        r["job"] = _jobs.get(t, {}).get("state")
        rows.append(r)
    if fill:
        def go(conn):
            conn.executemany("UPDATE pf_watch SET added_price=? WHERE list_id=? AND ticker=?", fill)
            conn.commit()
        _wl(go)
    return dict(rows=rows, as_of=dt.datetime.now().isoformat(timespec="seconds"))


WL_EVENT_DAYS = 90


@app.get("/api/watchlists/{list_id}/events")
def wl_events(list_id: int, refresh: int = 0, _user: dict | None = Depends(_require_user)):
    """Coming earnings, ex-dividend and dividend payment dates of a list (Yahoo, kept 20 h like the Portfolio
    calendar; refresh=0 answers from what is stored)."""
    ts = [i["ticker"] for i in _wl(watchlist.items, list_id)]
    return _ticker_events(ts, refresh, WL_EVENT_DAYS)


def _ticker_events(ts, refresh, days):
    from concurrent.futures import ThreadPoolExecutor
    syms = {t: quote.yahoo_symbol(t) for t in ts}

    with db.read_conn(DB_PATH) as conn:
        have = {}
        for t, s in syms.items():
            row = conn.execute("SELECT data, fetched FROM pf_events WHERE symbol=?", (s,)).fetchone()
            if row:
                d = json.loads(row[0])
                have[t] = (d, events.is_fresh(d, row[1]))
    if refresh:
        need = [t for t in ts if t not in have or not have[t][1]]

        def get(t):
            try:
                return t, events.fetch(syms[t])
            except Exception:  # noqa: BLE001  offline / unknown symbol: keep what is stored
                return t, None
        with ThreadPoolExecutor(6) as ex:
            got = [x for x in ex.map(get, need) if x[1]]

        if got:
            conn = db.connect(with_raw=False)
            try:
                conn.executemany("INSERT OR REPLACE INTO pf_events VALUES (?,?,?)",
                                 [(syms[t], json.dumps(d), time.time()) for t, d in got])
                conn.commit()
            finally:
                conn.close()
            have.update({t: (d, True) for t, d in got})
    today = dt.date.today().isoformat()
    hi = (dt.date.today() + dt.timedelta(days=days)).isoformat()
    out = []
    for t in ts:
        d = (have.get(t) or (None,))[0]
        if not d:
            continue
        dates = [x for x in d.get("earnings") or [] if today <= x <= hi]
        if dates:
            out.append(dict(ticker=t, type="earnings", date=dates[0], confirmed=len(dates) == 1,
                            eps_avg=d.get("eps_avg"), revenue_avg=d.get("revenue_avg")))
        if d.get("ex_dividend") and today <= d["ex_dividend"] <= hi:
            out.append(dict(ticker=t, type="ex_dividend", date=d["ex_dividend"], amount=d.get("last_dividend")))
        if d.get("dividend_date") and today <= d["dividend_date"] <= hi:
            out.append(dict(ticker=t, type="dividend", date=d["dividend_date"], amount=d.get("last_dividend")))
    out.sort(key=lambda e: (e["date"], e["ticker"]))
    return dict(events=out, missing=[t for t in ts if t not in have])


def _held_tickers():
    """Tickers of your holdings (Trading 212 or your own trades; US listings only), for the Home calendar and
    the Earnings page. US shares have no pf_symbols row (AAPL_US_EQ is AAPL without a lookup)."""
    if config.is_cloud() and not auth.current_user_id():
        return []
    try:
        conn = db.personal_conn()
        try:
            rows = [dict(t212_ticker=r[0], yahoo=r[1]) for r in conn.execute(
                "SELECT DISTINCT p.t212_ticker, s.yahoo FROM pf_positions p LEFT JOIN pf_symbols s ON s.t212_ticker=p.t212_ticker"
            )]
        finally:
            conn.close()
    except Exception:  # noqa: BLE001  no portfolio tables yet
        return []
    out = []
    for r in rows:
        us = portfolio.app_ticker(r["t212_ticker"], None)
        t = _norm_ticker(us) if us else r.get("yahoo")
        if t and re.fullmatch(r"[A-Z][A-Z0-9\-]{0,6}", t):
            out.append(t)
    return list(dict.fromkeys(out))


@app.get("/api/coming-up")
def coming_up(refresh: int = 0, days: int = 30, _user: dict | None = Depends(_require_user)):
    """Home: earnings and dividend dates of everything you watch or hold, the next `days` days."""
    watched = [w["ticker"] for w in _wl(watchlist.tickers)]
    held = _held_tickers()
    ts = list(dict.fromkeys(held + watched))
    out = _ticker_events(ts, refresh, max(1, min(days, 90)))
    names = {r["ticker"]: r["name"] for r in _ticker_rows()}
    for e in out["events"]:
        e["name"] = names.get(e["ticker"], e["ticker"])
        e["held"] = e["ticker"] in held
    return out


_ecal_lock = threading.Lock()
_ecal_inflight: dict[tuple, threading.Event] = {}
_ecal_cache: dict[tuple, dict] = {}


@app.get("/api/earnings-calendar")
def earnings_calendar(request: Request, scope: str = "all", refresh: int = 0, lite: int = 0):
    """The Earnings page (stockterminal/earnings_cal.py): always covers all companies in the database by default,
    with a subtle watchlist/held badge when signed in (or in local mode). Optional scope filters:
    all (every company in DB) | watch (every watchlist) | held (portfolio) | <list_id>.
    Pass lite=1 for Home's Earnings this week block (skips 2-year price reaction reads and omits past results)."""
    from .. import earnings_cal
    include_results = not bool(lite)
    has_personal = (not config.is_cloud()) or bool(_current_user(request))
    lists = _wl(watchlist.lists) if has_personal else []
    held = set(_held_tickers()) if has_personal else set()
    watched_set = {t for x in lists for t in x["tickers"]}

    etf_all = {r["ticker"] for r in q("SELECT ticker FROM etfs")}
    db_stocks = [r["ticker"] for r in q("SELECT ticker FROM companies WHERE ticker IS NOT NULL ORDER BY ticker")
                 if r["ticker"] not in etf_all]

    if scope == "held":
        ts = sorted(held)
    elif scope == "watch":
        ts = [t for x in lists for t in x["tickers"]]
    elif scope.isdigit():
        ts = next((x["tickers"] for x in lists if x["id"] == int(scope)), None)
        if ts is None:
            if not has_personal:
                scope = "all"
                ts = db_stocks
            else:
                raise HTTPException(404, "That watchlist no longer exists")
    else:
        scope = "all"
        ts = db_stocks + [t for x in lists for t in x["tickers"]] + sorted(held)

    ts = list(dict.fromkeys(ts))
    etfs = {t for t in ts if t in etf_all}
    stocks = [t for t in ts if t not in etfs]
    # In the all-database view, only live-refresh Yahoo for watched/held tickers so 500+ companies load instantly.
    refresh_targets = sorted((watched_set | held) & set(stocks)) if scope == "all" else None
    if refresh:
        conn = db.connect(with_raw=False)
        try:
            built = earnings_cal.build(conn, stocks, refresh=True, refresh_tickers=refresh_targets,
                                       include_results=include_results)
        finally:
            conn.close()
        with _ecal_lock:
            _ecal_cache.clear()
    else:
        with db.read_conn(DB_PATH) as conn:
            dv = db.data_version(conn=conn)
            ev_row = conn.execute("SELECT COUNT(*), COALESCE(MAX(fetched), 0) FROM pf_events").fetchone()
            ev_stamp = (ev_row[0], ev_row[1]) if ev_row else (0, 0)
            today_str = dt.date.today().isoformat()
            cache_key = (str(DB_PATH), dv, today_str, ev_stamp, tuple(stocks), tuple(refresh_targets or ()), include_results)
        with _ecal_lock:
            built = _ecal_cache.get(cache_key)
            ev = None if built is not None else _ecal_inflight.get(cache_key)
            if built is None and ev is None:
                ev = threading.Event()
                _ecal_inflight[cache_key] = ev
                owner = True
            else:
                owner = False
        if built is None and not owner:
            ev.wait(timeout=30.0)
            with _ecal_lock:
                built = _ecal_cache.get(cache_key)
        if built is None:
            try:
                with db.read_conn(DB_PATH) as conn:
                    built = earnings_cal.build(conn, stocks, refresh=False, refresh_tickers=refresh_targets,
                                               include_results=include_results)
                with _ecal_lock:
                    if len(_ecal_cache) >= 8:
                        _ecal_cache.clear()
                    _ecal_cache[cache_key] = built
            finally:
                if owner:
                    with _ecal_lock:
                        if _ecal_inflight.get(cache_key) is ev:
                            _ecal_inflight.pop(cache_key, None)
                    ev.set()
    out = dict(built)
    if lite:
        names = {r["ticker"]: r["name"] for r in _companies_base() if r.get("ticker")}
        if any(t not in names for t in built["companies"]):
            names.update({r["ticker"]: r["name"] for r in _ticker_rows()})
    else:
        names = {r["ticker"]: r["name"] for r in _ticker_rows()}
    on = {}
    for x in lists:
        for t in x["tickers"]:
            on.setdefault(t, []).append(x["name"])
    out["companies"] = [
        dict(c, ticker=t, name=names.get(t) or t, held=t in held, watched=t in watched_set, lists=on.get(t, []))
        for t, c in built["companies"].items()
        if (not lite or c.get("next"))
    ]
    out.update(
        scope=scope,
        etfs=sorted(etfs),
        held_count=len(held),
        watched_count=len(watched_set),
        total_companies=len(db_stocks),
        lists=[dict(id=x["id"], name=x["name"], count=len(x["tickers"])) for x in lists],
    )
    return out


_dcal_lock = threading.Lock()
_dcal_cache: dict[tuple, dict] = {}


@app.get("/api/dividend-calendar")
def dividend_calendar(request: Request, scope: str = "all"):
    """Market-wide Dividend Calendar (stockterminal/div_cal.py): upcoming and recent ex-dividend and pay dates
    across all loaded stocks and ETFs, filterable to all | watch | held | <list_id>."""
    from .. import div_cal
    user = _current_user(request)
    has_personal = (not config.is_cloud()) or bool(user)
    lists = _wl(watchlist.lists) if has_personal else []
    held = set(_held_tickers()) if has_personal else set()

    etf_all = {r["ticker"] for r in q("SELECT ticker FROM etfs")}
    db_stocks = [r["ticker"] for r in q("SELECT ticker FROM companies WHERE ticker IS NOT NULL ORDER BY ticker")
                 if r["ticker"] not in etf_all]

    if scope == "held":
        ts = sorted(held)
    elif scope == "watch":
        ts = [t for x in lists for t in x["tickers"]]
    elif scope.isdigit():
        ts = next((x["tickers"] for x in lists if x["id"] == int(scope)), None)
        if ts is None:
            if not has_personal:
                scope = "all"
                ts = db_stocks + sorted(etf_all)
            else:
                raise HTTPException(404, "That watchlist no longer exists")
    else:
        scope = "all"
        ts = db_stocks + sorted(etf_all) + [t for x in lists for t in x["tickers"]] + sorted(held)

    ts = list(dict.fromkeys(ts))
    ver = db.data_version(path=DB_PATH)
    today_s = time.strftime("%Y-%m-%d")
    cache_key = (str(DB_PATH), ver, today_s, scope, (user or {}).get("id") if config.is_cloud() else "local")
    with _dcal_lock:
        hit = _dcal_cache.get(cache_key)
    if hit is not None:
        return hit
    with db.read_conn(DB_PATH) as conn:
        out = div_cal.build(conn, ts, etfs=etf_all, held=held, lists=lists, scope=scope)
    with _dcal_lock:
        if len(_dcal_cache) >= 8:
            _dcal_cache.clear()
        _dcal_cache[cache_key] = out
    return out


@app.post("/api/watchlists/{list_id}/export")
def wl_export(list_id: int, _user: dict | None = Depends(_require_user)):
    """The list as a CSV file (Excel) in the Downloads folder."""
    name_of = {r["ticker"]: niceish(r["name"]) for r in _ticker_rows()}
    lists = {x["id"]: x["name"] for x in _wl(watchlist.lists)}
    text = _wl(watchlist.to_csv, list_id, name_of)
    name = re.sub(r"[^\w\-. ,()+&]+", "_", f"Watchlist - {lists.get(list_id, list_id)}").strip(" ._")[:80]
    raw = ("\ufeff" + text).encode("utf-8")
    if config.is_cloud():
        return _download_response(f"{name}.csv", raw, "text/csv; charset=utf-8")
    d = export_dir()
    path = d / f"{name}.csv"
    n = 2
    while path.exists():
        path = d / f"{name} ({n}).csv"
        n += 1
    path.write_bytes(raw)
    return dict(path=str(path))


def niceish(n):
    """SEC names are upper case ('APPLE INC.'): 'Apple Inc.' reads better in a file."""
    return n.title() if n and n == n.upper() else (n or "")


@app.post("/api/watchlists/{list_id}/import")
def wl_import(list_id: int, payload: dict, _user: dict | None = Depends(_require_user)):
    """Tickers from a CSV file or pasted text onto a list. Returns how many were new and which were skipped."""
    rows = watchlist.parse_import(str(payload.get("text") or "")[:500_000])
    if not rows:
        raise HTTPException(400, "No tickers found. Use a CSV file with a 'Ticker' or 'Symbol' column, "
                                 "or tickers separated by commas or new lines.")
    known = {r["ticker"] for r in _ticker_rows()}
    added = _wl(watchlist.import_rows, list_id, rows,
                lambda t: (q("SELECT close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 1", (t,)) or [{}])[0].get("close"))
    return dict(added=added, found=len(rows), unknown=[r["ticker"] for r in rows if r["ticker"] not in known],
                lists=_wl(watchlist.lists))


NEW_UI = STATIC / "new" / "index.html"     # the new design: built from ui/ (npm run build), the files are in git

_PAGE_META = {
    "": (
        "Tenkra — SEC Financials, Valuation & Research",
        "Explore SEC-backed financial statements, valuation, segments, earnings, and AI overviews across US stocks and ETFs.",
    ),
    "screener": (
        "Stock Screener — Filter US Stocks | Tenkra",
        "Filter and rank US companies by valuation, growth, margins, ROIC, dividends, and balance-sheet strength.",
    ),
    "compare": (
        "Compare Stocks & ETFs Side by Side | Tenkra",
        "Chart revenue, margins, valuation multiples, and price performance side by side.",
    ),
    "earnings": (
        "Earnings Calendar — Upcoming & Recent Results | Tenkra",
        "Track upcoming earnings dates, analyst estimates, EPS and revenue surprises, and post-earnings moves.",
    ),
    "heatmap": (
        "Stock Market Heatmap — S&P 500, Nasdaq 100 | Tenkra",
        "US stocks sized by market cap and coloured by price change over a day, a week, a month or a year, by sector.",
    ),
    "sectors": (
        "Sectors & Industries | Tenkra",
        "Sector and industry performance over 1 day to 5 years, plus medians for valuation, growth, profitability, and returns.",
    ),
    "etfs": (
        "ETFs — Fees, Returns & Holdings | Tenkra",
        "Compare index and sector ETFs by expense ratio, total return, assets, yield, and holdings.",
    ),
    "watchlist": (
        "Watchlists | Tenkra",
        "Track live prices, valuation, earnings dates, and notes across your stock watchlists.",
    ),
    "portfolio": (
        "Portfolio | Tenkra",
        "Track holdings, allocation, performance, dividends, and sector exposure.",
    ),
    "alerts": (
        "Alerts | Tenkra",
        "Price targets, big daily moves, earnings releases, and dividend notifications.",
    ),
    "tax": (
        "Tax Overview | Tenkra",
        "Annual portfolio valuation and dividend summaries.",
    ),
    "settings": (
        "Settings | Tenkra",
        "Display preferences, account settings, and notifications.",
    ),
    "data-health": (
        "Data Health | Tenkra",
        "Companies whose filed numbers look impossible or are missing, so you know which figures to treat with care.",
    ),
}

_STOCK_TAB_LABELS = {
    "financials": "Financials",
    "segments": "Segments",
    "ratios": "Ratios",
    "valuation": "Valuation",
    "estimates": "Analyst Estimates",
    "earnings": "Earnings",
    "dividends": "Dividends",
    "ownership": "Ownership",
}


def _short_mcap(v) -> str:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return ""
    if x >= 1e12:
        return f"${x / 1e12:.2f}T"
    if x >= 1e9:
        return f"${x / 1e9:.1f}B"
    if x >= 1e6:
        return f"${x / 1e6:.0f}M"
    return ""


def _page_meta(path: str, request: Request | None = None) -> tuple[str, str, str]:
    """Compute (title, description, canonical_url) for an SPA route from read-only market data (zero network calls)."""
    clean = "/" + path.strip("/") if path.strip("/") else "/"
    if auth.require_login() and not auth.current_user_id():
        canonical = clean
        if request is not None:
            trusted = _is_trusted_proxy(request)
            origin = auth.public_origin(
                request.url.scheme,
                request.headers.get("host", "127.0.0.1"),
                request.headers.get("x-forwarded-proto", "") if trusted else "",
                request.headers.get("cf-visitor", "") if trusted else "",
            )
            canonical = f"{origin}{clean}"
        return (
            "Tenkra — Private Preview",
            "Private preview workspace. Sign in with an authorized Google account to continue.",
            canonical,
        )
    parts = [p for p in clean.strip("/").split("/") if p]
    head = parts[0].lower() if parts else ""

    title, desc = _PAGE_META.get(
        "" if head == "new" else head,
        ("Tenkra", "SEC-backed financials, valuation, segments, earnings, and AI overviews for US stocks and ETFs."),
    )

    if head == "stock" and len(parts) >= 2:
        raw_ticker = re.sub(r"[^A-Za-z0-9.\-]", "", parts[1]).upper()[:12]
        ticker = _resolve_ticker(raw_ticker)
        tab = parts[2].lower() if len(parts) >= 3 else ""
        if ticker and ticker != raw_ticker:
            clean = f"/stock/{ticker}" + (f"/{'/'.join(parts[2:])}" if len(parts) > 2 else "")
        if ticker:
            try:
                row = q("SELECT ticker, name, sector FROM companies WHERE ticker=? LIMIT 1", (ticker,))
            except sqlite3.Error:
                row = []
            if row:
                name = niceish(row[0].get("name")) or ticker
                sector = row[0].get("sector") or ""
                try:
                    vrow = q("SELECT close, market_cap FROM valuation_daily WHERE ticker=? ORDER BY date DESC LIMIT 1", (ticker,))
                except sqlite3.Error:
                    vrow = []
                close = vrow[0].get("close") if vrow else None
                mcap = vrow[0].get("market_cap") if vrow else None
                if close is None:
                    try:
                        prow = q("SELECT close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 1", (ticker,))
                        close = prow[0].get("close") if prow else None
                    except sqlite3.Error:
                        close = None
                tab_label = _STOCK_TAB_LABELS.get(tab)
                if tab_label:
                    title = f"{name} ({ticker}) {tab_label} — Tenkra"
                else:
                    title = f"{name} ({ticker}) — Financials, Valuation & AI Overview | Tenkra"
                bits = []
                if close is not None:
                    bits.append(f"${float(close):,.2f}")
                mc = _short_mcap(mcap)
                if mc:
                    bits.append(f"{mc} market cap")
                if sector:
                    bits.append(sector)
                lead = f"{name} ({ticker}" + (f", {', '.join(bits)}" if bits else "") + ")"
                desc = f"{lead} — SEC financial statements, ratios, valuation, segments, earnings, and AI overview on Tenkra."
            else:
                title = f"{ticker} — Tenkra"
                desc = f"Research {ticker} financial statements, valuation, earnings, and metrics on Tenkra."
    elif head == "compare" and len(parts) >= 2:
        # /compare/nvda,amd,avgo: the readable Compare link (blueprint §6.4); titles name the companies
        ticks = [re.sub(r"[^A-Za-z0-9.\-]", "", x).upper()[:12] for x in parts[1].split(",")]
        ticks = [t.replace(".", "-") for t in ticks if t][:10]
        if ticks:
            names = ", ".join(ticks[:6]) + (f" +{len(ticks) - 6}" if len(ticks) > 6 else "")
            title = f"Compare {names} — Tenkra"
            desc = f"{names} side by side: financials, margins, valuation, growth, dividends and price returns on Tenkra."
            clean = "/compare/" + ",".join(t.lower() for t in ticks)
    elif head == "etf" and len(parts) >= 2:
        raw_ticker = re.sub(r"[^A-Za-z0-9.\-]", "", parts[1]).upper()[:12]
        ticker = _resolve_ticker(raw_ticker)
        if ticker and ticker != raw_ticker:
            clean = f"/etf/{ticker}" + (f"/{'/'.join(parts[2:])}" if len(parts) > 2 else "")
        if ticker:
            try:
                row = q("SELECT ticker, name, category, expense_ratio FROM etfs WHERE ticker=? LIMIT 1", (ticker,))
            except sqlite3.Error:
                row = []
            if row:
                name = row[0].get("name") or ticker
                cat = row[0].get("category") or ""
                er = row[0].get("expense_ratio")
                title = f"{name} ({ticker}) — ETF Holdings, Fees & Performance | Tenkra"
                bits = [b for b in (cat, f"{float(er) * 100:.2f}% expense ratio" if er is not None else "") if b]
                lead = f"{name} ({ticker}" + (f", {', '.join(bits)}" if bits else "") + ")"
                desc = f"{lead} — ETF holdings, sector weights, fees, dividends, and total returns on Tenkra."
            else:
                title = f"{ticker} ETF — Tenkra"
                desc = f"Research {ticker} ETF holdings, fees, dividends, and performance on Tenkra."

    canonical = clean
    if request is not None:
        trusted = _is_trusted_proxy(request)
        origin = auth.public_origin(
            request.url.scheme,
            request.headers.get("host", "127.0.0.1"),
            request.headers.get("x-forwarded-proto", "") if trusted else "",
            request.headers.get("cf-visitor", "") if trusted else "",
        )
        canonical = f"{origin}{clean}"
    return title, desc, canonical


def _page(html, request: Request | None = None, path: str = "/"):
    from fastapi.responses import HTMLResponse
    if not config.is_cloud() or auth.current_user_id():
        saved = settings.read()
        theme = saved["theme"]
        if theme in ("light", "dark"):           # set the saved theme before the page draws, so it never flashes
            html = html.replace('data-theme="light"', f'data-theme="{theme}"', 1)
        # same for the table density and the up/down colours (guests get theirs from the pre-paint script)
        if saved.get("density") in settings.CHOICES["density"]:
            html = html.replace('data-density="comfortable"', f'data-density="{saved["density"]}"', 1)
        if saved.get("palette") in settings.CHOICES["palette"]:
            html = html.replace('data-palette="standard"', f'data-palette="{saved["palette"]}"', 1)
    title, desc, canonical = _page_meta(path, request)
    t_esc = html_mod.escape(title, quote=True)
    d_esc = html_mod.escape(desc, quote=True)
    u_esc = html_mod.escape(canonical, quote=True)
    meta_block = (
        f"<title>{t_esc}</title>\n"
        f'    <meta name="description" content="{d_esc}" />\n'
        f'    <meta property="og:site_name" content="Tenkra" />\n'
        f'    <meta property="og:type" content="website" />\n'
        f'    <meta property="og:title" content="{t_esc}" />\n'
        f'    <meta property="og:description" content="{d_esc}" />\n'
        f'    <meta property="og:url" content="{u_esc}" />\n'
        f'    <meta name="twitter:card" content="summary" />\n'
        f'    <meta name="twitter:title" content="{t_esc}" />\n'
        f'    <meta name="twitter:description" content="{d_esc}" />'
    )
    # the built index.html has one <title>; replace whatever it says (not an exact string), so renaming the app
    # in ui/index.html can never silently stop the per-page titles and link previews
    html = re.sub(r"<title>[^<]*</title>", lambda _m: meta_block, html, count=1)
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


def _serve_spa(request: Request, path: str):
    if not NEW_UI.exists():
        from fastapi.responses import HTMLResponse
        return HTMLResponse("<p>The screen is missing (stockterminal/app/static/new). Run <code>git pull</code> or "
                            "<code>cd ui &amp;&amp; npm run build</code>.</p>", status_code=500)
    return _page(NEW_UI.read_text(encoding="utf-8"), request, path)


@app.get("/old")
def old_index():
    # the old screen was removed on 2026-11-17; an old bookmark lands on the app
    return RedirectResponse("/")


@app.get("/favicon.ico")
def favicon():
    return RedirectResponse("/static/logo.svg")


@app.get("/robots.txt")
def robots_txt():
    private = config.is_cloud() and (auth.invite_only() or auth.require_login())
    body = "User-agent: *\nDisallow: /\n" if private else "User-agent: *\nAllow: /\n"
    return Response(content=body, media_type="text/plain; charset=utf-8", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/new")
@app.get("/")
def index(request: Request):
    return _serve_spa(request, "/")


@app.get("/{full_path:path}")
def spa_fallback(full_path: str, request: Request):
    if full_path == "api" or full_path.startswith("api/") or full_path == "static" or full_path.startswith("static/"):
        raise HTTPException(404, "Not found")
    return _serve_spa(request, "/" + full_path)
