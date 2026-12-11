"""Ratios, growth rates and daily valuation computed from the standardized financials.

Definitions (all computed the same way for every company):
  growth      *_yoy: vs. same period one year earlier (FY vs prior FY, quarter vs same quarter
              last year, TTM vs TTM a year ago). Like-for-like: the number as first published
              divided by the year-ago number from that same filing, so an accounting change that
              restates only some periods cannot distort it.
              *_cagr_Ny: compound annual growth over N fiscal years.
  margins     item / revenue
  returns     ROE = net income / avg equity; ROA = net income / avg assets;
              ROIC = operating income x (1 - effective tax rate) / avg invested capital,
              invested capital = total debt + equity (cash is not subtracted: for cash-rich companies
              that left almost nothing and gave ROICs of 300-1500%).
              (FY and TTM only; averages use the value one year earlier.)
  valuation   uses only financial data that was public on that date (no look-ahead).
"""
import re

import numpy as np
import pandas as pd

from . import db
from .mapping import is_broker_dealer

GROWTH_ITEMS = ["revenue", "gross_profit", "operating_income", "ebitda", "net_income",
                "eps_diluted", "operating_cf", "fcf", "dps"]
CAGR_ITEMS = ["revenue", "operating_income", "net_income", "eps_diluted", "fcf", "dps"]


def _wide(fin, ptype, col="value"):
    w = fin[fin.period_type == ptype]
    if w.empty:
        return None
    idx = ["end_date", "fiscal_year", "fiscal_quarter", "calendar_quarter"]
    w = w.assign(fiscal_quarter=w.fiscal_quarter.fillna(0))
    p = w.pivot_table(index=idx, columns="item", values=col, aggfunc="first", dropna=False)
    # dropna=False keeps items without any value, but it also makes every combination of the index columns
    # (each end date x each fiscal year x ...). Keep only the periods that exist, the same ones for value,
    # original_value and prior_year_value, so the three tables line up row for row.
    w = p[p.index.isin(pd.MultiIndex.from_frame(w[idx].drop_duplicates()))].reset_index()
    w["end"] = pd.to_datetime(w.end_date)
    return w.sort_values("end").reset_index(drop=True)


def _lag(w, years):
    """Row of `w` whose end date is ~`years` years before each row (within 20 days)."""
    left = pd.DataFrame({"target": w.end - pd.Timedelta(days=round(365.25 * years))})
    right = w.rename(columns={"end": "lag_end"}).sort_values("lag_end")
    m = pd.merge_asof(left, right, left_on="target", right_on="lag_end",
                      direction="nearest", tolerance=pd.Timedelta(days=20))
    return m


def _col(w, c):
    return w[c] if c in w else pd.Series(np.nan, index=w.index)


def _div(a, b):
    b = b.where(b != 0)
    return a / b


# Ratios left blank when their base is zero or below (see _per). Where they show "the latest value", only a
# value of the company's newest period counts, so a blank never falls back to an older number.
NEEDS_POSITIVE_BASE = ("roe", "debt_to_equity", "payout_ratio", "ffo_payout_ratio", "effective_tax_rate",
                       "capital_returned_to_fcf")


def _per(a, b):
    """a / b only where b is above zero: a share of profit, equity or cash flow means nothing when that is a
    loss or negative (a payout of -150% or a tax rate of 300% on a pre-tax loss is not a number to compare)."""
    return a / b.where(b > 0)


def compute_for(w, ptype, w_orig=None, w_prior=None, industry=None):
    g = lambda c: _col(w, c)  # noqa: E731
    lag1 = _lag(w, 1)
    l1 = lambda c: _col(lag1, c)  # noqa: E731
    out = {}

    def yoy(c):
        prev = l1(c)
        plain = _div(g(c), prev.where(prev > 0)) - 1
        if w_orig is None or w_prior is None:
            return plain
        first, comparable = _col(w_orig, c), _col(w_prior, c)
        like = _div(first, comparable.where(comparable > 0)) - 1
        return like.where(comparable.notna(), plain)

    for c in GROWTH_ITEMS:
        out[f"{c}_yoy"] = yoy(c)
    if ptype == "FY":
        for n in (3, 5, 10):
            lagn = _lag(w, n)
            for c in CAGR_ITEMS:
                a, b = g(c), _col(lagn, c)
                ok = (a > 0) & (b > 0)
                out[f"{c}_cagr_{n}y"] = ((a / b) ** (1 / n) - 1).where(ok)

    rev = g("revenue")
    for name, c in [("gross_margin", "gross_profit"), ("operating_margin", "operating_income"),
                    ("ebitda_margin", "ebitda"), ("net_margin", "net_income"), ("fcf_margin", "fcf"),
                    ("rnd_to_revenue", "rnd"), ("sbc_to_revenue", "sbc"), ("capex_to_revenue", "capex")]:
        out[name] = _div(g(c), rev)
    # gross profit, operating profit and EBITDA cannot be larger than revenue: above 100% the revenue line is
    # incomplete (a REIT's "revenue from contracts" without the rents), so the margin is left blank, not shown wrong
    for name in ("gross_margin", "operating_margin", "ebitda_margin"):
        out[name] = out[name].where(~(out[name] > 1.0))

    tax_rate = _per(g("income_tax"), g("pretax_income"))
    out["effective_tax_rate"] = tax_rate
    if ptype in ("FY", "TTM"):
        avg = lambda c: ((g(c) + l1(c)) / 2).fillna(g(c))  # noqa: E731
        # negative equity (years of buybacks: McDonald's, Starbucks) makes ROE meaningless; the latest equity
        # has to be positive too, or a year that crosses zero shows a giant ROE
        out["roe"] = _per(g("net_income"), avg("total_equity").where(g("total_equity") > 0))
        out["roa"] = _div(g("net_income"), avg("total_assets"))
        ic = g("total_debt").fillna(0) + g("total_equity")
        ic_prev = l1("total_debt").fillna(0) + l1("total_equity")
        avg_ic = ((ic + ic_prev) / 2).fillna(ic)
        t = tax_rate.clip(0, 0.5).fillna(0.21)
        out["roic"] = _div(g("operating_income") * (1 - t), avg_ic.where(avg_ic > 0))

    out["net_cash"] = g("cash_and_sti") - g("total_debt").fillna(0)
    if ptype in ("FY", "TTM"):
        out["net_debt_ebitda"] = _per(g("total_debt").fillna(0) - g("cash_and_sti"), g("ebitda"))
    out["debt_to_equity"] = _per(g("total_debt"), g("total_equity"))
    out["current_ratio"] = _div(g("total_current_assets"), g("total_current_liabilities"))
    out["fcf_per_share"] = _div(g("fcf"), g("shares_diluted"))
    out["revenue_per_share"] = _div(g("revenue"), g("shares_diluted"))
    out["book_value_per_share"] = _div(g("total_equity"), g("shares_outstanding"))
    out["payout_ratio"] = _per(g("dividends_paid").abs(), g("net_income"))
    ret = g("buybacks").fillna(0) + g("dividends_paid").fillna(0)
    out["capital_returned"] = ret.where(g("buybacks").notna() | g("dividends_paid").notna())
    out["capital_returned_to_fcf"] = _per(out["capital_returned"], g("fcf"))
    out["shares_diluted_yoy"] = yoy("shares_diluted")

    # banks (only present when the company is a bank, see mapping.BANK_MARKERS)
    if "deposits" in w:
        out["efficiency_ratio"] = _div(g("noninterest_expense"), rev)        # lower = better
        out["nii_share_of_revenue"] = _div(g("net_interest_income"), rev)
        out["loans_to_deposits"] = _div(g("loans"), g("deposits"))
        out["equity_to_assets"] = _div(g("total_equity"), g("total_assets"))
        tbv = g("total_equity") - g("goodwill").fillna(0) - g("intangibles").fillna(0)
        out["tangible_book_value_per_share"] = _div(tbv, g("shares_outstanding"))
        for c in ("net_interest_income", "noninterest_income", "pre_provision_profit"):
            out[f"{c}_yoy"] = yoy(c)
        if ptype in ("FY", "TTM"):
            avg = lambda c: ((g(c) + l1(c)) / 2).fillna(g(c))  # noqa: E731
            # net interest income / average total assets (a simple stand-in for net interest margin)
            out["nii_to_assets"] = _div(g("net_interest_income"), avg("total_assets"))
            out["provision_to_loans"] = _div(g("provision_credit_losses"), avg("loans"))
            out["rotce"] = _div(g("net_income_common").fillna(g("net_income")),
                                ((tbv + (_col(lag1, "total_equity") - _col(lag1, "goodwill").fillna(0)
                                         - _col(lag1, "intangibles").fillna(0))) / 2).fillna(tbv))
        for k in ("roic", "current_ratio", "debt_to_equity", "net_cash", "net_debt_ebitda",
                  "gross_margin", "operating_margin", "ebitda_margin"):
            # meaningless for a bank: deposits and debt are its raw material, and it has no cost of goods
            # or operating line (Citigroup showed an operating margin above 100%)
            out.pop(k, None)

    # insurers (premiums_earned is only kept for insurers, see mapping.INDUSTRY_SIC)
    if "premiums_earned" in w:
        out["loss_ratio"] = _div(g("claims_incurred"), g("premiums_earned"))   # lower = better
        out["premiums_earned_yoy"] = yoy("premiums_earned")
        out["investment_income_to_revenue"] = _div(g("net_investment_income"), rev)
        for k in ("roic", "current_ratio", "net_debt_ebitda", "gross_margin", "operating_margin", "ebitda_margin"):
            out.pop(k, None)   # no classified balance sheet, no cost of goods, float is not debt

    # broker-dealers (SIC 6211): customer cash / margin-loan swings flow through operating cash flow,
    # distorting FCF margins and FCF growth
    if industry == "broker":
        for k in ("fcf_margin", "fcf_yoy", "fcf_cagr_3y", "fcf_cagr_5y", "fcf_cagr_10y",
                  "operating_cf_yoy", "fcf_per_share", "capital_returned_to_fcf", "net_debt_ebitda"):
            out.pop(k, None)

    # REITs (ffo is only kept for REITs)
    if "ffo" in w:
        out["ffo_yoy"] = yoy("ffo")
        out["ffo_per_share_yoy"] = yoy("ffo_per_share")
        out["ffo_margin"] = _div(g("ffo"), rev)
        out["ffo_payout_ratio"] = _per(g("dividends_paid").abs(), g("ffo"))
        # a REIT pays out of FFO, not net income (depreciation makes profit small): Realty Income showed
        # a 265% payout. Its payout ratio is the FFO payout wherever FFO is known.
        out["payout_ratio"] = out["ffo_payout_ratio"].fillna(out["payout_ratio"])
    return out


# Raise when a change to how ratios are worked out must reach data made by older code (a starter pack, another
# copy): at the next start every company's ratios and valuation are recalculated once, in the background.
# 2 = the 3/5/10-year growth (CAGR) and ROE/ROA averages fix of 2026-11-16.
# 3 = operating income from the stored lines. 4 = share counts filed in millions (McDonald's), a share count of 0.
# 7 = market cap includes units exchangeable into the listed shares (Interactive Brokers, Blackstone, REIT OP units).
# 8 = P/OCF (price / operating cash flow, pocf_ttm) in valuation_daily.
# 9 = REIT net_debt_ebitda and broker-dealer (SIC 6211) FCF suppression.
METRICS_VERSION = 9


RECALC = {"done": 0, "total": 0}     # progress of recalc_if_outdated, shown in the top bar while it runs


def fill_operating_income(conn, cik):
    """Operating income for periods that have none, from the stored lines with the same formulas as
    standardize.py (mapping.py). For data made before those formulas existed (the first starter pack: J&J, Lilly,
    Exxon, ... had no operating margin) without the raw SEC data that a full recalculation needs.
    Not for insurers (no such line) and banks (interest is their business). Returns the number of rows added."""
    from .mapping import ITEMS
    from .standardize import eval_formula, industry_of
    kind = industry_of(conn, cik)
    if kind == "insurer":
        return 0
    have = {r[0] for r in conn.execute("SELECT DISTINCT item FROM financials WHERE cik=?", (cik,))}
    if "net_interest_income" in have or "premiums_earned" in have:
        return 0
    sic = str((conn.execute("SELECT sic FROM companies WHERE cik=?", (cik,)).fetchone() or [None])[0] or "")
    is_reit, is_fin = kind == "reit", sic.startswith("6")
    formulas = [f.split(":", 1)[1].strip() if f.startswith(("reit:", "nonfin:")) else f
                for f in next(i for i in ITEMS if i["key"] == "operating_income")["formulas"]
                if (is_reit or not f.startswith("reit:")) and (not is_fin or not f.startswith("nonfin:"))]
    names = {n for f in formulas for n in re.findall(r"\b([a-z][a-z0-9_]*)", f)}
    rows = conn.execute(f"""SELECT item, period_type, fiscal_year, fiscal_quarter, calendar_quarter, start_date, end_date,
                                   value, unit, filed, original_filed, accn
                            FROM financials WHERE cik=? AND item IN ({','.join('?' * (len(names) + 1))})""",
                        (cik, "operating_income", *names)).fetchall()
    periods = {}
    for r in rows:
        periods.setdefault((r[1], r[6]), {})[r[0]] = r
    add = []
    for (ptype, end), items in periods.items():
        if "operating_income" in items:
            continue

        class V:                                  # what eval_formula reads from a stored line
            def __init__(self, r):
                self.value = self.orig = r[7]
                self.filed, self.orig_filed = r[9] or "", r[10] or r[9] or ""
        vals = {k: V(r) for k, r in items.items()}
        for f in formulas:
            rec = eval_formula(f, vals)
            if rec is not None:
                base = items.get("pretax_income") or items.get("revenue") or next(iter(items.values()))
                add.append((cik, "operating_income", ptype, base[2], base[3], base[4], base[5], end, rec.value,
                            rec.value, base[8] or "USD", f, "derived", 1, base[9], base[10], base[11]))
                break
    if add:
        conn.executemany("""INSERT OR IGNORE INTO financials (cik, item, period_type, fiscal_year, fiscal_quarter,
                            calendar_quarter, start_date, end_date, value, original_value, unit, source, method,
                            is_derived, filed, original_filed, accn) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", add)
        conn.commit()
    return len(add)


def fix_share_units(conn, cik):
    """Share counts filed in millions in every filing (McDonald's: 716.4 for 716.4 million) in data made before
    standardize.py scaled them (step 1b0), repaired from the stored lines: a starter pack has no raw SEC data
    for a full recalculation. Net income / EPS is the real share count; when the stored counts are about
    1,000x or 1,000,000x below it in the annual figures, every count that far off is scaled, and EPS made from
    those counts (net income / count, millions of dollars per share) is scaled back. Returns rows changed."""
    rows = conn.execute("SELECT rowid, item, period_type, end_date, value FROM financials WHERE cik=? AND item IN "
                        "('shares_diluted','shares_basic','shares_outstanding','eps_diluted','eps_basic',"
                        "'net_income_common','net_income')", (cik,)).fetchall()
    fy = {}
    for _, item, pt, end, v in rows:
        if pt == "FY" and v is not None:
            fy.setdefault(end, {})[item] = v
    off, eps = [], []        # (factor, real count) of the years whose count is far off net income / EPS
    for vals in fy.values():
        ni = vals.get("net_income_common") or vals.get("net_income")
        e, sh = vals.get("eps_diluted"), vals.get("shares_diluted")
        if not (ni and e and sh and sh > 0 and ni / e > 0):
            continue
        eps.append(abs(e))
        f = next((f for f in (1e3, 1e6) if 0.8 <= sh / (ni / e) * f <= 1.25), None)
        if f:
            off.append((f, ni / e))
    facs = {f for f, _ in off}
    if len(off) < 2 or len(facs) != 1:
        return 0
    fac = facs.pop()
    eps.sort()
    eps_med = eps[len(eps) // 2]
    real = sorted(x for _, x in off)
    sh_med = real[len(real) // 2]
    upd, now = [], {}
    for rid, item, pt, end, v in rows:
        if v and item.startswith("shares_") and 0.2 <= abs(v) * fac / sh_med <= 5:
            v = v * fac
            upd.append((v, rid))
        now[(item, pt, end)] = v
    for rid, item, pt, end, v in rows:
        # EPS made from those counts: net income / the repaired count (a TTM EPS summed from such quarters
        # cannot simply be divided back)
        if not v or not item.startswith("eps_") or abs(v) <= 100:
            continue
        ni = now.get(("net_income_common", pt, end)) or now.get(("net_income", pt, end))
        sh = now.get(("shares_" + item[4:], pt, end))
        if ni and sh and sh > 0:
            if abs(v) > 50 * abs(ni / sh):
                upd.append((ni / sh, rid))
        elif abs(v) > 1000 and 0.05 <= abs(v) / fac / eps_med <= 20:
            upd.append((v / fac, rid))
    conn.executemany("UPDATE financials SET value=?, method='scale_fixed' WHERE rowid=?", upd)
    conn.commit()
    return len(upd)


def fix_derived_counts(conn, cik):
    """Quarterly share counts in another unit than their year, left in stored data and in a starter pack by older
    code. A quarter filed in millions (Coca-Cola 2017: 4,334 for 4,334 million) is scaled when the year's count is
    confirmed by net income / EPS; a Q4 worked out as 4 x the year's average - Q1 - Q2 - Q3 from such a mix
    (McDonald's 2021: 4 x 751.8 - 2,255,700,000 = -2.26 billion shares) is set to net income / its filed EPS
    when there is one (a merger quarter can rightly differ from Q1-Q3); without one, when it falls outside half to
    twice Q1-Q3, it is worked out again from the repaired figures, else the year's average (or Q1-Q3's). The EPS made from
    a repaired count (net income / count) and the TTM figures over it (shares: the average of 4 quarters, EPS:
    their sum) follow. Returns rows changed; a second run changes nothing."""
    rows = conn.execute("""SELECT rowid, item, period_type, fiscal_year, fiscal_quarter, end_date, value, method
                           FROM financials WHERE cik=? AND item IN ('shares_diluted','shares_basic','eps_diluted',
                           'eps_basic','net_income_common','net_income') AND period_type IN ('FY','Q','TTM')""",
                        (cik,)).fetchall()
    at = {(item, pt, fy, fq or 0): [rid, v, m, end] for rid, item, pt, fy, fq, end, v, m in rows}

    def val(*key):
        return (at.get(key) or [None, None])[1]

    def near(x, ref):
        return x is not None and 0.5 * ref <= x <= 2 * ref

    changed, upd = set(), []                    # changed: (item, fiscal year, quarter)
    for k in ("shares_diluted", "shares_basic"):
        e_item = "eps_" + k[7:]
        for fy in sorted({key[2] for key in at if key[0] == k and key[1] == "Q"}):
            year = val(k, "FY", fy, 0)
            ni = val("net_income_common", "FY", fy, 0) or val("net_income", "FY", fy, 0)
            eps = val(e_item, "FY", fy, 0)
            sure = bool(year and year > 0 and ni and eps and ni / eps > 0 and 0.8 <= year / (ni / eps) <= 1.25)
            q = {i: at.get((k, "Q", fy, i)) for i in (1, 2, 3, 4)}
            if sure:                            # a quarter in another unit than its confirmed year: scaled
                for i, r in q.items():
                    if not r or r[1] is None or r[1] <= 0 or near(r[1], year) or (i == 4 and r[2] == "fy_avg_minus_q"):
                        continue
                    f = next((f for f in (1e3, 1e6) if near(r[1] * f, year)), None)
                    if f:
                        r[1] *= f
                        upd.append((r[1], r[0]))
                        changed.add((k, fy, i))
            r4 = q[4]
            q123 = [q[i][1] if q[i] else None for i in (1, 2, 3)]
            if not r4 or r4[2] != "fy_avg_minus_q" or r4[1] is None or not year or year <= 0 \
                    or not all(x and x > 0 for x in q123):
                continue
            ref = sum(q123) / 3                 # a year of mergers or a split basis can differ: the quarters lead
            e4 = at.get((e_item, "Q", fy, 4))   # a Q4 EPS that was filed gives the real count (net income / EPS)
            ni4 = val("net_income_common", "Q", fy, 4) or val("net_income", "Q", fy, 4)
            real = ni4 / e4[1] if e4 and e4[2] == "reported" and e4[1] and abs(e4[1]) >= 0.05 and ni4 else None
            real = real if real and real > 0 else None
            if (r4[1] > 0 and real and 0.7 <= r4[1] / real <= 1.4) or (not real and near(r4[1], ref)):
                continue
            # the filed EPS's count; from the year again; else the year's average; else Q1-Q3's average
            new = real or next((x for x in (4 * year - sum(q123), year, sum(q123) / 3) if near(x, ref)), None)
            if new is None:
                continue
            r4[1] = new
            upd.append((new, r4[0]))
            changed.add((k, fy, 4))
    if not changed:
        return 0
    for k, fy, i in changed:                    # EPS that was net income / the repaired count
        e = at.get(("eps_" + k[7:], "Q", fy, i))
        ni = val("net_income_common", "Q", fy, i) or val("net_income", "Q", fy, i)
        if e and e[2] == "derived" and ni is not None:
            e[1] = ni / at[(k, "Q", fy, i)][1]
            upd.append((e[1], e[0]))
    hit = {(fy, i) for _, fy, i in changed}
    for k, avg in (("shares_diluted", True), ("shares_basic", True), ("eps_diluted", False), ("eps_basic", False)):
        qs = sorted(((v[3], key) for key, v in at.items() if key[0] == k and key[1] == "Q" and v[3]), key=lambda x: x[0])
        order = [key for _, key in qs]
        for i in range(3, len(order)):
            four = order[i - 3:i + 1]
            if not any((key[2], key[3]) in hit for key in four):
                continue
            t = at.get((k, "TTM", order[i][2], order[i][3]))
            vals = [at[key][1] for key in four]
            if not t or t[2] not in ("ttm", "scale_fixed") or any(x is None for x in vals):
                continue
            t[1] = sum(vals) / 4 if avg else sum(vals)
            upd.append((t[1], t[0]))
    conn.executemany("UPDATE financials SET value=? WHERE rowid=?", upd)
    conn.commit()
    return len(upd)


def recalc_if_outdated(say=print):
    """Ratios made by older code (stored version below METRICS_VERSION): recalculate them for every company,
    from the stored financials (no download, also works for starter-pack companies). Takes a few minutes."""
    from . import db
    conn = db.connect()
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS metrics_version (v INTEGER)")
        v = (conn.execute("SELECT MAX(v) FROM metrics_version").fetchone() or [None])[0] or 0
        if v >= METRICS_VERSION:
            return 0
        cos = conn.execute("SELECT cik, ticker FROM companies WHERE cik IS NOT NULL AND ticker IS NOT NULL").fetchall()
        if not cos:                       # empty database: nothing old to fix
            conn.execute("DELETE FROM metrics_version")
            conn.execute("INSERT INTO metrics_version VALUES (?)", (METRICS_VERSION,))
            conn.commit()
            return 0
        say(f"Ratios made by an older version: recalculating {len(cos)} companies")
        n = 0
        RECALC.update(done=0, total=len(cos))
        for cik, t in cos:
            RECALC["done"] += 1
            try:
                if v < 3:
                    fill_operating_income(conn, cik)
                if v < 4:
                    fix_share_units(conn, cik)
                if v < 6:
                    fix_derived_counts(conn, cik)
                if v < 9:
                    compute_metrics(conn, cik)
                compute_valuation(conn, cik, t)
                n += 1
            except Exception as e:  # noqa: BLE001 - one company must not stop the rest
                db.log(conn, t, "metrics_upgrade", "error", None, str(e)[:300])
        conn.execute("DELETE FROM metrics_version")
        conn.execute("INSERT INTO metrics_version VALUES (?)", (METRICS_VERSION,))
        conn.commit()
        db.log(conn, None, "metrics_upgrade", "ok", n, f"ratios recalculated (version {METRICS_VERSION})")
        return n
    finally:
        RECALC.update(done=0, total=0)
        conn.close()


def compute_metrics(conn, cik):
    fin = pd.read_sql_query("SELECT * FROM financials WHERE cik=?", conn, params=(cik,))
    co = conn.execute("SELECT sic, industry FROM companies WHERE cik=?", (cik,)).fetchone()
    ind = "broker" if co and is_broker_dealer(co[0], co[1]) else None
    rows = []
    for ptype in ("FY", "Q", "TTM"):
        w = _wide(fin, ptype)
        if w is None:
            continue
        w_orig = _wide(fin, ptype, "original_value")
        w_prior = (_wide(fin, ptype, "prior_year_value")
                   if "prior_year_value" in fin and fin.prior_year_value.notna().any() else None)
        for name, s in compute_for(w, ptype, w_orig, w_prior, industry=ind).items():
            s = s.replace([np.inf, -np.inf], np.nan)
            for i in s.dropna().index:
                fq = int(w.fiscal_quarter[i]) or None
                rows.append((cik, name, ptype, int(w.fiscal_year[i]), fq,
                             w.calendar_quarter[i], w.end_date[i], float(s[i])))
    conn.execute("DELETE FROM metrics WHERE cik=?", (cik,))
    conn.executemany("INSERT INTO metrics VALUES (?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    return len(rows)


# --------------------------------------------------------------------------- daily valuation
def _asof_series(fin, item, ptypes, dates, with_end=False):
    """For each date: value of `item` from the latest period that was already public."""
    r = fin[(fin.item == item) & fin.period_type.isin(ptypes)].copy()
    if r.empty:
        empty = pd.Series(np.nan, index=dates.index)
        return (empty, pd.Series(pd.NaT, index=dates.index)) if with_end else empty
    r["end"] = pd.to_datetime(r.end_date)
    r["avail"] = pd.to_datetime(r.original_filed)
    # per end date take the version that was public first (e.g. the annual EPS is known on the
    # day of the 10-K, while a separately reported Q4 EPS, needed for TTM, may only appear a year
    # later); TTM before FY when both became public on the same day
    r["pri"] = r.period_type.map({p: n for n, p in enumerate(ptypes)})
    r = r.sort_values(["end", "avail", "pri"]).drop_duplicates("end")
    r = r.sort_values(["avail", "end"])
    r = r[r.end >= r.end.cummax()]          # only rows that move the clock forward
    m = pd.merge_asof(pd.DataFrame({"date": dates}), r[["avail", "value", "end"]],
                      left_on="date", right_on="avail")
    # never carry a number forward for more than ~15 months after its period ended: if a company
    # stops tagging an item, a stale value would silently drive ratios (e.g. P/B on 5-year-old equity)
    fresh = (m.date - m.end) <= pd.Timedelta(days=460)
    if with_end:
        return m.value.where(fresh), m.end.where(fresh)
    return m.value.where(fresh)


def _trailing_dividends(div, dates):
    """Dividends per share paid over the last 12 months, for each date.

    Counted from the most recent payment backwards (350 days), not from today: a plain 365-day
    window catches 3 or 5 quarterly payments whenever a payment date shifts by a few days, which
    makes the yield jump. No payment for 400 days = dividend stopped = 0.
    """
    div = div.assign(date=pd.to_datetime(div.date)).sort_values("date").reset_index(drop=True)
    ex = div.date.values
    amt = div.amount.values
    lo = np.searchsorted(ex, ex - np.timedelta64(350, "D"), side="right")
    csum = np.concatenate([[0.0], np.cumsum(amt)])
    trailing = csum[np.arange(len(ex)) + 1] - csum[lo]            # per payment: sum of last 12 months
    i = np.searchsorted(ex, dates.values, side="right") - 1         # latest payment on/before each date
    out = np.where(i >= 0, trailing[np.clip(i, 0, None)], 0.0)
    stale = (i >= 0) & ((dates.values - ex[np.clip(i, 0, None)]) > np.timedelta64(400, "D"))
    return pd.Series(np.where(stale, 0.0, out), index=dates.index)


STALE_DAYS = 135     # a share count whose period ended longer ago than this is out of date


def _yahoo_fallback(conn, cik, ticker, d, shares, count_end):
    """Yahoo's share count (market cap / price of the daily Yahoo snapshot) for the days that have a
    snapshot, when ours is out of date: a merger or share issue after the latest filing (Kimberly-Clark,
    Waters, Skyworks in Nov 2026). Used when our count is older than STALE_DAYS, or when Yahoo is more than
    25% off for a company with one share class (with several classes sources count differently, so ours
    stays). Older days keep the SEC numbers. Returns (shares, source) with source 'yahoo' or None."""
    src = pd.Series([None] * len(d), index=d.index, dtype=object)
    ys = pd.read_sql_query(
        "SELECT snapshot_date, field, value FROM analyst_estimates WHERE ticker=? AND section='summary' "
        "AND field IN ('marketCap','currentPrice')", conn, params=(ticker,))
    if ys.empty:
        return shares, src
    ys = ys.pivot_table(index="snapshot_date", columns="field", values="value")
    if not {"marketCap", "currentPrice"} <= set(ys.columns):
        return shares, src
    ys = (ys.marketCap / ys.currentPrice).dropna().rename("y").reset_index()
    ys["date"] = pd.to_datetime(ys.snapshot_date)
    # a snapshot from before a stock split has the old share count: put it on today's basis
    for sd, ratio in conn.execute("SELECT date, ratio FROM splits WHERE ticker=? AND ratio > 0", (ticker,)):
        ys.loc[ys.date < pd.Timestamp(sd), "y"] *= ratio
    m = pd.merge_asof(pd.DataFrame({"date": d}), ys[["date", "y"]].sort_values("date"), on="date",
                      direction="nearest", tolerance=pd.Timedelta(days=4))
    y = m.y
    r = y / shares
    several = (conn.execute("SELECT COUNT(DISTINCT tag) FROM xbrl_facts WHERE cik=? AND taxonomy='class' "
                            "AND tag LIKE 'EntityCommonStockSharesOutstanding|%'", (cik,)).fetchone() or [0])[0] >= 2
    stale = (d - count_end).dt.days > STALE_DAYS
    use = y.notna() & (shares.isna() | ((r >= 0.1) & (r <= 10))) & (
        (stale & ((r - 1).abs() > 0.02)) | (not several and ((r - 1).abs() > 0.25)) | shares.isna())
    src[use] = "yahoo"
    return shares.where(~use, y), src


def _exchangeable_units(conn, ticker, d, shares, src):
    """Units that can be swapped one for one into the listed shares but are not listed themselves: the
    holding-company units of an "Up-C" (Interactive Brokers' IBG Holdings: 3/4 of the company, Blackstone
    Holdings, Charter Holdings), a REIT's operating-partnership units (UDR, BXP, American Homes) and
    convertible share classes (Erie's class B = 2,400 class A). Market cap, P/S, EV/EBITDA and FCF yield
    are for the whole company, so its value counts them too, as Yahoo and the company's own reports do.
    The SEC data has no reliable count of them (the tags stop for years), so the factor comes from Yahoo's
    snapshot: its full count (market cap / price) over its count of listed shares. Used only while Yahoo's
    listed count is ours (within 3%), so a different class count (Fox, Airbnb) never gets multiplied.
    Days before the first snapshot use the first factor. Returns (shares, factor series or None)."""
    ys = pd.read_sql_query(
        "SELECT snapshot_date, field, value FROM analyst_estimates WHERE ticker=? AND section='summary' "
        "AND field IN ('marketCap','currentPrice','sharesOutstanding')", conn, params=(ticker,))
    if ys.empty:
        return shares, None
    ys = ys.pivot_table(index="snapshot_date", columns="field", values="value")
    if not {"marketCap", "currentPrice", "sharesOutstanding"} <= set(ys.columns):
        return shares, None
    ys = ys.dropna()
    ys = ys[(ys.currentPrice > 0) & (ys.sharesOutstanding > 0)]
    if ys.empty:
        return shares, None
    ys = pd.DataFrame({"date": pd.to_datetime(ys.index), "listed": ys.sharesOutstanding.values,
                       "f": (ys.marketCap / ys.currentPrice / ys.sharesOutstanding).values}).sort_values("date")
    ours = pd.merge_asof(ys[["date"]], pd.DataFrame({"date": d, "s": shares.where(src.isna())}).dropna(),
                         on="date", direction="nearest", tolerance=pd.Timedelta(days=4)).s
    ok = ((ours / ys.listed - 1).abs() <= 0.03) & (ys.f >= 1.03) & (ys.f <= 6)
    if not len(ok) or not ok.iloc[-1]:
        return shares, None                  # the latest snapshot decides whether the company has such units
    good = ys[ok]
    m = pd.merge_asof(pd.DataFrame({"date": d}), good[["date", "f"]], on="date", direction="backward")
    f = m.f.fillna(good.f.iloc[0])
    f.index = d.index
    f = f.where(src.isna(), 1.0)              # a count from Yahoo itself already holds them
    return shares * f, f


FX_REFRESH_DAYS = 3      # exchange rates are downloaded again when the stored ones are older than this


def reporting_currency(fin):
    """Currency the statements are in (ASML, Novo Nordisk: EUR / DKK), from the revenue rows; USD otherwise."""
    u = fin.loc[fin.item.isin(["revenue", "net_income", "total_assets"]) & fin.unit.notna(), "unit"]
    return u.mode().iloc[0] if len(u) else "USD"


def fx_history(conn, cur, needed_until=None, offline=False):
    """Daily US dollars per 1 `cur` (Yahoo's rate, e.g. EURUSD=X, kept in pf_prices) as a Series by date.
    The stored history is topped up when it is older than FX_REFRESH_DAYS (or than `needed_until`);
    offline (recalculation) the stored rates are used. None when there are none."""
    sym = f"{cur}USD=X"
    last = conn.execute("SELECT MAX(date) FROM pf_prices WHERE symbol=?", (sym,)).fetchone()[0]
    until = pd.Timestamp(needed_until) if needed_until is not None else pd.Timestamp.today().normalize()
    if not offline and (last is None or (until - pd.Timestamp(last)).days > FX_REFRESH_DAYS):
        try:
            from .pf_history import _download
            rows = _download(sym, "2000-01-01")
            conn.executemany("INSERT OR REPLACE INTO pf_prices VALUES (?,?,?,?,?)", [(sym, *r) for r in rows])
            conn.commit()
        except Exception as e:  # noqa: BLE001 - offline: use what is stored
            db.log(conn, None, "yahoo_fx", "error", None, f"{sym}: {e}"[:300])
    fx = pd.read_sql_query("SELECT date, close FROM pf_prices WHERE symbol=? AND close > 0 ORDER BY date",
                           conn, params=(sym,))
    if fx.empty:
        return None
    return pd.Series(fx.close.values, index=pd.to_datetime(fx.date))


def period_rate(fx, start, end):
    """US dollars per 1 unit for one period of `fx` (fx_history): the average daily rate over the period
    (at least 5 rates), else the rate on its end date (a balance-sheet date)."""
    if start is not None and not pd.isna(start):
        span = fx[(fx.index >= start) & (fx.index <= end)]
        if len(span) >= 5:
            return float(span.mean())
    before = fx[fx.index <= end]
    return float(before.iloc[-1] if len(before) else fx.iloc[0])


def fx_to_usd(conn, cur, dates, offline=False):
    """US dollars per 1 `cur` on each of `dates`; NaN without stored rates, so multiples stay empty rather
    than mixing euro earnings with a dollar price."""
    fx = fx_history(conn, cur, dates.max(), offline=offline)
    if fx is None:
        return pd.Series(np.nan, index=dates.index)
    m = pd.merge_asof(pd.DataFrame({"date": dates}), fx.rename("close").rename_axis("date").reset_index(), on="date")
    return m.close.bfill()          # days before the first stored rate: the first rate


def compute_valuation(conn, cik, ticker, write=True):
    """Daily market cap, EV and multiples into valuation_daily. write=False: nothing is stored or downloaded,
    the rows are returned as a DataFrame (mcapcheck --dry, on a read-only database)."""
    fin = pd.read_sql_query("SELECT * FROM financials WHERE cik=?", conn, params=(cik,))
    px = pd.read_sql_query("SELECT date, close FROM prices WHERE ticker=? AND close IS NOT NULL ORDER BY date",
                           conn, params=(ticker,))
    if fin.empty or px.empty:
        return 0
    px["date"] = pd.to_datetime(px.date)
    first = pd.to_datetime(fin.original_filed).min()
    px = px[px.date >= first].reset_index(drop=True)
    d = px.date

    flow = ["TTM", "FY"]
    bal = ["Q", "FY"]
    ttm = {i: _asof_series(fin, i, flow, d) for i in
           ("revenue", "net_income", "operating_cf", "fcf", "ebitda", "shares_diluted", "shares_basic", "dps")}
    # EPS is not additive, so a quarter's EPS cannot be derived from the year minus 9 months and
    # TTM EPS can lag. When net income for a later period is already public, use
    # net income to common / diluted shares for that period instead of an older EPS.
    eps, eps_end = _asof_series(fin, "eps_diluted", flow, d, with_end=True)
    nic, nic_end = _asof_series(fin, "net_income_common", flow, d, with_end=True)
    sh_d = _asof_series(fin, "shares_diluted", flow, d)
    newer = nic.notna() & sh_d.notna() & (sh_d > 0) & (eps.isna() | (nic_end > eps_end))
    ttm["eps_diluted"] = eps.where(~newer, nic / sh_d)
    ffo_ps = _asof_series(fin, "ffo_per_share", flow, d)
    b = {i: _asof_series(fin, i, bal, d) for i in
         ("shares_outstanding", "total_debt", "cash_and_sti", "noncontrolling_interest", "total_equity")}

    cur = reporting_currency(fin)
    if cur != "USD":
        # statements still in another currency (standardize converts them to dollars, unless no exchange
        # rate could be downloaded): convert at each day's rate so P/E, EV etc. compare like with like
        rate = fx_to_usd(conn, cur, d, offline=not write)
        for k in ("revenue", "net_income", "operating_cf", "fcf", "ebitda", "eps_diluted", "dps"):
            ttm[k] = ttm[k] * rate
        for k in ("total_debt", "cash_and_sti", "noncontrolling_interest", "total_equity"):
            b[k] = b[k] * rate
        ffo_ps = ffo_ps * rate

    # a count of 0 is no count (Honeywell Aerospace's balance sheet lines): it made a market value of $0
    cnt = lambda s: s.where(s > 0)  # noqa: E731
    shares = cnt(b["shares_outstanding"]).fillna(cnt(ttm["shares_diluted"])).fillna(cnt(ttm["shares_basic"]))
    # a newer cover-page count (dated weeks after the balance sheet) is used once it is public: it already
    # includes a merger or share issue after the quarter. Not when it is far below the balance sheet
    # count (then it is usually one class only) or wildly off (a unit slip).
    _so, so_end = _asof_series(fin, "shares_outstanding", bal, d, with_end=True)
    sc = pd.read_sql_query("SELECT date, filed, value FROM share_counts WHERE cik=? ORDER BY filed", conn, params=(cik,))
    if len(sc):
        # only cover counts a balance sheet confirms (the latest one before it or the first one after it is
        # within 10%): some companies count something else on the cover page every quarter (PG&E includes
        # shares its own subsidiary holds, BlackRock 2x), while a real change (L3Harris after its 2019
        # merger) shows up in the next balance sheet too
        bs = fin[(fin.item == "shares_outstanding") & fin.period_type.isin(bal)].drop_duplicates("end_date")
        bs = bs.assign(end=pd.to_datetime(bs.end_date)).sort_values("end")

        def confirmed(r):
            e = pd.Timestamp(r.date)
            before, after = bs[bs.end <= e].tail(1), bs[bs.end >= e].head(1)
            return any(abs(r.value / x - 1) <= 0.10 for x in [*before.value, *after.value] if x)
        sc = sc[sc.apply(confirmed, axis=1)]
        if bs.source.fillna("").str.contains("cover page holds own shares").any():
            sc = sc.iloc[0:0]           # its cover page counts shares it owns itself (Accenture, standardize 1b1c)
    if len(sc):
        sc["end"] = pd.to_datetime(sc.date)
        sc["avail"] = pd.to_datetime(sc.filed)
        sc = sc.sort_values(["avail", "end"])
        sc = sc[sc.end >= sc.end.cummax()]
        m = pd.merge_asof(pd.DataFrame({"date": d}), sc[["avail", "value", "end"]], left_on="date", right_on="avail")
        cv = m.value.where((m.date - m.end) <= pd.Timedelta(days=460))
        r = cv / shares
        use = cv.notna() & (so_end.isna() | (m.end > so_end)) & (shares.isna() | ((r >= 0.8) & (r <= 10)))
        shares = shares.where(~use, cv)
        so_end = so_end.where(~use, m.end)
    shares, src = _yahoo_fallback(conn, cik, ticker, d, shares, so_end)
    shares, units = _exchangeable_units(conn, ticker, d, shares, src)
    mcap = px.close * shares
    # the minority interest of an Up-C / REIT is mostly those same units: with them in the market cap,
    # adding their book value as well would count them twice
    nci = b["noncontrolling_interest"].fillna(0)
    if units is not None:
        nci = nci.where(units <= 1.0, 0.0)
        src = src.where(units <= 1.0, "units")
    ev = mcap + b["total_debt"].fillna(0) - b["cash_and_sti"].fillna(0) + nci

    div = pd.read_sql_query("SELECT date, amount FROM dividends WHERE ticker=? ORDER BY date",
                            conn, params=(ticker,))
    dps_ttm = _trailing_dividends(div, d) if len(div) else ttm["dps"].fillna(0.0)

    pos = lambda s: s.where(s > 0)  # noqa: E731
    bank = (fin.item == "deposits").any()
    out = pd.DataFrame({
        "ticker": ticker, "date": d.dt.strftime("%Y-%m-%d"), "close": px.close,
        "shares_outstanding": shares, "shares_source": src, "market_cap": mcap, "enterprise_value": ev,
        "pe_ttm": px.close / pos(ttm["eps_diluted"]),
        "ps_ttm": mcap / pos(ttm["revenue"]),
        "pfcf_ttm": mcap / pos(ttm["fcf"]),
        "pocf_ttm": mcap / pos(ttm["operating_cf"]),
        "pb": mcap / pos(b["total_equity"]),
        "ev_ebitda_ttm": ev / pos(ttm["ebitda"]),
        "ev_sales_ttm": ev / pos(ttm["revenue"]),
        "earnings_yield": ttm["eps_diluted"] / px.close,
        "fcf_yield": ttm["fcf"] / mcap,
        "dividend_yield": dps_ttm / px.close,
        "p_ffo_ttm": px.close / pos(ffo_ps),
    }).replace([np.inf, -np.inf], np.nan)
    insurer = (fin.item == "premiums_earned").any()
    co = conn.execute("SELECT sic, industry FROM companies WHERE cik=?", (cik,)).fetchone()
    broker = not bank and not insurer and bool(co and is_broker_dealer(co[0], co[1]))
    if bank or insurer:
        # EV, EBITDA and cash flow multiples have no meaning for a bank; for an insurer the float
        # (premiums held until claims are paid) makes EV, EBITDA and cash flow multiples misleading
        out[["enterprise_value", "pfcf_ttm", "pocf_ttm", "ev_ebitda_ttm", "ev_sales_ttm", "fcf_yield"]] = np.nan
    elif broker:
        # customer cash and margin-loan swings flow through operating cash flow, making FCF/OCF multiples misleading
        out[["pfcf_ttm", "pocf_ttm", "fcf_yield"]] = np.nan
    out = out[out.market_cap.notna()]
    if not write:
        return out
    rows = [tuple(None if pd.isna(v) else v for v in r) for r in out.itertuples(index=False)]
    conn.execute("DELETE FROM valuation_daily WHERE ticker=?", (ticker,))
    conn.executemany(f"INSERT INTO valuation_daily ({','.join(out.columns)}) "
                     f"VALUES ({','.join('?' * len(out.columns))})", rows)
    conn.commit()
    return len(rows)
