"""Live quotes incl. pre-market, after-hours and overnight (24-hour session) prices from Yahoo.

Display only: valuation statistics (P/E, market cap, ...) stay on the regular-session price.

Yahoo's v7 quote endpoint returns the overnight fields only when `overnightPrice=true` is passed, and
that response then drops the pre/post fields, so two batched calls are made: one plain, one overnight.
"""
import datetime as dt
import threading
import time

TTL = 30            # seconds a quote stays cached in local mode
CLOUD_TTL = 60      # seconds a quote stays cached in cloud mode (shared across all visitors)
CLOSED_TTL = 900    # seconds a quote stays cached while US markets are closed for the weekend
URL = "https://query1.finance.yahoo.com/v7/finance/quote"
SESSIONS = {"PRE": "pre", "PREPRE": "pre", "POST": "post", "POSTPOST": "post", "OVERNIGHT": "overnight"}

_cache = {}         # ticker -> (fetched_at, quote or None, has_ext)
_inflight: dict[tuple[str, bool], threading.Event] = {}   # single-flight coalescing per (ticker, need_ext)
_lock = threading.Lock()
_yf_lock = threading.Lock()
_data = None
_health = {"ok": 0.0, "fail": 0.0}   # when Yahoo last answered / last gave no answer (top bar: live or offline)


def _ttl():
    from . import config
    return CLOUD_TTL if config.is_cloud() else TTL


def _effective_ttl():
    """Active cache TTL: longer when the US market is closed for the weekend so prices don't re-fetch every minute."""
    return CLOSED_TTL if ny_session() == "closed" else _ttl()


def status():
    """'live' when Yahoo answered last time, 'offline' when it gave nothing, 'unknown' before the first try."""
    ok, fail = _health["ok"], _health["fail"]
    return "unknown" if not ok and not fail else ("live" if ok >= fail else "offline")


def _yf():
    global _data
    if _data is None:
        with _yf_lock:
            if _data is None:
                from yfinance.data import YfData   # shares yfinance's cookie + crumb handling
                _data = YfData(session=None)
    return _data


def yahoo_symbol(ticker):
    return ticker.upper().replace(".", "-")     # BRK.B -> BRK-B


def _fetch(symbols, overnight):
    params = {"symbols": ",".join(symbols)}
    if overnight:
        params["overnightPrice"] = "true"
    r = _yf().get(url=URL, params=params, timeout=10)
    body = r.json()
    if "quoteResponse" not in body:                # an error answer (bad crumb, rate limit): not a quote list
        raise RuntimeError(f"Yahoo quote error {getattr(r, 'status_code', '')}: {str(body)[:120]}")
    return {q["symbol"]: q for q in body["quoteResponse"].get("result") or []}


def _fetch_many(symbols, overnight, chunk=100):
    return _fetch_many_ex(symbols, overnight, chunk)[0]


def _fetch_many_ex(symbols, overnight, chunk=100):
    """Many symbols (the Screener asks for 500): parallel requests of 100 instead of one huge one, which
    took about 12 seconds. A failed chunk only loses its own symbols."""
    from concurrent.futures import ThreadPoolExecutor
    parts = [symbols[i:i + chunk] for i in range(0, len(symbols), chunk)]

    def one(part):
        try:
            return _fetch(part, overnight)
        except Exception:  # noqa: BLE001
            return None                             # no answer at all (offline, blocked, Yahoo down)
    if len(parts) == 1:
        got = one(parts[0])
        return got or {}, got is not None
    out, answered = {}, False
    with ThreadPoolExecutor(min(6, len(parts))) as ex:
        for got in ex.map(one, parts):
            answered = answered or got is not None
            out.update(got or {})
    return out, answered


def ny_session(now=None):
    """The US trading session by the clock in New York: pre 4:00-9:30, regular 9:30-16:00, post 16:00-20:00,
    overnight 20:00-4:00 (Sunday night to Friday morning); Friday 20:00 to Sunday 20:00 "closed". No holidays."""
    from zoneinfo import ZoneInfo
    ny = (now or dt.datetime.now(dt.timezone.utc)).astimezone(ZoneInfo("America/New_York"))
    d, m = ny.weekday(), ny.hour * 60 + ny.minute         # Monday = 0 ... Sunday = 6
    if d == 5 or (d == 6 and m < 1200) or (d == 4 and m >= 1200):
        return "closed"
    if m < 240 or m >= 1200:
        return "closed" if d == 6 and m < 240 else "overnight"
    return "pre" if m < 570 else "regular" if m < 960 else "post"


def _build(plain, night):
    p, n = plain or {}, night or {}
    state = n.get("marketState") or p.get("marketState")
    session = SESSIONS.get(state)
    if session and ny_session() == "closed":
        session = None                              # Yahoo can say "post" all weekend: nothing trades then
    ext = None
    if session == "overnight" and n.get("overnightMarketPrice") is not None:
        ext = dict(price=n["overnightMarketPrice"], change=n.get("overnightMarketChange"),
                   change_pct=_pct(n.get("overnightMarketChangePercent")), time=n.get("overnightMarketTime"))
    elif session in ("pre", "post") and p.get(f"{session}MarketPrice") is not None:
        k = f"{session}Market"
        ext = dict(price=p[f"{k}Price"], change=p.get(f"{k}Change"),
                   change_pct=_pct(p.get(f"{k}ChangePercent")), time=p.get(f"{k}Time"))
    if ext:
        ext["session"], ext["live"] = session, True
    src = p or n
    if not ext and state != "REGULAR":
        # no extended session running (e.g. Friday 8 PM to Sunday 8 PM ET): keep showing the latest
        # extended-hours trade made after the last close, so the weekend shows where it ended and it
        # hands over naturally to Monday's pre-market
        reg_time = src.get("regularMarketTime") or 0
        cands = []
        for q, k, sess in ((n, "overnightMarket", "overnight"), (p, "postMarket", "post"), (n, "postMarket", "post"),
                           (p, "preMarket", "pre"), (n, "preMarket", "pre")):
            if q.get(f"{k}Price") is not None and (q.get(f"{k}Time") or 0) > reg_time:
                cands.append((q[f"{k}Time"], dict(price=q[f"{k}Price"], change=q.get(f"{k}Change"),
                                                  change_pct=_pct(q.get(f"{k}ChangePercent")), time=q[f"{k}Time"],
                                                  session=sess, live=False)))
        if cands:
            ext = max(cands, key=lambda c: c[0])[1]
    if src.get("regularMarketPrice") is None:
        return None
    return dict(symbol=src.get("symbol"), market_state=state, extended=ext,
                regular=dict(price=src.get("regularMarketPrice"), change=src.get("regularMarketChange"),
                             change_pct=_pct(src.get("regularMarketChangePercent")),
                             time=src.get("regularMarketTime"), previous_close=src.get("regularMarketPreviousClose")))


def _pct(v):
    return None if v is None else v / 100          # Yahoo gives percent units; the app uses fractions


def get_quotes(tickers, refresh=False, regular_only=False):
    """{ticker: quote or None}. Never raises; cached for _effective_ttl() seconds with in-flight request coalescing
    so concurrent visitors asking for the same symbols share one Yahoo call (refresh=True bypasses cache).
    Pass regular_only=True for bulk screens (Screener, Heatmap, Sectors, Home movers) that only need regular-session
    prices so off-hours calls skip the second overnightPrice=true Yahoo pass."""
    tickers = list(dict.fromkeys(t.upper() for t in tickers if t))
    if not tickers:
        return {}
    ttl = _effective_ttl()
    need_ext = not regular_only
    now = time.time()
    wait_events = []
    mine = []

    with _lock:
        offline_recent = _health["fail"] > _health["ok"] and now - _health["fail"] < 20
        if not offline_recent:
            for t in tickers:
                hit = _cache.get(t)
                has_ext = bool(hit and (len(hit) < 3 or hit[2]))
                stale = refresh or hit is None or now - hit[0] > ttl or (need_ext and not has_ext)
                if not stale:
                    continue
                ev = None if refresh else (_inflight.get((t, True)) or (_inflight.get((t, False)) if regular_only else None))
                if ev is not None:
                    wait_events.append(ev)
                else:
                    mine.append(t)
            my_ev = threading.Event() if mine else None
            if my_ev is not None:
                for t in mine:
                    _inflight[(t, need_ext)] = my_ev

    if mine:
        try:
            syms = {t: yahoo_symbol(t) for t in mine}
            plain, answered = _fetch_many_ex(list(syms.values()), False)
            # an unknown ticker (a typo, a delisted company) gets an empty answer: Yahoo is still there, so the
            # app is not offline (it used to say "Offline" and skip live prices for 20 seconds)
            _health["ok" if plain or answered else "fail"] = time.time()
            # the overnight call is only needed outside the day sessions (Yahoo reports POSTPOST/PREPRE/CLOSED
            # there without the flag) and only when the caller wants extended-hours prices
            night = {}
            if need_ext and (not plain or any(q.get("marketState") not in ("PRE", "REGULAR", "POST") for q in plain.values())):
                night = _fetch_many(list(syms.values()), True)
            done_at = time.time()
            with _lock:
                for t, s in syms.items():
                    p, n = plain.get(s), night.get(s)
                    try:
                        q = _build(p, n) if (s in plain or s in night) else None
                    except Exception:
                        q = None
                    # plain already includes pre/post extended prices during PRE/REGULAR/POST sessions
                    entry_ext = need_ext or (p is not None and p.get("marketState") in ("PRE", "REGULAR", "POST"))
                    # failures are cached briefly too, so a dead connection does not stall every request
                    _cache[t] = (done_at if q else done_at - ttl + 10, q, entry_ext)
        finally:
            with _lock:
                for t in mine:
                    if _inflight.get((t, need_ext)) is my_ev:
                        _inflight.pop((t, need_ext), None)
            my_ev.set()

    if wait_events:
        deadline = time.monotonic() + 15.0
        for ev in dict.fromkeys(wait_events):
            rem = deadline - time.monotonic()
            if rem <= 0:
                break
            ev.wait(timeout=rem)

    with _lock:
        return {t: _cache.get(t, (0, None, False))[1] for t in tickers}


def get_quote(ticker, refresh=False):
    return get_quotes([ticker], refresh).get(ticker.upper())


def cached(ticker):
    """Quote from the cache only (no network), or None."""
    ttl = _effective_ttl()
    with _lock:
        hit = _cache.get(ticker.upper())
    return hit[1] if hit and time.time() - hit[0] <= ttl * 4 else None
