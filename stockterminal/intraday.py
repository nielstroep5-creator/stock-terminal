"""Intraday price charts (the 1D and 5D ranges): Yahoo minute prices incl. pre-market and after hours.

Display only, nothing is stored; kept in memory for under a minute (1D) or a few minutes (5D).
1D = the last trading day in 1-minute steps (the screen asks again every minute), 5D = the last five trading days in
5-minute steps. prev_close = the regular close of the trading day before the range, so the change matches the header.
"""
import threading
import time

# range -> (yfinance period, interval, trading days shown, cache seconds)
RANGES = {"1D": ("5d", "1m", 1, 50), "5D": ("1mo", "5m", 5, 240)}
US_TZ = "America/New_York"
OPEN, CLOSE = 9 * 60 + 30, 16 * 60          # regular US session in minutes after midnight, exchange time

_cache = {}
_lock = threading.Lock()


def _session(ts, us):
    """0 = pre-market, 1 = regular session, 2 = after hours (only US listings have the extended sessions)."""
    if not us:
        return 1
    m = ts.hour * 60 + ts.minute
    return 0 if m < OPEN else 1 if m < CLOSE else 2


def _download(symbol, rng):
    period, interval, ndays, _ = RANGES[rng]
    import yfinance as yf
    h = yf.Ticker(symbol).history(period=period, interval=interval, prepost=True, auto_adjust=False)
    h = h.dropna(subset=["Close"])
    if h.empty:
        return None
    tz = str(getattr(h.index, "tz", "") or "")
    us = tz == US_TZ
    days = sorted({ts.date() for ts in h.index})
    keep = set(days[-ndays:])
    prev_day = days[-ndays - 1] if len(days) > ndays else None
    t, close, sess = [], [], []
    prev_close = None
    for ts, c in zip(h.index, h["Close"]):
        s = _session(ts, us)
        if ts.date() == prev_day and s == 1:
            prev_close = float(c)            # the last regular-session minute of the day before
        if ts.date() in keep:
            t.append(int(ts.timestamp()))
            close.append(round(float(c), 4))
            sess.append(s)
    if len(close) < 2:
        return None
    last = h.index[-1]
    return dict(range=rng, symbol=symbol, t=t, close=close, session=sess,
                prev_close=round(prev_close, 4) if prev_close else None,
                # seconds to add to a time to get the exchange's clock (charts show exchange time, like every US site)
                utc_offset=int(last.utcoffset().total_seconds()) if last.utcoffset() is not None else 0,
                tz="ET" if us else tz.split("/")[-1].replace("_", " "), extended=us,
                open_min=OPEN if us else None, close_min=CLOSE if us else None)


def chart(symbol, rng="1D"):
    """The intraday chart of one Yahoo symbol, or None when Yahoo has nothing (offline, unknown symbol)."""
    rng = rng if rng in RANGES else "1D"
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
