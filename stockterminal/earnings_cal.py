"""The Earnings page: when the companies you watch (and hold) report next, what analysts expect, and how their
last results compared with the estimate (the surprise) and how the share price reacted.

Built on what the app already gathers, so it costs no extra data:
  - events.fetch (Yahoo calendar + reported results, about 2 years), kept CACHE_HOURS in pf_events like the
    Portfolio calendar and the Home "Coming up" strip;
  - the time of day (before the open / after the close) from the stored Yahoo summary (analyst_estimates);
  - revenue against the estimate from the earnings watch (earnings_watch.py), for results it saw coming in;
  - the share price reaction from the stored daily prices (prices, else pf_prices).

ETFs report no results and are left out.
"""
import bisect
import datetime as dt
import json
import time

from . import events

AHEAD_DAYS = 120         # expected dates (from the company's rhythm) this far ahead, so every company has a next one
RESULTS = 8              # reported results per company (two years)
NEW_DAYS = 10            # a result the earnings watch saw this recently counts even before Yahoo has it


def _surprise(est, act):
    if est is None or act is None:
        return None
    return (act - est) / abs(est) if est else None


def _stored(conn, syms):
    """{symbol: (data, fresh)} from pf_events in batched SQL."""
    out = {}
    uniq = list(dict.fromkeys(syms))
    if not uniq:
        return out
    now = time.time()
    for i in range(0, len(uniq), 500):
        chunk = uniq[i:i + 500]
        ph = ",".join("?" * len(chunk))
        for s, raw, fetched in conn.execute(f"SELECT symbol, data, fetched FROM pf_events WHERE symbol IN ({ph})", chunk):
            d = json.loads(raw)
            out[s] = (d, events.is_fresh(d, fetched, now=now))
    return out


def load(conn, syms, refresh, info=None, refresh_syms=None):
    """events.fetch data per Yahoo symbol: stored, and with refresh=True fetched again when older than
    CACHE_HOURS (six at a time). When `refresh_syms` is provided, only those symbols are refreshed from Yahoo
    so an all-database calendar stays instant."""
    have = _stored(conn, syms)
    refresh_pool = list(dict.fromkeys(syms if refresh_syms is None else refresh_syms))
    if info is not None:                   # how many eligible symbols are older than CACHE_HOURS or not stored yet
        info["stale"] = sum(1 for s in refresh_pool if s not in have or not have[s][1])
    if refresh and refresh_pool:
        from concurrent.futures import ThreadPoolExecutor
        need = [s for s in refresh_pool if s not in have or not have[s][1]]

        def get(s):
            try:
                return s, events.fetch(s)
            except Exception:  # noqa: BLE001
                return s, None
        with ThreadPoolExecutor(6) as ex:
            got = [x for x in ex.map(get, need) if x[1]]
        if got:
            conn.executemany("INSERT OR REPLACE INTO pf_events VALUES (?,?,?)",
                             [(s, json.dumps(d), time.time()) for s, d in got])
            conn.commit()
            have.update({s: (d, True) for s, d in got})
    return {s: d for s, (d, _) in have.items()}


def _times(conn, tickers):
    """{ticker: (New York date, 'before' | 'after' | 'during')} from the newest stored Yahoo summary, only when
    Yahoo says the date is not an estimate and gives a real time.
    Uses `ix_ae_snapshot(snapshot_date, section)` to scan only the latest 21 days of snapshots instead of full history."""
    from .earnings_watch import NY
    out = {}
    want = set(tickers)
    if not want:
        return out
    snap = {}
    try:
        mx = conn.execute("SELECT MAX(snapshot_date) FROM analyst_estimates WHERE section='summary'").fetchone()[0]
        if mx:
            since = (events._day(mx) - dt.timedelta(days=21)).isoformat()
            rows = conn.execute(
                """SELECT ticker, snapshot_date, field, value, text FROM analyst_estimates
                   WHERE snapshot_date >= ? AND section='summary'
                     AND field IN ('earningsTimestamp','isEarningsDateEstimate')
                   ORDER BY snapshot_date""",
                (since,),
            ).fetchall()
            for t, d, field, v, txt in rows:
                if t not in want:
                    continue
                cur = snap.get(t)
                if not cur or cur[0] != d:
                    snap[t] = cur = (d, {})
                cur[1][field] = v if v is not None else txt
        # Fallback for small explicit scopes whose summary rows may be older than 21 days
        missing = [t for t in want if t not in snap]
        if missing and len(want) <= 25:
            marks = ",".join("?" * len(missing))
            rows = conn.execute(
                f"""SELECT ticker, snapshot_date, field, value, text FROM analyst_estimates
                    WHERE section='summary' AND field IN ('earningsTimestamp','isEarningsDateEstimate')
                      AND ticker IN ({marks}) ORDER BY snapshot_date""",
                missing,
            ).fetchall()
            for t, d, field, v, txt in rows:
                cur = snap.get(t)
                if not cur or cur[0] != d:
                    snap[t] = cur = (d, {})
                cur[1][field] = v if v is not None else txt
    except Exception:  # noqa: BLE001  no analyst table yet
        return out
    for t, (_, f) in snap.items():
        ts, est = f.get("earningsTimestamp"), f.get("isEarningsDateEstimate")
        if not isinstance(ts, (int, float)) or est in (1, 1.0, True, "True", "true"):
            continue
        at = dt.datetime.fromtimestamp(ts, NY)
        if at.hour == 0 and at.minute == 0:                         # a date without a time
            continue
        minutes = at.hour * 60 + at.minute
        out[t] = (at.date().isoformat(), "before" if minutes < 9 * 60 + 30 else "after" if minutes >= 16 * 60 else "during")
    return out


def _watched(conn, tickers, since):
    """{ticker: [summary numbers per report]} from the earnings watch: revenue and EPS against the estimate."""
    from . import earnings_watch
    out = {}
    want = set(tickers)
    try:
        rows = earnings_watch.rows(conn, since)
    except Exception:  # noqa: BLE001  no table yet
        return out
    for r in rows:
        if r["ticker"] not in want:
            continue
        s = earnings_watch.summary(r)
        if s:
            out.setdefault(r["ticker"], []).append(dict(s[3], date=r["date"], press_url=r.get("press_url")))
    return out


def _batch_prices(conn, table, col, keys, lo, hi):
    """Load {key: ([dates], [closes])} in batched SQL chunks of 500 keys so price reactions never run N+1 queries."""
    out = {}
    uniq = list(dict.fromkeys(k for k in keys if k))
    if not uniq:
        return out
    for i in range(0, len(uniq), 500):
        chunk = uniq[i:i + 500]
        ph = ",".join("?" * len(chunk))
        try:
            for k, d, c in conn.execute(
                f"SELECT {col}, date, close FROM {table} WHERE {col} IN ({ph}) "
                "AND date >= ? AND date <= ? AND close IS NOT NULL ORDER BY 1, 2",
                (*chunk, lo, hi),
            ):
                pair = out.get(k)
                if pair is None:
                    out[k] = ([d], [c])
                else:
                    pair[0].append(d)
                    pair[1].append(c)
        except Exception:  # noqa: BLE001
            return out
    return out


def _reaction_from_series(series, day):
    if not series:
        return None
    dates, closes = series
    i = bisect.bisect_left(dates, day) - 1
    j = bisect.bisect_right(dates, day)
    if i >= 0 and j < len(dates) and closes[i]:
        return closes[j] / closes[i] - 1
    return None


def _reaction(conn, ticker, symbol, day):
    """Share price from the last close before the results day to the first close after it."""
    for table, col, key in (("prices", "ticker", ticker), ("pf_prices", "symbol", symbol)):
        try:
            before = conn.execute(f"SELECT close FROM {table} WHERE {col}=? AND date < ? AND close IS NOT NULL ORDER BY date DESC LIMIT 1",
                                  (key, day)).fetchone()
            after = conn.execute(f"SELECT close FROM {table} WHERE {col}=? AND date > ? AND close IS NOT NULL ORDER BY date LIMIT 1",
                                 (key, day)).fetchone()
        except Exception:  # noqa: BLE001
            continue
        if before and after and before[0]:
            return after[0] / before[0] - 1
    return None


def company(conn, ticker, symbol, e, today, times, watched, price_map=None, pf_price_map=None, include_results=True):
    """One company's next results and its last RESULTS reported results (newest first).
    When include_results=False (lite mode for Home's Earnings this week), still computes `next` (including
    expected rhythm from past report dates) while skipping price reaction lookups and returning results=[]."""
    tday = today.isoformat()
    day = events._day
    results = []
    for r in e.get("results") or []:
        d = r.get("date")
        if d and d <= tday and r.get("eps_act") is not None:
            results.append(dict(date=d, eps_est=r.get("eps_est"), eps_act=r["eps_act"],
                                surprise=_surprise(r.get("eps_est"), r["eps_act"]), quarter_end=bool(r.get("quarter_end"))))
    for w in watched.get(ticker, []):                       # revenue from the earnings watch, or a result Yahoo lacks yet
        wd = day(w["date"])
        match = next((r for r in results if not r["quarter_end"] and abs((day(r["date"]) - wd).days) <= 10), None)
        if not match and w.get("eps") is not None:
            match = next((r for r in results if r["quarter_end"] and abs((day(r["date"]) - wd).days) <= 45
                          and r.get("eps_act") is not None and abs(r["eps_act"] - w["eps"]) < 0.015), None)
        extra = dict(revenue=w.get("revenue"), revenue_est=w.get("revenue_est"), revenue_pct=w.get("revenue_pct"),
                     press_url=w.get("press_url"), official=w.get("official"))
        if match:
            match.update({k: v for k, v in extra.items() if v is not None})
        elif w["date"] <= tday and (today - wd).days <= NEW_DAYS and w.get("eps") is not None:
            results.append(dict(date=w["date"], eps_est=w.get("eps_est"), eps_act=w.get("eps"),
                                surprise=_surprise(w.get("eps_est"), w.get("eps")), quarter_end=False, preliminary=True, **extra))
    # Deduplicate same-date entries (keep non-preliminary / richer Yahoo row)
    deduped = {}
    for r in results:
        prev = deduped.get(r["date"])
        if prev is None or (prev.get("preliminary") and not r.get("preliminary")):
            deduped[r["date"]] = r
    results = sorted(deduped.values(), key=lambda r: r["date"], reverse=True)[:RESULTS]
    if include_results:
        for r in results:
            if not r["quarter_end"]:
                if price_map is not None:
                    rx = _reaction_from_series(price_map.get(ticker), r["date"])
                    if rx is None and pf_price_map is not None:
                        rx = _reaction_from_series(pf_price_map.get(symbol), r["date"])
                    r["reaction"] = rx
                else:
                    r["reaction"] = _reaction(conn, ticker, symbol, r["date"])
    reported = [day(r["date"]) for r in results if not r["quarter_end"]]

    def gone(d):                                            # a date that is already out (reported today, say)
        return any(abs((d - k).days) <= events.NEAR_DAYS for k in reported if k and k >= today - dt.timedelta(days=3))

    nxt = None
    dates = [x for x in e.get("earnings") or [] if x >= tday]
    if dates and not gone(day(dates[0])):
        nxt = dict(date=dates[0], date_to=dates[-1] if len(dates) > 1 else None, confirmed=len(dates) == 1, expected=False)
    if not nxt:                                             # a date Yahoo lists in its results table, not its calendar
        fut = sorted(r["date"] for r in e.get("results") or [] if r.get("date") and r["date"] >= tday
                     and r.get("eps_act") is None and not r.get("quarter_end"))
        if fut and not gone(day(fut[0])):
            nxt = dict(date=fut[0], date_to=None, confirmed=False, expected=False)
    if not nxt:
        known = [d for d in (day(x) for x in e.get("earnings") or []) if d] + [k for k in reported if k]
        exp = events.expected_earnings(e, today, today + dt.timedelta(days=AHEAD_DAYS), known)
        if exp:
            nxt = dict(date=exp[0].isoformat(), date_to=None, confirmed=False, expected=True)
    if nxt:
        fresh = not nxt["expected"]                          # Yahoo's estimates belong to its own next date
        nxt.update(eps_avg=e.get("eps_avg") if fresh else None, eps_low=e.get("eps_low") if fresh else None,
                   eps_high=e.get("eps_high") if fresh else None, revenue_avg=e.get("revenue_avg") if fresh else None,
                   analysts=e.get("analysts_q") if fresh else None, growth=e.get("growth_q") if fresh else None,
                   year_ago_eps=e.get("year_ago_eps_q") if fresh else None,
                   rating=events.rate_expectation(e) if fresh else None)
        tm = times.get(ticker)
        nxt["time"] = tm[1] if tm and tm[0] == nxt["date"] and nxt["confirmed"] else None
    if not include_results:
        return dict(next=nxt, results=[], beats=0, counted=0, avg_surprise=None)
    done = [r for r in results if r["eps_est"] is not None and r["eps_act"] is not None]
    last4 = done[:4]
    return dict(next=nxt, results=results,
                beats=sum((r["surprise"] > 0.005) if r["surprise"] is not None else (r["eps_act"] > r["eps_est"]) for r in last4),
                counted=len(last4),
                avg_surprise=(sum(r["surprise"] for r in last4 if r["surprise"] is not None) /
                              max(1, sum(r["surprise"] is not None for r in last4))) if last4 else None)


def _from_stored_bulk(conn, tickers):
    """Batched fallback for tickers without pf_events: reads latest calendar snapshot from analyst_estimates
    (indexed via `ix_ae_snapshot` over the last 21 days) and past surprises from earnings_surprises."""
    out = {}
    uniq = list(dict.fromkeys(tickers))
    want = set(uniq)
    if not uniq:
        return out
    cal_by_t = {}
    cal_snap = {}
    res_by_t = {}
    try:
        mx_cal = conn.execute("SELECT MAX(snapshot_date) FROM analyst_estimates WHERE section='calendar'").fetchone()[0]
        if mx_cal:
            since = (events._day(mx_cal) - dt.timedelta(days=21)).isoformat()
            for t, snap, field, v, txt in conn.execute(
                """SELECT ticker, snapshot_date, field, value, text FROM analyst_estimates
                   WHERE snapshot_date >= ? AND section='calendar'
                   ORDER BY snapshot_date""",
                (since,),
            ):
                if t not in want:
                    continue
                if cal_snap.get(t) != snap:
                    cal_snap[t] = snap
                    cal_by_t[t] = {}
                cal_by_t[t][field] = (v, txt)
    except Exception:  # noqa: BLE001
        pass
    for i in range(0, len(uniq), 500):
        chunk = uniq[i:i + 500]
        ph = ",".join("?" * len(chunk))
        try:
            for t, q, e, a in conn.execute(
                f"""SELECT ticker, quarter_end, eps_estimate, eps_actual
                    FROM earnings_surprises
                    WHERE ticker IN ({ph}) AND eps_actual IS NOT NULL
                    ORDER BY ticker, quarter_end DESC""",
                chunk,
            ):
                lst = res_by_t.setdefault(t, [])
                if len(lst) < RESULTS:
                    lst.append(dict(date=q, eps_est=e, eps_act=a, quarter_end=True))
        except Exception:  # noqa: BLE001
            pass

    for t in uniq:
        cal = cal_by_t.get(t) or {}
        res = res_by_t.get(t) or []
        if not cal and not res:
            continue
        dates = sorted(d.strip() for d in ((cal.get("Earnings Date") or (None, ""))[1] or "").split(",") if d.strip())
        num = lambda f, _cal=cal: (_cal.get(f) or (None, None))[0]  # noqa: E731
        out[t] = dict(earnings=dates, results=res, eps_avg=num("Earnings Average"), eps_low=num("Earnings Low"),
                      eps_high=num("Earnings High"), revenue_avg=num("Revenue Average"), stored_only=True)
    return out


def build(conn, tickers, refresh=False, today=None, refresh_tickers=None, include_results=True):
    """{today, companies: {ticker: company(...)}, missing: [tickers without calendar data]} for stock tickers.
    Set include_results=False for lightweight upcoming-only views (skips 2-year price reaction reads)."""
    from .quote import yahoo_symbol
    today = today or dt.date.today()
    syms = {t: yahoo_symbol(t) for t in tickers}
    refresh_syms = None if refresh_tickers is None else [syms[t] for t in refresh_tickers if t in syms]
    info = {}
    data = load(conn, list(syms.values()), refresh, info, refresh_syms=refresh_syms)
    times = _times(conn, tickers)
    watched = _watched(conn, tickers, (today - dt.timedelta(days=2 * 366)).isoformat())
    need_fallback = [t for t in tickers if syms[t] not in data]
    fallback = _from_stored_bulk(conn, need_fallback) if need_fallback else {}

    # Batch-load price series once for all tickers with reported results so we don't run N+1 queries per quarter.
    if include_results:
        tday = today.isoformat()
        rx_tickers, rx_syms, min_d, max_d = [], [], None, None
        for t in tickers:
            e = data.get(syms[t]) or fallback.get(t)
            if not e:
                continue
            ds = [r["date"] for r in (e.get("results") or [])
                  if r.get("date") and r["date"] <= tday and r.get("eps_act") is not None and not r.get("quarter_end")]
            ds += [w["date"] for w in watched.get(t, []) if w.get("date") and w["date"] <= tday]
            if ds:
                ds.sort(reverse=True)
                ds = ds[:RESULTS]
                rx_tickers.append(t)
                rx_syms.append(syms[t])
                lo_t, hi_t = ds[-1], ds[0]
                if min_d is None or lo_t < min_d:
                    min_d = lo_t
                if max_d is None or hi_t > max_d:
                    max_d = hi_t
        if rx_tickers and min_d and max_d:
            lo = (events._day(min_d) - dt.timedelta(days=14)).isoformat()
            hi = (events._day(max_d) + dt.timedelta(days=14)).isoformat()
            price_map = _batch_prices(conn, "prices", "ticker", rx_tickers, lo, hi)
            pf_price_map = _batch_prices(conn, "pf_prices", "symbol", rx_syms, lo, hi)
        else:
            price_map, pf_price_map = {}, {}
    else:
        price_map, pf_price_map = {}, {}

    out, missing = {}, []
    for t in tickers:
        e = data.get(syms[t]) or fallback.get(t)
        if not e:
            missing.append(t)
            continue
        out[t] = company(conn, t, syms[t], e, today, times, watched, price_map=price_map,
                         pf_price_map=pf_price_map, include_results=include_results)
    # stale: how many are older than CACHE_HOURS (or unknown), so the page only asks again with refresh=1 when
    # that can change something (it asked twice on every open)
    return dict(today=today.isoformat(), companies=out, missing=missing, stale=0 if refresh else info["stale"])
