"""Projected monthly dividend income for the Portfolio Income tab.

Uses data already stored in SQLite (no network calls when refresh=False):
- open holdings from portfolio.build() (works for both Trading 212 and manual trades);
- dividend cadence & regular payments from the `dividends` table (via dividends.mark_special),
  `pf_events` (cached Yahoo calendar + history), and fallback to received `pf_dividends` / `pf_own_divs`;
- currency conversion using each position's implied FX rate (value / (quantity * major_price)),
  falling back to portfolio's EUR/USD rate or stored pf_prices FX.
"""
import datetime as dt
import json

from . import db, dividends as div_mod, events, portfolio

MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
FREQ_LABEL = {12: "Monthly", 4: "Quarterly", 2: "Semi-annual", 1: "Annual"}


def _space_months(anchor_month, per_year):
    """Return `per_year` evenly spaced calendar months (1..12) anchored on `anchor_month`."""
    step = max(1, 12 // max(1, per_year))
    out = sorted({((anchor_month - 1 + i * step) % 12) + 1 for i in range(per_year)})
    return out


def _pick_pay_months(dates, per_year):
    """Choose the most likely `per_year` payment months (1..12) from a list of ISO date strings."""
    if not dates:
        return []
    parsed = []
    for s in dates:
        try:
            parsed.append(dt.date.fromisoformat(str(s)[:10]))
        except ValueError:
            pass
    if not parsed:
        return []
    parsed.sort()
    last_m = parsed[-1].month
    if per_year == 12:
        return list(range(1, 13))
    recent = parsed[-(per_year * 2):]
    counts = {}
    for d in recent:
        counts[d.month] = counts.get(d.month, 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:per_year]
    months = sorted(m for m, _ in top)
    if len(months) < per_year:
        return _space_months(last_m, per_year)
    return months


def _fx_to_account(pos, div_cur, acc_cur, fx_info):
    """Multiplier converting 1 unit of `div_cur` into `acc_cur`."""
    if not div_cur or div_cur == acc_cur:
        return 1.0
    qty = pos.get("quantity") or 0
    price = pos.get("current_price") or 0
    val = pos.get("value") or 0
    major_price, major_cur = portfolio._major(price, pos.get("currency"))
    if major_cur == div_cur and qty > 0 and major_price and major_price > 0 and val > 0:
        return val / (qty * major_price)
    if isinstance(fx_info, dict) and fx_info.get("rate"):
        rate = fx_info["rate"]
        pair = (fx_info.get("pair") or "").replace("/", "")
        if pair == f"{div_cur}{acc_cur}" and rate > 0:
            return rate
        if pair == f"{acc_cur}{div_cur}" and rate > 0:
            return 1.0 / rate
    return None


def _holding_dividend(conn, pos, today, refresh):
    """Return (annual_per_share, per_year, pay_months, div_currency, next_ex, next_pay, source) or None."""
    ticker = (pos.get("ticker") or "").upper()
    yahoo = pos.get("yahoo")
    cur_major = portfolio._major(1, pos.get("currency"))[1]
    next_ex = None
    next_pay = None

    # 1. Local SEC/Yahoo dividends table (US stocks & loaded ETFs)
    if ticker:
        rows = conn.execute(
            "SELECT date, amount FROM dividends WHERE ticker=? AND amount > 0 ORDER BY date",
            (ticker,),
        ).fetchall()
        if rows:
            parsed = []
            for d_s, amt in rows:
                try:
                    parsed.append((dt.date.fromisoformat(d_s[:10]), float(amt)))
                except (ValueError, TypeError):
                    pass
            if parsed:
                marked = div_mod.mark_special(parsed)
                regular = [(d, a) for d, a, sp in marked if not sp]
                if regular and (today - regular[-1][0]).days <= 400:
                    _, per_year = div_mod._frequency(regular)
                    rate = div_mod._rate_at(regular, today)
                    if rate and rate > 0 and per_year:
                        pay_months = _pick_pay_months([d.isoformat() for d, _ in regular], per_year)
                        ev_row = conn.execute("SELECT data FROM pf_events WHERE symbol=?", (yahoo or ticker,)).fetchone()
                        if ev_row:
                            try:
                                ev = json.loads(ev_row[0])
                                next_ex = ev.get("ex_dividend")
                                next_pay = ev.get("dividend_date")
                            except Exception:  # noqa: BLE001
                                pass
                        return rate, per_year, pay_months, "USD", next_ex, next_pay, "dividends"

    # 2. Cached Yahoo events (covers EU / UK / international stocks & ETFs)
    if yahoo:
        ev = events.cached(conn, yahoo, refresh=refresh)
        if isinstance(ev, dict):
            next_ex = ev.get("ex_dividend")
            next_pay = ev.get("dividend_date")
            last_div = ev.get("last_dividend")
            per_year = ev.get("dividends_per_year")
            hist = ev.get("dividend_history") or []
            if last_div and last_div > 0:
                per_year = div_mod._per_year_n(int(per_year)) if per_year else 4
                scale = 0.01 if pos.get("currency") in ("GBX", "GBp") else 1.0
                last_date = hist[-1][0] if hist else ev.get("last_dividend_date")
                stale = False
                if last_date:
                    try:
                        stale = (today - dt.date.fromisoformat(last_date[:10])).days > 400
                    except ValueError:
                        stale = False
                if not stale:
                    pay_months = _pick_pay_months([h[0] for h in hist if h and h[0]], per_year)
                    if not pay_months:
                        anchor = (dt.date.fromisoformat(next_pay[:10]).month if next_pay else
                                  dt.date.fromisoformat(next_ex[:10]).month if next_ex else today.month)
                        pay_months = _space_months(anchor, per_year)
                    return last_div * scale * per_year, per_year, pay_months, cur_major, next_ex, next_pay, "events"

    # 3. Fallback: actual received dividends in the last 14 months (Trading 212 or own trades)
    cutoff = (today - dt.timedelta(days=420)).isoformat()
    t212 = pos.get("t212_ticker")
    qty = pos.get("quantity") or 0
    recs = conn.execute(
        "SELECT substr(paid_on,1,10), gross_per_share, amount, ticker_currency FROM pf_dividends "
        "WHERE t212_ticker=? AND substr(paid_on,1,10) >= ? ORDER BY paid_on",
        (t212, cutoff),
    ).fetchall()
    if recs:
        dates = [r[0] for r in recs if r[0]]
        per_year = div_mod._per_year_n(len([d for d in dates if d >= (today - dt.timedelta(days=365)).isoformat()]) or len(dates))
        last_gps = recs[-1][1]
        div_cur = portfolio._major(1, recs[-1][3] or cur_major)[1]
        scale = 0.01 if (recs[-1][3] or "") in ("GBX", "GBp") else 1.0
        if last_gps and last_gps > 0:
            return last_gps * scale * per_year, per_year, _pick_pay_months(dates, per_year), div_cur, next_ex, next_pay, "received"
        if qty > 0 and recs[-1][2]:
            return (recs[-1][2] / qty) * per_year, per_year, _pick_pay_months(dates, per_year), pos.get("currency") or cur_major, next_ex, next_pay, "received"
    return None


def build(refresh=False):
    """Build projected 12-month dividend income for the user's current portfolio."""
    page = portfolio.build(live=refresh)
    if not page.get("positions"):
        return dict(empty=True, account_currency=page.get("account_currency", "EUR"),
                    other_currency=page.get("other_currency"), fx=page.get("fx"))

    acc_cur = page.get("account_currency") or "EUR"
    fx_info = page.get("fx")
    positions = [p for p in page["positions"] if (p.get("quantity") or 0) > 0]
    today = dt.date.today()

    # Next 12 calendar months starting from current month
    month_buckets = []
    for i in range(12):
        y = today.year + (today.month - 1 + i) // 12
        m = ((today.month - 1 + i) % 12) + 1
        month_buckets.append(dict(ym=f"{y:04d}-{m:02d}", month=m, label=f"{MONTH_SHORT[m - 1]} '{str(y)[2:]}", total=0.0, items=[]))
    bucket_by_month = {b["month"]: b for b in month_buckets}

    holdings_out = []
    notes = []
    conn = db.personal_conn()
    try:
        if refresh:
            portfolio.resolve_symbols(conn, positions, fetch=True)
        for p in positions:
            found = _holding_dividend(conn, p, today, refresh=refresh)
            if not found:
                continue
            annual_ps, per_year, pay_months, div_cur, next_ex, next_pay, src = found
            fx = _fx_to_account(p, div_cur, acc_cur, fx_info)
            if fx is None:
                notes.append(f"Skipped {p.get('name') or p.get('ticker')}: no FX rate from {div_cur} to {acc_cur}.")
                continue
            shares = float(p["quantity"])
            annual_income = annual_ps * shares * fx
            if annual_income <= 0:
                continue
            val = p.get("value") or 0
            cost = p.get("cost") or 0
            per_payout = annual_income / max(1, len(pay_months))
            for m in pay_months:
                b = bucket_by_month.get(m)
                if b is not None:
                    b["total"] += per_payout
                    b["items"].append(dict(
                        t212_ticker=p["t212_ticker"],
                        ticker=p.get("ticker"),
                        name=p.get("name") or p.get("ticker") or p["t212_ticker"],
                        amount=round(per_payout, 4),
                    ))
            holdings_out.append(dict(
                t212_ticker=p["t212_ticker"],
                ticker=p.get("ticker"),
                name=p.get("name") or p.get("ticker") or p["t212_ticker"],
                shares=shares,
                frequency=FREQ_LABEL.get(per_year, f"{per_year}x/yr"),
                per_year=per_year,
                annual_per_share=round(annual_ps, 4),
                div_currency=div_cur,
                annual_income=round(annual_income, 2),
                yield_now=(annual_income / val) if val > 0 else None,
                yield_on_cost=(annual_income / cost) if cost > 0 else None,
                pay_months=pay_months,
                next_ex=next_ex if next_ex and next_ex >= today.isoformat() else None,
                next_pay=next_pay if next_pay and next_pay >= today.isoformat() else None,
                source=src,
            ))

        # Received in last 12 months
        year_ago = (today - dt.timedelta(days=365)).isoformat()
        hidden = portfolio.hidden()
        rec_rows = conn.execute(
            "SELECT t212_ticker, amount FROM pf_dividends WHERE substr(paid_on,1,10) >= ?",
            (year_ago,),
        ).fetchall()
        received_12m = sum(float(a or 0) for tk, a in rec_rows if tk not in hidden)
    finally:
        conn.close()

    annual_total = sum(h["annual_income"] for h in holdings_out)
    for h in holdings_out:
        h["share_of_income"] = (h["annual_income"] / annual_total) if annual_total > 0 else 0
    holdings_out.sort(key=lambda h: -h["annual_income"])

    for b in month_buckets:
        b["total"] = round(b["total"], 2)
        b["items"].sort(key=lambda x: -x["amount"])
        b.pop("month", None)

    total_value = sum(p.get("value") or 0 for p in positions)
    total_cost = sum(p.get("cost") or 0 for p in positions)
    return dict(
        empty=False,
        account_currency=acc_cur,
        other_currency=page.get("other_currency"),
        fx=fx_info,
        annual_total=round(annual_total, 2),
        monthly_avg=round(annual_total / 12.0, 2),
        portfolio_yield=(annual_total / total_value) if total_value > 0 else None,
        yield_on_cost=(annual_total / total_cost) if total_cost > 0 else None,
        received_12m=round(received_12m, 2),
        paying_count=len(holdings_out),
        total_count=len(positions),
        months=month_buckets,
        holdings=holdings_out,
        notes=notes,
    )
