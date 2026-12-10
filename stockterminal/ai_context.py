"""Grounded financial context packet for AI overviews (stockterminal/ai.py).

Reads verified numbers straight from data/terminal.db (profile, price, 52W range,
valuation multiples, TTM + 5Y SEC financials, segment mix, analyst consensus,
recent earnings surprises, and cached Yahoo headlines) so the LLM only synthesizes
facts already on screen instead of guessing numbers from memory.
"""
import datetime as dt
import hashlib
import json

from .quote import yahoo_symbol


def _round(v, digits=4):
    if v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x:  # NaN
        return None
    return round(x, digits)


def _fmt_big(v):
    """Short human-readable dollar scale ($391.0B, $4.25M) for prompt clarity."""
    if v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x:
        return None
    sign = "-" if x < 0 else ""
    a = abs(x)
    if a >= 1e12:
        return f"{sign}${a / 1e12:.2f}T"
    if a >= 1e9:
        return f"{sign}${a / 1e9:.2f}B"
    if a >= 1e6:
        return f"{sign}${a / 1e6:.1f}M"
    if a >= 1e3:
        return f"{sign}${a / 1e3:.1f}K"
    return f"{sign}${a:.2f}"


def _fmt_pct(v, signed=False):
    if v is None:
        return None
    try:
        x = float(v) * 100.0
    except (TypeError, ValueError):
        return None
    if x != x:
        return None
    prefix = "+" if signed and x > 0 else ""
    return f"{prefix}{x:.1f}%"


def _fmt_mult(v):
    if v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x:
        return None
    return f"{x:.1f}x"


def _latest_by(conn, table, col, cik, period_type, names):
    ph = ",".join("?" * len(names))
    rows = conn.execute(
        f"SELECT {col}, value, end_date FROM {table} "
        f"WHERE cik=? AND period_type=? AND {col} IN ({ph}) "
        f"ORDER BY end_date DESC",
        (cik, period_type, *names),
    ).fetchall()
    out = {}
    for k, val, end_date in rows:
        if k not in out and val is not None:
            out[k] = val
    return out


def _clean_dict(d):
    return {k: v for k, v in d.items() if v is not None and v != "" and v != [] and v != {}}


def build(conn, ticker: str) -> dict:
    """Assemble {ticker, packet, prompt_text, data_hash, has_data} from `conn` (offline, DB only)."""
    t = (ticker or "").strip().upper()
    if not t:
        return {"ticker": "", "packet": {}, "prompt_text": "", "data_hash": "", "has_data": False}

    # Company profile
    row = conn.execute(
        "SELECT cik, ticker, name, exchange, sector, industry, employees, description, beta "
        "FROM companies WHERE UPPER(ticker)=? LIMIT 1",
        (t,),
    ).fetchone()
    if row:
        cols = ("cik", "ticker", "name", "exchange", "sector", "industry", "employees", "description", "beta")
        comp = dict(zip(cols, row))
    else:
        comp = {"cik": None, "ticker": t, "name": t}
    cik = comp.get("cik")

    # Prices & 52-week range
    px_rows = conn.execute(
        "SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date DESC LIMIT 2",
        (t,),
    ).fetchall()
    price_info = {}
    if px_rows:
        latest_date, latest_close = px_rows[0][0], float(px_rows[0][1])
        price_info["latest_close"] = _round(latest_close, 2)
        price_info["price_date"] = latest_date
        if len(px_rows) > 1 and px_rows[1][1]:
            price_info["day_change"] = _fmt_pct(latest_close / float(px_rows[1][1]) - 1, signed=True)
        try:
            since = (dt.date.fromisoformat(str(latest_date)[:10]) - dt.timedelta(days=365)).isoformat()
            yr = conn.execute(
                "SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL AND date >= ? ORDER BY date",
                (t, since),
            ).fetchall()
            if yr:
                closes = [float(r[1]) for r in yr]
                lo, hi = min(closes), max(closes)
                price_info["range_52w"] = f"${lo:.2f} - ${hi:.2f}"
                if hi:
                    price_info["from_52w_high"] = _fmt_pct(latest_close / hi - 1, signed=True)
                if closes[0]:
                    price_info["return_1y"] = _fmt_pct(latest_close / closes[0] - 1, signed=True)
        except ValueError:
            pass

    # Valuation multiples
    val_row = conn.execute(
        "SELECT date, market_cap, enterprise_value, pe_ttm, ps_ttm, pfcf_ttm, pocf_ttm, pb, "
        "ev_ebitda_ttm, ev_sales_ttm, fcf_yield, dividend_yield "
        "FROM valuation_daily WHERE ticker=? ORDER BY date DESC LIMIT 1",
        (t,),
    ).fetchone()
    valuation = {}
    if val_row:
        v_date, mcap, ev, pe, ps, pfcf, pocf, pb, ev_ebitda, ev_sales, fcf_y, div_y = val_row
        valuation = _clean_dict({
            "as_of": v_date,
            "market_cap": _fmt_big(mcap),
            "enterprise_value": _fmt_big(ev),
            "pe_ttm": _fmt_mult(pe),
            "ev_ebitda_ttm": _fmt_mult(ev_ebitda),
            "pfcf_ttm": _fmt_mult(pfcf),
            "pocf_ttm": _fmt_mult(pocf),
            "ps_ttm": _fmt_mult(ps),
            "pb": _fmt_mult(pb),
            "fcf_yield": _fmt_pct(fcf_y),
            "dividend_yield": _fmt_pct(div_y),
        })

    # TTM + balance sheet + 5-year annual history + segments (when SEC financials exist)
    ttm_summary = {}
    balance_summary = {}
    annual_history = []
    segments_summary = {}
    if cik:
        ttm_raw = _latest_by(
            conn, "financials", "item", cik, "TTM",
            ["revenue", "gross_profit", "operating_income", "net_income", "eps_diluted",
             "operating_cf", "fcf", "ebitda", "net_interest_income", "premiums_earned"],
        )
        met_raw = _latest_by(
            conn, "metrics", "metric", cik, "TTM",
            ["revenue_yoy", "eps_diluted_yoy", "gross_margin", "operating_margin",
             "net_margin", "fcf_margin", "roe", "roic", "debt_to_equity", "current_ratio", "loss_ratio"],
        )
        bal_raw = _latest_by(
            conn, "financials", "item", cik, "Q",
            ["cash_and_sti", "total_debt", "total_equity", "total_assets", "deposits", "loans"],
        )
        ttm_summary = _clean_dict({
            "revenue": _fmt_big(ttm_raw.get("revenue")),
            "revenue_yoy": _fmt_pct(met_raw.get("revenue_yoy"), signed=True),
            "gross_profit": _fmt_big(ttm_raw.get("gross_profit")),
            "gross_margin": _fmt_pct(met_raw.get("gross_margin")),
            "operating_income": _fmt_big(ttm_raw.get("operating_income")),
            "operating_margin": _fmt_pct(met_raw.get("operating_margin")),
            "net_income": _fmt_big(ttm_raw.get("net_income")),
            "net_margin": _fmt_pct(met_raw.get("net_margin")),
            "eps_diluted": _round(ttm_raw.get("eps_diluted"), 2),
            "eps_yoy": _fmt_pct(met_raw.get("eps_diluted_yoy"), signed=True),
            "operating_cf": _fmt_big(ttm_raw.get("operating_cf")),
            "fcf": _fmt_big(ttm_raw.get("fcf")),
            "fcf_margin": _fmt_pct(met_raw.get("fcf_margin")),
            "ebitda": _fmt_big(ttm_raw.get("ebitda")),
            "roe": _fmt_pct(met_raw.get("roe")),
            "roic": _fmt_pct(met_raw.get("roic")),
            "net_interest_income": _fmt_big(ttm_raw.get("net_interest_income")),
            "premiums_earned": _fmt_big(ttm_raw.get("premiums_earned")),
            "loss_ratio": _fmt_pct(met_raw.get("loss_ratio")),
        })
        cash = bal_raw.get("cash_and_sti")
        debt = bal_raw.get("total_debt")
        net_cash = (cash - debt) if (cash is not None and debt is not None) else None
        balance_summary = _clean_dict({
            "cash_and_short_term_investments": _fmt_big(cash),
            "total_debt": _fmt_big(debt),
            "net_cash": _fmt_big(net_cash),
            "total_equity": _fmt_big(bal_raw.get("total_equity")),
            "debt_to_equity": _round(met_raw.get("debt_to_equity"), 2),
            "current_ratio": _round(met_raw.get("current_ratio"), 2),
            "deposits": _fmt_big(bal_raw.get("deposits")),
            "loans": _fmt_big(bal_raw.get("loans")),
        })

        # 5-year annual trajectory
        fy_rows = conn.execute(
            "SELECT fiscal_year, item, value FROM financials "
            "WHERE cik=? AND period_type='FY' AND fiscal_year IS NOT NULL "
            "AND item IN ('revenue','operating_income','net_income','fcf','eps_diluted','shares_diluted') "
            "ORDER BY fiscal_year DESC",
            (cik,),
        ).fetchall()
        fy_map = {}
        for fy, item, val in fy_rows:
            if val is not None:
                fy_map.setdefault(int(fy), {})[item] = float(val)
        fy_met_rows = conn.execute(
            "SELECT fiscal_year, metric, value FROM metrics "
            "WHERE cik=? AND period_type='FY' AND fiscal_year IS NOT NULL "
            "AND metric IN ('revenue_yoy','operating_margin','fcf_margin') "
            "ORDER BY fiscal_year DESC",
            (cik,),
        ).fetchall()
        for fy, metric, val in fy_met_rows:
            if val is not None:
                fy_map.setdefault(int(fy), {})[metric] = float(val)
        for fy in sorted(fy_map.keys())[-5:]:
            d = fy_map[fy]
            annual_history.append(_clean_dict({
                "fy": fy,
                "revenue": _fmt_big(d.get("revenue")),
                "rev_yoy": _fmt_pct(d.get("revenue_yoy"), signed=True),
                "op_margin": _fmt_pct(d.get("operating_margin")),
                "net_income": _fmt_big(d.get("net_income")),
                "fcf": _fmt_big(d.get("fcf")),
                "eps": _round(d.get("eps_diluted"), 2),
                "shares_m": _round(d["shares_diluted"] / 1e6, 1) if d.get("shares_diluted") else None,
            }))

        # Latest FY revenue segments (product / business_segment / geography)
        for breakdown in ("business_segment", "product", "geography"):
            latest_fy = conn.execute(
                "SELECT MAX(fiscal_year) FROM segment_financials "
                "WHERE cik=? AND breakdown=? AND item='revenue' AND period_type='FY' AND value IS NOT NULL",
                (cik, breakdown),
            ).fetchone()
            if not latest_fy or latest_fy[0] is None:
                continue
            seg_rows = conn.execute(
                "SELECT member_label, value, in_partition FROM segment_financials "
                "WHERE cik=? AND breakdown=? AND item='revenue' AND period_type='FY' AND fiscal_year=? "
                "AND value IS NOT NULL ORDER BY value DESC",
                (cik, breakdown, latest_fy[0]),
            ).fetchall()
            part = [r for r in seg_rows if r[2] == 1] or seg_rows
            total = sum(float(r[1]) for r in part if float(r[1]) > 0)
            if total > 0:
                segments_summary[f"{breakdown}_fy{latest_fy[0]}"] = [
                    f"{r[0]}: {_fmt_big(r[1])} ({float(r[1]) / total * 100:.0f}%)"
                    for r in part[:6]
                    if r[0]
                ]

    # Analyst consensus, price targets & recent earnings surprises
    analyst = {}
    snap_row = conn.execute(
        "SELECT MAX(snapshot_date) FROM analyst_estimates WHERE ticker=?",
        (t,),
    ).fetchone()
    if snap_row and snap_row[0]:
        s_date = snap_row[0]
        ae_rows = conn.execute(
            "SELECT section, period, field, value, text FROM analyst_estimates "
            "WHERE ticker=? AND snapshot_date=?",
            (t, s_date),
        ).fetchall()
        pt = {}
        rev_est = {}
        eps_est = {}
        rec = {}
        for sec, per, fld, val, txt in ae_rows:
            v = val if val is not None else txt
            if sec == "price_target":
                pt[fld] = v
            elif sec == "revenue_estimate" and per in ("0y", "+1y") and fld in ("avg", "growth"):
                rev_est.setdefault(per, {})[fld] = v
            elif sec == "eps_estimate" and per in ("0y", "+1y") and fld in ("avg", "growth"):
                eps_est.setdefault(per, {})[fld] = v
            elif sec == "recommendations" and per == "0m":
                rec[fld] = v
        analyst = _clean_dict({
            "snapshot_date": s_date,
            "target_mean": _round(pt.get("mean"), 2),
            "target_low": _round(pt.get("low"), 2),
            "target_high": _round(pt.get("high"), 2),
            "target_upside": (
                _fmt_pct(float(pt["mean"]) / price_info["latest_close"] - 1, signed=True)
                if pt.get("mean") and price_info.get("latest_close")
                else None
            ),
            "current_fy_rev_est": _fmt_big(rev_est.get("0y", {}).get("avg")),
            "current_fy_rev_growth": _fmt_pct(rev_est.get("0y", {}).get("growth"), signed=True),
            "next_fy_rev_growth": _fmt_pct(rev_est.get("+1y", {}).get("growth"), signed=True),
            "current_fy_eps_est": _round(eps_est.get("0y", {}).get("avg"), 2),
            "next_fy_eps_est": _round(eps_est.get("+1y", {}).get("avg"), 2),
            "recommendations": _clean_dict({k: int(v) for k, v in rec.items() if isinstance(v, (int, float)) and v > 0}),
        })

    surp_rows = conn.execute(
        "SELECT quarter_end, eps_estimate, eps_actual, surprise_pct FROM earnings_surprises "
        "WHERE ticker=? ORDER BY quarter_end DESC LIMIT 4",
        (t,),
    ).fetchall()
    if surp_rows:
        analyst["recent_eps_surprises"] = [
            f"{r[0]}: actual {r[2]:.2f} vs est {r[1]:.2f} ({_fmt_pct(r[3], signed=True)})"
            if r[1] is not None and r[2] is not None and r[3] is not None
            else f"{r[0]}: actual {r[2]}"
            for r in surp_rows
            if r[2] is not None
        ]

    # Cached Yahoo Finance headlines (read-only from news_cache so context building never blocks on Yahoo)
    headlines = []
    sym = yahoo_symbol(t)
    news_row = conn.execute("SELECT data FROM news_cache WHERE symbol=? OR symbol=? LIMIT 1", (sym, t)).fetchone()
    if news_row and news_row[0]:
        try:
            items = json.loads(news_row[0])
            for it in (items or [])[:8]:
                title = (it.get("title") or "").strip()
                if not title:
                    continue
                pub = (it.get("published") or "")[:10]
                src = (it.get("source") or "").strip()
                prefix = " · ".join(x for x in (pub, src) if x)
                headlines.append(f"[{prefix}] {title}" if prefix else title)
        except ValueError:
            pass

    desc = (comp.get("description") or "").strip()
    if len(desc) > 550:
        desc = desc[:550].rsplit(" ", 1)[0] + "…"

    notes = []
    if not cik or not ttm_summary:
        notes.append("SEC standardized financials are not stored for this ticker (price/profile only); do not invent financial statement figures.")
    if not headlines:
        notes.append("No recent news headlines are cached locally.")

    packet = _clean_dict({
        "company": _clean_dict({
            "ticker": t,
            "name": comp.get("name"),
            "exchange": comp.get("exchange"),
            "sector": comp.get("sector"),
            "industry": comp.get("industry"),
            "employees": comp.get("employees"),
            "beta": _round(comp.get("beta"), 2),
            "description": desc,
        }),
        "price": price_info,
        "valuation": valuation,
        "ttm": ttm_summary,
        "balance_sheet": balance_summary,
        "annual_history": annual_history,
        "segments": segments_summary,
        "analyst": analyst,
        "recent_news": headlines,
        "data_notes": notes,
    })

    has_data = bool(price_info or ttm_summary or (row is not None))
    canonical = json.dumps(packet, sort_keys=True, ensure_ascii=False)
    data_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]
    prompt_text = json.dumps(packet, indent=2, ensure_ascii=False)
    return {
        "ticker": t,
        "packet": packet,
        "prompt_text": prompt_text,
        "data_hash": data_hash,
        "has_data": has_data,
    }
