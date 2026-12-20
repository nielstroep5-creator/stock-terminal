"""Market overview for the home screen: the main US indexes, live quote plus a small chart.

Display only, nothing is stored. Charts are cached in memory (short for intraday, longer for history).
"""
import threading
import time

from . import quote

INDEXES = [("SPY", "S&P 500"), ("QQQ", "Nasdaq 100"), ("DIA", "Dow Jones"), ("IWM", "Russell 2000")]   # ETFs: they also trade pre-market, after hours and overnight
# range -> (yfinance period, interval, cache seconds)
RANGES = {"1D": ("1d", "5m", 120), "5D": ("5d", "30m", 300), "1M": ("1mo", "1d", 3600),
          "1Y": ("1y", "1d", 3600), "5Y": ("5y", "1wk", 3600)}

_cache = {}
_inflight: dict[tuple[str, str], threading.Event] = {}
_lock = threading.Lock()
_stored_lock = threading.Lock()
_stored_cache: dict = {"stamp": None, "data": {}}
_down = {"until": 0.0}   # after a failed download the other indexes don't try either for a minute (offline: no 3 s wait)
CLOSED_TTL = 900         # 15 minutes while US markets are closed for the weekend


def _range_ttl(rng):
    base = RANGES[rng][2]
    return max(base, CLOSED_TTL) if quote.ny_session() == "closed" else base


def _cached_history(symbol, rng):
    """Return a cached chart from RAM without hitting Yahoo (even if slightly stale, up to 24 h), or None."""
    with _lock:
        hit = _cache.get((symbol, rng))
    if hit and hit[1] is not None and time.time() - hit[0] < 86400:
        return hit[1]
    return None


def _history(symbol, rng):
    period, interval, _ = RANGES[rng]
    ttl = _range_ttl(rng)
    key = (symbol, rng)
    wait_ev = None
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        if time.time() < _down["until"]:
            return hit[1] if (hit and hit[1] is not None) else None
        if key in _inflight:
            wait_ev = _inflight[key]
        else:
            my_ev = threading.Event()
            _inflight[key] = my_ev
    if wait_ev is not None:
        wait_ev.wait(timeout=15)
        with _lock:
            hit = _cache.get(key)
        return hit[1] if hit else None
    try:
        try:
            import yfinance as yf
            h = yf.Ticker(symbol).history(period=period, interval=interval, auto_adjust=False, timeout=8)
            h = h.dropna(subset=["Close"])
            intraday = interval.endswith("m")
            pts = dict(t=[int(ts.timestamp()) for ts in h.index] if intraday else [ts.strftime("%Y-%m-%d") for ts in h.index],
                       close=[round(float(v), 2) for v in h["Close"]])
            if len(pts["close"]) < 2:              # Yahoo answered with nothing: same as no answer
                pts = None
        except Exception:
            pts = None
        if pts is None:
            _down["until"] = time.time() + 60
        with _lock:
            # a failed download is retried after 20 seconds instead of the full cache time
            prev = _cache.get(key)
            keep = pts if pts is not None else (prev[1] if prev else None)
            _cache[key] = (time.time() if pts else time.time() - ttl + 20, keep)
        return keep
    finally:
        with _lock:
            if _inflight.get(key) is my_ev:
                _inflight.pop(key, None)
        my_ev.set()


def overview(rng="1D", live=True):
    rng = rng if rng in RANGES else "1D"
    syms = [s for s, _ in INDEXES]
    stored = _stored_all()
    if not live:
        out = []
        for sym, name in INDEXES:
            sq, sc = stored.get(sym, (None, None))
            out.append(dict(symbol=sym, name=name, quote=quote.cached(sym) or sq,
                            chart=_cached_history(sym, rng) or sc))
        return dict(range=rng, indexes=out)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=len(INDEXES) + 1) as ex:
        q_fut = ex.submit(quote.get_quotes, syms)
        c_futs = {sym: ex.submit(_history, sym, rng) for sym in syms}
        qs = q_fut.result()
        charts = {sym: fut.result() for sym, fut in c_futs.items()}
    out = []
    for sym, name in INDEXES:
        sq, sc = stored.get(sym, (None, None))
        out.append(dict(symbol=sym, name=name, quote=qs.get(sym) or sq,
                        chart=charts.get(sym) or sc))
    return dict(range=rng, indexes=out)


def _stored_all(days=5):
    """Load stored quote + small daily chart for all INDEXES in one read_conn checkout, cached per data_version."""
    try:
        from . import db
        stamp = (str(db.DB_PATH), db.data_version(path=db.DB_PATH), days)
        with _stored_lock:
            if _stored_cache["stamp"] == stamp:
                return _stored_cache["data"]
        data = {}
        with db.read_conn() as conn:
            for sym, _ in INDEXES:
                rows = conn.execute(
                    "SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL "
                    "ORDER BY date DESC LIMIT ?", (sym, days + 1)
                ).fetchall()
                sq = None
                if len(rows) >= 2:
                    (d, c), (_, prev) = rows[0], rows[1]
                    sq = dict(symbol=sym, market_state=None, extended=None, stored=True,
                              regular=dict(price=c, change=c - prev, change_pct=c / prev - 1, time=None,
                                           previous_close=prev, date=d))
                sc = None
                if len(rows) >= 2:
                    asc = rows[::-1]
                    sc = dict(t=[d for d, _ in asc], close=[round(c, 2) for _, c in asc], daily=True)
                data[sym] = (sq, sc)
        with _stored_lock:
            _stored_cache.update(stamp=stamp, data=data)
        return data
    except Exception:  # noqa: BLE001
        return {}


def _stored_quote(sym):
    """No connection: the last two closes in the database (SPY/QQQ/DIA come with every install), shaped
    like a live quote, so the cards show the last close instead of a dash."""
    try:
        from . import db
        with db.read_conn() as conn:
            rows = conn.execute("SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL "
                                "ORDER BY date DESC LIMIT 2", (sym,)).fetchall()
    except Exception:  # noqa: BLE001
        return None
    if len(rows) < 2:
        return None
    (d, c), (_, prev) = rows
    return dict(symbol=sym, market_state=None, extended=None, stored=True,
                regular=dict(price=c, change=c - prev, change_pct=c / prev - 1, time=None,
                             previous_close=prev, date=d))


def _stored_chart(sym, days=5):
    """No connection: the last few closes in the database, so the card still has a small chart
    (daily points, labelled as such)."""
    try:
        from . import db
        with db.read_conn() as conn:
            rows = conn.execute("SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL "
                                "ORDER BY date DESC LIMIT ?", (sym, days + 1)).fetchall()[::-1]
    except Exception:  # noqa: BLE001
        return None
    if len(rows) < 2:
        return None
    return dict(t=[d for d, _ in rows], close=[round(c, 2) for _, c in rows], daily=True)
