"""Intraday price charts (the 1D and 5D ranges): Yahoo minute prices incl. pre-market, after hours and overnight.

Display only, nothing is stored on disk; kept in memory for under a minute (1D) or a few minutes (5D).
1D = the last trading day in 1-minute steps (the screen asks again every minute), 5D = the last five trading days in
5-minute steps. prev_close = the official close of the trading day before the range (Yahoo's daily bar: the closing
auction, which can differ a few cents from the last regular minute), so the change matches the header and Yahoo.

Sessions of a US listing (exchange time): pre-market 4 to 9:30 AM, regular 9:30 AM to 4 PM, after hours 4 to 8 PM,
overnight 8 PM to 4 AM. The chart shows the overnight session at the end of the day before (Sunday night with Friday),
so at night 1D shows the last session followed by the night so far. Yahoo's minute history has no overnight trades, so while the
overnight session runs the app adds the live overnight price each time a chart asks (once a minute while one is open):
the overnight line starts from when you first looked, and is kept in memory until the app closes.
"""
import datetime as dt
import threading
import time

# range -> (yfinance period, interval, trading days shown, cache seconds)
RANGES = {"1D": ("5d", "1m", 1, 50), "5D": ("1mo", "5m", 5, 240)}
US_TZ = "America/New_York"
PRE, OPEN, CLOSE, POST = 4 * 60, 9 * 60 + 30, 16 * 60, 20 * 60   # minutes after midnight, exchange time
PRE_S, REGULAR, POST_S, NIGHT = 0, 1, 2, 3

_cache = {}        # (symbol, range) -> (fetched_at, rows or None); rows = (unix seconds, close), tz name
_daily = {}        # symbol -> (fetched_at, {date: official close}) for the previous close
DAILY_TTL = 900
_night = {}        # symbol -> [(unix seconds, price)] overnight prices seen live
_lock = threading.Lock()


def _session(ts, us):
    """0 = pre-market, 1 = regular session, 2 = after hours, 3 = overnight (only US listings have the extra sessions)."""
    if not us:
        return REGULAR
    m = ts.hour * 60 + ts.minute
    return NIGHT if m < PRE or m >= POST else PRE_S if m < OPEN else REGULAR if m < CLOSE else POST_S


def _trading_day(ts, us):
    """The trading day a moment is shown with: the overnight session until 4 AM with the day before, and the
    Sunday night session with Friday."""
    d = ts.date()
    if us and ts.hour * 60 + ts.minute < PRE:
        d -= dt.timedelta(days=1)
    while us and d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    return d


def _download(symbol, rng):
    period, interval, _, _ = RANGES[rng]
    import yfinance as yf
    h = yf.Ticker(symbol).history(period=period, interval=interval, prepost=True, auto_adjust=False)
    h = h.dropna(subset=["Close"])
    if h.empty:
        return None
    return dict(tz=str(getattr(h.index, "tz", "") or ""), rows=[(int(ts.timestamp()), float(c)) for ts, c in zip(h.index, h["Close"])])


def _history(symbol, rng):
    key = (symbol, rng)
    ttl = RANGES[rng][3]
    with _lock:
        hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    try:
        out = _download(symbol, rng)
    except Exception:
        out = None
    with _lock:
        # a failed download is tried again after 20 seconds instead of the full cache time
        _cache[key] = (time.time() if out else time.time() - ttl + 20, out)
        if len(_cache) > 400:                  # many stocks opened in one long session: drop the oldest
            for k, _ in sorted(_cache.items(), key=lambda kv: kv[1][0])[:100]:
                _cache.pop(k, None)
    return out


def _official_closes(symbol):
    """{trading day: official close} of the past month (Yahoo daily bars), cached a quarter of an hour; {} offline.
    The last regular minute bar is not the close: the closing auction often trades a few cents away from it."""
    with _lock:
        hit = _daily.get(symbol)
    if hit and time.time() - hit[0] < DAILY_TTL:
        return hit[1]
    out = {}
    try:
        import yfinance as yf
        h = yf.Ticker(symbol).history(period="1mo", interval="1d", auto_adjust=False).dropna(subset=["Close"])
        out = {ts.date(): float(c) for ts, c in zip(h.index, h["Close"])}
    except Exception:
        out = {}
    with _lock:
        _daily[symbol] = (time.time() if out else time.time() - DAILY_TTL + 60, out)
        if len(_daily) > 400:
            for k, _ in sorted(_daily.items(), key=lambda kv: kv[1][0])[:100]:
                _daily.pop(k, None)
    return out


def _record_overnight(symbol, ticker):
    """While the overnight session runs: add the live overnight price of this symbol (Yahoo has no history for it)."""
    from zoneinfo import ZoneInfo
    now = dt.datetime.now(ZoneInfo(US_TZ))
    if _session(now, True) != NIGHT or now.weekday() == 5 or (now.weekday() == 4 and now.hour >= 20) or (now.weekday() == 6 and now.hour < 20):
        return                                  # no overnight trading from Friday 8 PM to Sunday 8 PM
    from . import quote
    q = quote.get_quote(ticker) or {}
    ext = q.get("extended") or {}
    if ext.get("session") != "overnight" or not ext.get("live") or not ext.get("price") or not ext.get("time"):
        return
    with _lock:
        pts = _night.setdefault(symbol, [])
        if not pts or ext["time"] > pts[-1][0]:
            pts.append((int(ext["time"]), float(ext["price"])))
        cutoff = time.time() - 6 * 86400
        _night[symbol] = [p for p in pts if p[0] >= cutoff]
        if len(_night) > 400:
            _night.pop(next(iter(_night)))


def chart(symbol, rng="1D", ticker=None):
    """The intraday chart of one Yahoo symbol, or None when Yahoo has nothing (offline, unknown symbol).
    ticker: the app's ticker for the live overnight price (None: a holding's own Yahoo symbol, no overnight)."""
    from zoneinfo import ZoneInfo
    rng = rng if rng in RANGES else "1D"
    h = _history(symbol, rng)
    if not h:
        return None
    us = h["tz"] == US_TZ
    if us and ticker:
        try:
            _record_overnight(symbol, ticker)
        except Exception:
            pass
    zone = ZoneInfo(h["tz"]) if h["tz"] else dt.timezone.utc
    rows = list(h["rows"])
    if us:
        with _lock:
            seen = {t for t, _ in rows}
            rows += [p for p in _night.get(symbol, []) if p[0] not in seen and _session(dt.datetime.fromtimestamp(p[0], zone), True) == NIGHT]
        rows.sort()
    pts = [(dt.datetime.fromtimestamp(t, zone), t, c) for t, c in rows]
    days = sorted({_trading_day(ts, us) for ts, _, _ in pts})
    ndays = RANGES[rng][2]
    keep = set(days[-ndays:])
    prev_day = days[-ndays - 1] if len(days) > ndays else None
    t, close, sess, starts = [], [], [], []
    prev_close = None
    cur = None
    for ts, u, c in pts:
        s = _session(ts, us)
        day = _trading_day(ts, us)
        if day == prev_day and s == REGULAR:
            prev_close = c                       # the last regular-session minute of the day before
        if day in keep:
            if day != cur:
                starts.append(len(t))            # where each trading day starts (the 5D chart's day lines)
                cur = day
            t.append(u)
            close.append(round(c, 4))
            sess.append(s)
    if len(close) < 2:
        return None
    if prev_day is not None:
        official = _official_closes(symbol).get(prev_day)
        if official:
            prev_close = official
    last = pts[-1][0]
    day0 = dt.datetime.combine(days[-1], dt.time(), zone)
    return dict(range=rng, symbol=symbol, t=t, close=close, session=sess, day_starts=starts,
                day0=int(day0.timestamp()),           # midnight that starts the last trading day (1D: its clock)
                prev_close=round(prev_close, 4) if prev_close else None,
                # seconds to add to a time to get the exchange's clock (charts show exchange time, like every US site)
                utc_offset=int(last.utcoffset().total_seconds()) if last.utcoffset() is not None else 0,
                tz="ET" if us else h["tz"].split("/")[-1].replace("_", " "), extended=us,
                open_min=OPEN if us else None, close_min=CLOSE if us else None)
