"""Earnings history for the stock page (the Earnings tab): every reported quarter against what analysts
expected (beat or miss, for EPS and revenue) and how the share price moved on the results.

Free and cheap: one Yahoo request per company, only when something new can be there.
  - EPS estimate and reported EPS per results day: Yahoo's earnings calendar (yfinance get_earnings_dates),
    about ten years in one request. This is the adjusted EPS analysts estimate, not the GAAP EPS of the filing.
    Kept in earnings_history and asked again only after a results day has passed, else once a week.
  - Revenue estimate: no free source keeps old revenue estimates. The app saves the analyst consensus every
    day (analyst_estimates), so the estimate of every quarter reported since the first snapshot is known: the
    last snapshot before the results day. The earnings watch's saved expectation comes first when there is one.
  - Revenue reported: the SEC filing, the first-reported value (what was known that day); before the 10-Q is
    in, the number the earnings watch read from the press release.
  - Price move: the last close before the results to the first close after them (before the open: that day's
    close; after the close: the next day's close; time unknown: the day before to the day after).
Companies that report in another currency (ASML: euro) get every number converted to US dollars at the
rate of the results day, so they compare with everything else in the app.
"""
import datetime as dt
import time

LIMIT = 40                  # results days asked from Yahoo: ten years
WEEK = 7 * 86400
RETRY = 6 * 3600            # a results day passed without a reported EPS yet: ask again after this
SUMMARY_N = 8               # the numbers at the top cover the last eight quarters (two years)
NY = "America/New_York"


def _num(x):
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return None if f != f else f


def _day(s):
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except (TypeError, ValueError):
        return None


def pct(act, est):
    """Surprise as a fraction of the estimate."""
    if act is None or est is None or est == 0:
        return None
    return (act - est) / abs(est)


def word(p, tol=0.005):
    """beat / inline / miss (within half a percent counts as in line, as in the earnings watch)."""
    return None if p is None else "beat" if p > tol else "miss" if p < -tol else "inline"


# ------------------------------------------------------------------------------------------ Yahoo
def parse(df):
    """Rows (date, time, eps_est, eps_act) from a get_earnings_dates frame: the date in New York, the time of day
    as 'before' (the open), 'during', 'after' (the close) or None when Yahoo gives no time."""
    import pandas as pd
    out = {}
    if df is None or getattr(df, "empty", True):
        return []
    for ts, r in df.iterrows():
        kind = str(r.get("Event Type") or "Earnings")
        if "earn" not in kind.lower():                       # shareholder meetings and the like
            continue
        try:
            ts = pd.Timestamp(ts)
        except (TypeError, ValueError):
            continue
        if ts.tzinfo is not None:
            ts = ts.tz_convert(NY)
        minutes = ts.hour * 60 + ts.minute
        when = None if minutes == 0 else "before" if minutes < 9 * 60 + 30 else "after" if minutes >= 16 * 60 else "during"
        d = ts.date().isoformat()
        row = (d, when, _num(r.get("EPS Estimate")), _num(r.get("Reported EPS")))
        old = out.get(d)
        if not old or (old[3] is None and row[3] is not None):
            out[d] = row
    return sorted(out.values())


def fetch(symbol, limit=LIMIT):
    import yfinance as yf
    return parse(yf.Ticker(symbol).get_earnings_dates(limit=limit))


def _foreign(conn, cik):
    """True for a company that files 20-F / 40-F (its numbers can be in another currency)."""
    if not cik:
        return False
    try:
        return conn.execute("SELECT 1 FROM filings WHERE cik=? AND form IN ('20-F','40-F','20-F/A') LIMIT 1",
                            (cik,)).fetchone() is not None
    except Exception:  # noqa: BLE001
        return False


def due(conn, ticker, now=None, today=None):
    """Ask Yahoo again? Never fetched, a week old, or a results day passed that has no reported EPS yet."""
    now = now or time.time()
    today = (today or dt.date.today()).isoformat()
    meta = conn.execute("SELECT fetched FROM earnings_history_meta WHERE ticker=?", (ticker,)).fetchone()
    if not meta or not meta[0]:
        return True
    age = now - meta[0]
    if age > WEEK:
        return True
    week_ago = (dt.date.fromisoformat(today) - dt.timedelta(days=10)).isoformat()
    waiting = conn.execute("SELECT 1 FROM earnings_history WHERE ticker=? AND date <= ? AND date >= ? AND eps_act IS NULL "
                           "LIMIT 1", (ticker, today, week_ago)).fetchone()
    return bool(waiting) and age > RETRY


def refresh(conn, ticker, cik=None, symbol=None):
    """Download and store the results days of one company. -> None, or the problem in words."""
    from .quote import yahoo_symbol
    t = ticker.upper()
    symbol = symbol or yahoo_symbol(t)
    try:
        rows = fetch(symbol)
    except Exception as e:  # noqa: BLE001  offline / Yahoo changed: keep what is stored
        conn.execute("INSERT INTO earnings_history_meta (ticker, fetched, status) VALUES (?,?,?) ON CONFLICT(ticker) "
                     "DO UPDATE SET status=excluded.status", (t, None, f"error: {str(e)[:200]}"))
        conn.commit()
        return f"Yahoo could not be reached ({str(e)[:80]})"
    stamp = dt.date.today().isoformat()
    conn.executemany("INSERT OR REPLACE INTO earnings_history (ticker, date, time, eps_est, eps_act, fetched) "
                     "VALUES (?,?,?,?,?,?)", [(t, *r, stamp) for r in rows])
    cur = None
    if _foreign(conn, cik) and not _summary_currency(conn, t):
        try:                                                # one more request, only for 20-F / 40-F filers
            import yfinance as yf
            cur = (yf.Ticker(symbol).info or {}).get("financialCurrency")
        except Exception:  # noqa: BLE001
            cur = None
    conn.execute("INSERT INTO earnings_history_meta (ticker, fetched, currency, status) VALUES (?,?,?,?) "
                 "ON CONFLICT(ticker) DO UPDATE SET fetched=excluded.fetched, status=excluded.status, "
                 "currency=COALESCE(excluded.currency, earnings_history_meta.currency)",
                 (t, time.time(), cur, f"ok: {len(rows)} days"))
    conn.commit()
    return None


# ------------------------------------------------------------------------------------------ building the tab
def _summary_currency(conn, t):
    try:
        r = conn.execute("SELECT text FROM analyst_estimates WHERE ticker=? AND section='summary' AND field='financialCurrency' "
                         "ORDER BY snapshot_date DESC LIMIT 1", (t,)).fetchone()
    except Exception:  # noqa: BLE001
        return None
    return r[0] if r and r[0] else None


def currency(conn, t, cik):
    """Currency of Yahoo's estimates and reported EPS for this company: USD unless it is a foreign filer."""
    cur = _summary_currency(conn, t)
    if not cur:
        r = conn.execute("SELECT currency FROM earnings_history_meta WHERE ticker=?", (t,)).fetchone()
        cur = r[0] if r and r[0] else None
    return (cur or "USD").upper()


def _rates(conn, cur):
    """f(date) -> US dollars per 1 `cur` on that day (the last rate before it), or None without rates."""
    if cur == "USD":
        return lambda d: 1.0
    try:
        from .metrics import fx_history
        fx = fx_history(conn, cur)
    except Exception:  # noqa: BLE001
        fx = None
    if fx is None or not len(fx):
        return lambda d: None
    import pandas as pd

    def rate(d):
        before = fx[fx.index <= pd.Timestamp(d)]
        return float(before.iloc[-1] if len(before) else fx.iloc[0])
    return rate


def quarters(conn, cik):
    """{(fy, fq): dict(end, revenue, eps, revenue_unit)} of the SEC quarters, first-reported values."""
    out = {}
    if not cik:
        return out
    for item, fy, fq, end, v, unit in conn.execute(
            "SELECT item, fiscal_year, fiscal_quarter, end_date, COALESCE(original_value, value), unit FROM financials "
            "WHERE cik=? AND period_type='Q' AND item IN ('revenue','eps_diluted') AND fiscal_quarter IS NOT NULL", (cik,)):
        d = out.setdefault((fy, fq), dict(end=end))
        d["revenue" if item == "revenue" else "eps_gaap"] = v
        if item == "revenue":
            d["revenue_unit"] = unit
    return out


def quarter_of(day, qs, fye):
    """(fy, fq, end) of the quarter a results day is about: the last SEC quarter that ended 5 to 100 days before
    it (results come within about three months), else the fiscal quarter from the fiscal year end."""
    best = None
    for k, q in qs.items():
        e = _day(q["end"])
        if e and 5 <= (day - e).days <= 100 and (best is None or e > best[1]):
            best = (k, e)
    if best:
        return (*best[0], best[1].isoformat())
    from .app.estimates import _quarter_before
    k = _quarter_before(day, fye)
    return (*k, None) if k else (None, None, None)


def _snapshots(conn, t):
    """{snapshot_date: {section: {period: {field: value}}}} like estimates.snapshots, from `conn`."""
    out = {}
    try:
        rows = conn.execute("SELECT snapshot_date, section, period, field, value, text FROM analyst_estimates "
                            "WHERE ticker=? ORDER BY snapshot_date", (t,)).fetchall()
    except Exception:  # noqa: BLE001
        return out
    for d, sec_, p, f, v, txt in rows:
        sec = out.setdefault(d, {}).setdefault(sec_, {})
        (sec.setdefault(p, {}) if p else sec)[f] = v if v is not None else txt
    return out


def _reported(conn, cik):
    """(years, quarters) of reported revenue / EPS like estimates.reported, from `conn`, with the day each was filed."""
    fy, qs = {}, {}
    if not cik:
        return fy, qs
    for item, ptype, y, q, end, v, filed in conn.execute(
            "SELECT item, period_type, fiscal_year, fiscal_quarter, end_date, value, COALESCE(original_filed, filed) "
            "FROM financials WHERE cik=? AND item IN ('revenue','eps_diluted') AND period_type IN ('FY','Q')", (cik,)):
        d = fy.setdefault(y, {"end": end}) if ptype == "FY" else qs.setdefault((y, q), {"end": end})
        d["revenue" if item == "revenue" else "eps"] = v
        if filed:
            d["filed"] = min(d.get("filed") or filed, filed)
    return fy, qs


def _snapshot_estimates(conn, t, cik, fye):
    """{snapshot_date: {(fy, fq): dict(revenue, eps, analysts)}} for the quarters in each saved snapshot, placed
    with only the results that were filed by that day (estimates.resolve)."""
    from .app import estimates as est
    snaps = _snapshots(conn, t)
    if not snaps:
        return {}
    fy_rep, q_rep = _reported(conn, cik)
    out = {}
    for d, sn in snaps.items():
        fr = {k: v for k, v in fy_rep.items() if (v.get("filed") or "9") <= d}
        qr = {k: v for k, v in q_rep.items() if (v.get("filed") or "9") <= d}
        try:
            res = est.resolve(sn, fr, qr, fye, d)
        except Exception:  # noqa: BLE001  an odd snapshot must not stop the tab
            continue
        per = {}
        for key in ("revenue", "eps"):
            for idx, row in res["rows"]["quarter"][key].items():
                if row.get("avg") is not None and not row.get("derived"):
                    p = per.setdefault(est.qkey(idx), {})
                    p[key] = row["avg"]
                    if row.get("analysts"):
                        p.setdefault("analysts", row["analysts"])
        if per:
            out[d] = per
    return out


def _watch(conn, t):
    """Earnings-watch rows of the company: {date: dict(revenue_est, revenue, eps_est, eps)}."""
    try:
        from . import earnings_watch
        rows = earnings_watch.rows(conn, None, t)
    except Exception:  # noqa: BLE001  no table yet
        return {}
    out = {}
    for r in rows:
        exp, res, off = r["expect"] or {}, r["result"] or {}, r.get("official") or {}
        rev = next((x for x in (off.get("revenue"), res.get("revenue"), res.get("pr_revenue")) if x is not None), None)
        out[r["date"]] = dict(revenue_est=exp.get("revenue"), revenue=rev, eps_est=exp.get("eps"))
    return out


def _close(conn, t, sql_where, args, order):
    r = conn.execute(f"SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL AND {sql_where} ORDER BY date {order} LIMIT 1",
                     (t, *args)).fetchone()
    return r if r else (None, None)


def move(conn, t, day, when):
    """Share price change on the results: before the open (or during) = previous close to that day's close;
    after the close = that day's close to the next; unknown time = the day before to the day after."""
    if when == "after":
        a, b = _close(conn, t, "date <= ?", (day,), "DESC"), _close(conn, t, "date > ?", (day,), "")
    elif when in ("before", "during"):
        a, b = _close(conn, t, "date < ?", (day,), "DESC"), _close(conn, t, "date >= ?", (day,), "")
    else:
        a, b = _close(conn, t, "date < ?", (day,), "DESC"), _close(conn, t, "date > ?", (day,), "")
    if a[1] and b[1] and b[0] and (_day(b[0]) - _day(day)).days <= 5:
        return b[1] / a[1] - 1
    return None


def _q_label(fy, fq, end, fallback):
    """Human quarter label: normal quarters as 'Q3 FY26'; transition quarters (fq > 4) as calendar quarter."""
    if fy and fq and 1 <= fq <= 4:
        return f"Q{fq} FY{str(fy)[2:]}"
    if end:
        ed = _day(end)
        if ed:
            return f"Q{(ed.month - 1) // 3 + 1} {ed.year}"
    return fallback


def build(conn, ticker, company=None, today=None, refresh_now=False):
    """The Earnings tab of one company: results newest first, the summary at the top and the next results."""
    t = ticker.upper()
    company = company or {}
    cik, fye = company.get("cik"), company.get("fiscal_year_end")
    today = today or dt.date.today()
    problem = None
    if refresh_now and due(conn, t, today=today):
        problem = refresh(conn, t, cik)
    stored = conn.execute("SELECT date, time, eps_est, eps_act FROM earnings_history WHERE ticker=? ORDER BY date",
                          (t,)).fetchall()
    meta = conn.execute("SELECT fetched, status FROM earnings_history_meta WHERE ticker=?", (t,)).fetchone()
    cur = currency(conn, t, cik)
    rate = _rates(conn, cur)
    qs = quarters(conn, cik)
    snaps = _snapshot_estimates(conn, t, cik, fye)
    snap_days = sorted(snaps)
    watch = _watch(conn, t)
    tday = today.isoformat()

    results, upcoming = [], []
    for d, when, eps_est, eps_act in stored:
        day = _day(d)
        if d > tday or (eps_act is None and d >= tday):
            upcoming.append(dict(date=d, time=when, eps_est=eps_est))
            continue
        if eps_act is None and eps_est is None:
            continue
        fy, fq, end = quarter_of(day, qs, fye)
        q = qs.get((fy, fq)) or {}
        fxr = rate(d)
        usd = (lambda v: v * fxr if v is not None and fxr is not None else None) if cur != "USD" else (lambda v: v)
        # revenue: estimate from the watch, else the last snapshot before the day (within a quarter)
        w = next((watch[k] for k in watch if abs((_day(k) - day).days) <= 3), {})
        rev_est, rev_src, analysts = w.get("revenue_est"), "watch" if w.get("revenue_est") is not None else None, None
        before = [s for s in snap_days if s < d and (day - _day(s)).days <= 95]
        for s in reversed(before):
            p = snaps[s].get((fy, fq))
            if p:
                analysts = p.get("analysts")
                if rev_est is None and p.get("revenue") is not None:
                    rev_est, rev_src = p["revenue"], "snapshot"
                break
        rev_est = usd(rev_est) if rev_est is not None else None
        rev = q.get("revenue")
        if rev is not None and q.get("revenue_unit") not in (None, "USD"):
            rev = None                                     # statements not converted: no like-for-like revenue
        rev_from = "sec" if rev is not None else None
        if rev is None and w.get("revenue") is not None:
            rev, rev_from = w["revenue"], "press"
        e_est, e_act = usd(eps_est), usd(eps_act)
        rp = pct(rev, rev_est)
        if rp is not None and abs(rp) > 0.25:              # another definition (banks, insurers): not comparable
            rp = None
        ep = pct(e_act, e_est)
        results.append(dict(
            date=d, time=when, fy=fy, fq=fq, quarter_end=end,
            label=_q_label(fy, fq, end, day.strftime("%b %Y")),
            eps_est=e_est, eps_act=e_act, eps_pct=ep, eps_word=word(ep),
            eps_gaap=q.get("eps_gaap"),
            revenue_est=rev_est, revenue=rev, revenue_pct=rp, revenue_word=word(rp), revenue_from=rev_from,
            revenue_est_from=rev_src if rev_est is not None else None, analysts=analysts,
            move=move(conn, t, d, when)))
    results.sort(key=lambda r: r["date"], reverse=True)
    if not results:                                       # Yahoo's calendar never came: the last four quarters
        for qe, est_, act in conn.execute("SELECT quarter_end, eps_estimate, eps_actual FROM earnings_surprises "
                                          "WHERE ticker=? ORDER BY quarter_end DESC", (t,)):
            if cur != "USD":                               # Yahoo's numbers are in the reporting currency
                fxr = rate(qe[:10])
                est_, act = (est_ * fxr if est_ is not None and fxr else None), (act * fxr if act is not None and fxr else None)
            ep = pct(act, est_)
            qd = _day(qe)
            k = next(((fy, fq) for (fy, fq), v in qs.items() if qd and abs((_day(v["end"]) - qd).days) <= 20), None)
            results.append(dict(date=None, time=None, fy=k[0] if k else None, fq=k[1] if k else None, quarter_end=qe[:10],
                                label=_q_label(k[0], k[1], qe[:10], qe[:7]) if k else qe[:7], eps_est=est_, eps_act=act,
                                eps_pct=ep, eps_word=word(ep), revenue_est=None, revenue=None, revenue_pct=None,
                                revenue_word=None, move=None))

    def stats(rows, key):
        done = [r for r in rows if r.get(key + "_word")]
        return dict(beats=sum(r[key + "_word"] == "beat" for r in done), misses=sum(r[key + "_word"] == "miss" for r in done),
                    counted=len(done),
                    avg=sum(r[key + "_pct"] for r in done) / len(done) if done else None)
    last = results[:SUMMARY_N]
    streak = 0
    for r in results:
        if r.get("eps_word") != "beat":
            break
        streak += 1
    moves = [r["move"] for r in last if r.get("move") is not None]
    nxt = None
    fut = [u for u in upcoming if u["date"] >= tday]
    if fut:
        u = fut[0]
        fy, fq, _ = quarter_of(_day(u["date"]), qs, fye)
        cal_rev = None
        if snap_days:
            p = snaps[snap_days[-1]].get((fy, fq)) if fy else None
            cal_rev = p.get("revenue") if p else None
        r0 = rate(tday) if cur != "USD" else 1.0
        nxt = dict(date=u["date"], time=u["time"], label=f"Q{fq} FY{str(fy)[2:]}" if fy else None,
                   eps_est=u["eps_est"] * r0 if u["eps_est"] is not None and r0 else None,
                   revenue_est=cal_rev * r0 if cal_rev is not None and r0 else None)
    return dict(
        ticker=t, results=results, next=nxt,
        eps=stats(last, "eps"), revenue=stats(last, "revenue"), streak=streak,
        revenue_all=stats(results, "revenue"),
        move_avg=sum(abs(m) for m in moves) / len(moves) if moves else None,
        move_up=sum(m > 0 for m in moves), move_counted=len(moves),
        first=results[-1]["date"] if results else None,
        revenue_since=snap_days[0] if snap_days else None,
        currency=cur, converted=cur != "USD",
        fetched=dt.datetime.fromtimestamp(meta[0]).isoformat(timespec="minutes") if meta and meta[0] else None,
        problem=problem or (meta[1][7:] if meta and meta[1] and meta[1].startswith("error") and not stored else None))

