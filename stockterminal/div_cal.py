"""Market-wide Dividend Calendar: upcoming and recent ex-dividend and pay dates for loaded stocks & ETFs.

Runs purely off local SQLite tables + in-memory Screener rows so cold loads stay instant:
- announced ex_dividend / dividend_date from `pf_events` (Yahoo calendar cache);
- recent actual payments and cadence-projected future ex-dates from `dividends` (via mark_special);
- yield / market cap / assets / name from `screener.rows()` and `etfs`.
"""
import calendar
import datetime as dt
import json

from . import dividends as div_mod, screener

PAST_DAYS = 30
AHEAD_DAYS = 92
NEAR_DAYS = 20
FREQ_LABEL = {12: "Monthly", 4: "Quarterly", 2: "Semi-annual", 1: "Annual"}


def _iso_date(s):
    if not s:
        return None
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def _add_months(d, months, keep_eom=False):
    total = (d.year * 12 + (d.month - 1)) + months
    ny, nm = divmod(total, 12)
    nm += 1
    last_dom = calendar.monthrange(ny, nm)[1]
    day = last_dom if keep_eom else min(d.day, last_dom)
    out = dt.date(ny, nm, day)
    # Keep ex-dividend projections off weekends (snap Sat/Sun back to Friday)
    if out.weekday() == 5:
        out -= dt.timedelta(days=1)
    elif out.weekday() == 6:
        out -= dt.timedelta(days=2)
    return out


def _project_dates(last_d, per_year, lo, hi, known_dates):
    """Project upcoming ex-dividend dates within [lo, hi] from `last_d` and `per_year`."""
    if not last_d or not per_year or per_year not in (1, 2, 4, 12):
        return []
    months_step = 1 if per_year == 12 else 3 if per_year == 4 else 6 if per_year == 2 else 12
    last_dom = calendar.monthrange(last_d.year, last_d.month)[1]
    # Preserve month-end schedules (e.g., Realty Income Nov 30 -> Dec 31)
    keep_eom = last_d.day >= last_dom - (2 if last_d.weekday() == 4 else 0)
    out = []
    step = 1
    guard = 0
    while guard < 16:
        guard += 1
        cur = _add_months(last_d, months_step * step, keep_eom=keep_eom)
        step += 1
        if cur > hi:
            break
        if cur >= lo and all(abs((cur - k).days) > NEAR_DAYS for k in known_dates):
            out.append(cur)
    return out


def build(conn, tickers, etfs=None, held=None, lists=None, scope="all", today=None):
    """Build dividend calendar payload for the requested tickers."""
    today = today or dt.date.today()
    lo = today - dt.timedelta(days=PAST_DAYS)
    hi = today + dt.timedelta(days=AHEAD_DAYS)
    etfs = set(etfs or ())
    held = set(held or ())
    lists = lists or []
    watched_map = {}
    for lst in lists:
        for t in lst.get("tickers") or []:
            watched_map.setdefault(t, []).append(lst["name"])

    uniq = list(dict.fromkeys(t.upper() for t in tickers if t))
    if not uniq:
        return dict(today=today.isoformat(), scope=scope, events=[], lists=[
            dict(id=x["id"], name=x["name"], count=len(x["tickers"])) for x in lists
        ])

    # Metadata from in-memory Screener + ETFs table
    meta = {}
    try:
        for r in screener.rows():
            meta[r["ticker"].upper()] = dict(
                name=r.get("name") or r["ticker"],
                sector=r.get("sector"),
                market_cap=r.get("market_cap"),
                price=r.get("price"),
                div_yield=r.get("div_yield"),
            )
    except Exception:  # noqa: BLE001
        pass

    etf_rows = {}
    if etfs:
        etf_list = sorted(etfs)
        for i in range(0, len(etf_list), 500):
            chunk = etf_list[i:i + 500]
            ph = ",".join("?" * len(chunk))
            for row in conn.execute(f"SELECT ticker, name, category, total_assets, yield_, nav FROM etfs WHERE ticker IN ({ph})", chunk):
                etf_rows[row[0].upper()] = dict(name=row[1] or row[0], sector=row[2], market_cap=row[3], div_yield=row[4], price=row[5])

    # Bulk-read pf_events
    ev_map = {}
    for i in range(0, len(uniq), 500):
        chunk = uniq[i:i + 500]
        ph = ",".join("?" * len(chunk))
        for sym, raw in conn.execute(f"SELECT symbol, data FROM pf_events WHERE symbol IN ({ph})", chunk):
            try:
                ev_map[sym.upper()] = json.loads(raw)
            except Exception:  # noqa: BLE001
                pass

    # Bulk-read last ~430 days of dividends
    cutoff = (today - dt.timedelta(days=430)).isoformat()
    div_map = {}
    for i in range(0, len(uniq), 500):
        chunk = uniq[i:i + 500]
        ph = ",".join("?" * len(chunk))
        for tk, d_s, amt in conn.execute(
            f"SELECT ticker, date, amount FROM dividends WHERE ticker IN ({ph}) AND date >= ? AND amount > 0 ORDER BY date",
            chunk + [cutoff],
        ):
            d = _iso_date(d_s)
            if d:
                div_map.setdefault(tk.upper(), []).append((d, float(amt)))

    events_out = []
    for t in uniq:
        is_etf = t in etfs
        m = etf_rows.get(t) if is_etf else meta.get(t)
        if not m:
            m = meta.get(t) or etf_rows.get(t) or dict(name=t)
        ev = ev_map.get(t) or {}
        hist = div_map.get(t) or []

        per_year = None
        last_amount = None
        last_date = None
        last_special = False
        div_yield = m.get("div_yield")

        if hist:
            marked = div_mod.mark_special(hist)
            regular = [(d, a) for d, a, sp in marked if not sp]
            last_date, last_amount, last_special = marked[-1]
            if regular:
                _, per_year = div_mod._frequency(regular)
                last_amount = regular[-1][1]
                last_date = regular[-1][0]
                if div_yield is None and m.get("price") and per_year:
                    div_yield = (last_amount * per_year) / m["price"]

        if ev.get("last_dividend") and not last_amount:
            last_amount = float(ev["last_dividend"])
        if ev.get("dividends_per_year") and not per_year:
            per_year = div_mod._per_year_n(int(ev["dividends_per_year"]))
        if not hist and not ev.get("ex_dividend") and not ev.get("dividend_date"):
            continue
        if last_date and (today - last_date).days > 400 and not ev.get("ex_dividend"):
            continue

        base = dict(
            ticker=t,
            name=m.get("name") or t,
            etf=is_etf,
            sector=m.get("sector"),
            market_cap=m.get("market_cap"),
            amount=round(last_amount, 4) if last_amount is not None else None,
            div_yield=round(div_yield, 5) if isinstance(div_yield, (int, float)) else None,
            frequency=FREQ_LABEL.get(per_year, f"{per_year}x/yr") if per_year else None,
            held=t in held,
            watched=t in watched_map,
            lists=watched_map.get(t, []),
        )

        # Ex-dividend events
        known_ex = []
        ann_ex = _iso_date(ev.get("ex_dividend"))
        if ann_ex and lo <= ann_ex <= hi:
            events_out.append({**base, "kind": "ex", "date": ann_ex.isoformat(), "expected": False, "special": False})
            known_ex.append(ann_ex)
        for d, amt, sp in (div_mod.mark_special(hist) if hist else []):
            if lo <= d <= today and all(abs((d - k).days) > 3 for k in known_ex):
                events_out.append({**base, "amount": round(amt, 4), "kind": "ex", "date": d.isoformat(), "expected": False, "special": sp})
                known_ex.append(d)
        if last_date and per_year:
            for d in _project_dates(last_date, per_year, today + dt.timedelta(days=1), hi, known_ex):
                events_out.append({**base, "kind": "ex", "date": d.isoformat(), "expected": True, "special": False})

        # Pay date event (announced from Yahoo)
        ann_pay = _iso_date(ev.get("dividend_date"))
        if ann_pay and lo <= ann_pay <= hi:
            events_out.append({**base, "kind": "pay", "date": ann_pay.isoformat(), "expected": False, "special": last_special})

    events_out.sort(key=lambda e: (e["date"], -(e["market_cap"] or 0), e["ticker"]))
    return dict(
        today=today.isoformat(),
        scope=scope,
        events=events_out,
        lists=[dict(id=x["id"], name=x["name"], count=len(x["tickers"])) for x in lists],
        held_count=len(held),
        watched_count=len(watched_map),
    )
