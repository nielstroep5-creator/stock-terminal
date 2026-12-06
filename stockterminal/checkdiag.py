"""Why do the consistency checks fail? A research helper for data-rule fixes (quarters, net income, gaps).

    python -m stockterminal.checkdiag [TICKER ...] [--workers N]

Rebuilds every company's statements in memory with the code as it is now (like rulecheck: read-only database,
all CPU cores), runs the quality checks of validate.py on them and writes data/reports/checkdiag.md with:
  - net income is not pretax income minus tax: per failing year (last 8 years) the lines involved, the gap and
    every tag of that company and year whose value is the gap (within 1%); a tag table over all companies
  - the four quarters do not add up to the year: item, year, quarters, sources and methods
  - missing periods: item and periods
  - counts per check, compared with the stored numbers (the database as it is) when --stored is given
Changes nothing.
"""
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed

import pandas as pd

from .config import DATA_DIR
from .rulecheck import _ro, companies

OUT = DATA_DIR / "reports" / "checkdiag.md"
COLS = ["cik", "item", "period_type", "fiscal_year", "fiscal_quarter", "calendar_quarter", "start_date", "end_date",
        "value", "original_value", "unit", "source", "method", "is_derived", "filed", "original_filed", "accn",
        "prior_year_value"]
NI_PARTS = ["pretax_income", "income_tax", "net_income", "net_income_incl_nci", "nci_income", "discontinued_ops",
            "extraordinary_items", "equity_method_income", "real_estate_gains", "income_continuing_incl_nci"]


def _gap_tags(conn, cik, start, end, gap):
    if not gap:
        return []
    lo, hi = abs(gap) * 0.99, abs(gap) * 1.01
    rows = conn.execute(
        "SELECT DISTINCT taxonomy, tag, value FROM xbrl_facts WHERE cik=? AND start_date=? AND end_date=? "
        "AND ABS(value) BETWEEN ? AND ? AND unit LIKE 'USD%' AND unit NOT LIKE '%/shares'",
        (cik, start, end, lo, hi)).fetchall()
    return sorted({(f"{t}:{g}" if t not in ("us-gaap",) else g, v) for t, g, v in rows})[:8]


def _one(args):
    ticker, cik, stored = args
    from . import standardize, validate
    conn = _ro()
    try:
        if stored:
            fin = pd.read_sql_query("SELECT * FROM financials WHERE cik=?", conn, params=(cik,))
        else:
            fin = pd.DataFrame(standardize.standardize_company(conn, cik, ticker, write=False), columns=COLS)
        if fin.empty:
            return ticker, None, "no numbers"
        res = validate.checks(conn, cik, fin)
        bad = res[~res.ok]
        out = {"counts": bad.check.value_counts().to_dict(), "ni": [], "q": [], "gaps": []}
        w = validate.wide(fin, "FY")
        st, en = validate.wide(fin, "FY", "start_date"), validate.wide(fin, "FY", "end_date")
        last = int(fin.fiscal_year.max())
        for _, r in bad[bad.check == "NI = pretax - tax"].iterrows():
            ptype, idx = r.period.split(" ", 1)
            if ptype != "FY" or int(idx) < last - 7:
                continue
            y = int(idx)
            row = {k: (w.at[y, k] if k in w and pd.notna(w.at[y, k]) else None) for k in NI_PARTS}
            z = lambda k: row[k] or 0    # noqa: E731
            target = row["net_income_incl_nci"] if row["net_income_incl_nci"] is not None else \
                (row["net_income"] or 0) + z("nci_income")
            base = (row["pretax_income"] or 0) - (row["income_tax"] or 0) + z("discontinued_ops") + \
                z("extraordinary_items")
            gap = target - base
            s = st.at[y, "pretax_income"] if "pretax_income" in st else None
            e = en.at[y, "pretax_income"] if "pretax_income" in en else None
            out["ni"].append(dict(ticker=ticker, year=y, detail=r.detail, gap=gap,
                                  tags=_gap_tags(conn, cik, s, e, gap) if isinstance(s, str) and isinstance(e, str) else [],
                                  srcs={k: fin[(fin.period_type == "FY") & (fin.fiscal_year == y) & (fin.item == k)]
                                        .source.iloc[0] for k in ("pretax_income", "income_tax", "net_income")
                                        if ((fin.period_type == "FY") & (fin.fiscal_year == y) & (fin.item == k)).any()},
                                  **{k: v for k, v in row.items() if v is not None}))
        qw, qs, qm = validate.wide(fin, "Q"), validate.wide(fin, "Q", "source"), validate.wide(fin, "Q", "method")
        fys, fym = validate.wide(fin, "FY", "source"), validate.wide(fin, "FY", "method")
        for _, r in bad[bad.check == "Q1..Q4 = FY"].iterrows():
            _, y, k = r.period.split()
            y = int(y)
            try:
                qv = [qw.at[(y, q), k] for q in (1, 2, 3, 4)]
                qsrc = sorted({str(qs.at[(y, q), k]) for q in (1, 2, 3, 4)})
                qmet = [str(qm.at[(y, q), k]) for q in (1, 2, 3, 4)]
            except KeyError:
                continue
            out["q"].append(dict(ticker=ticker, year=y, item=k, detail=r.detail, fy=w.at[y, k], quarters=qv,
                                 fy_src=fys.at[y, k], fy_method=fym.at[y, k], q_src=qsrc, q_methods=qmet))
        for _, r in bad[bad.check == "no gaps"].iterrows():
            out["gaps"].append(dict(ticker=ticker, what=r.period, detail=r.detail))
        return ticker, out, None
    except Exception as ex:  # noqa: BLE001
        return ticker, None, str(ex)[:200]
    finally:
        conn.close()


def _m(v):
    return "-" if v is None or pd.isna(v) else f"{v / 1e6:,.0f}"


def main(argv):
    workers, stored, tickers = None, "--stored" in argv, []
    i = 0
    while i < len(argv):
        if argv[i] == "--workers":
            workers = int(argv[i + 1])
            i += 1
        elif not argv[i].startswith("--"):
            tickers.append(argv[i])
        i += 1
    import os
    cos = companies(tickers)
    workers = workers or max(1, (os.cpu_count() or 2) - 1)
    t0, res, failed = time.time(), {}, []
    print(f"Checking {len(cos)} companies ({'stored numbers' if stored else 'code now, in memory'}) "
          f"on {workers} cores ...", flush=True)
    with ProcessPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(_one, (t, c, stored)) for t, c in cos]
        for n, f in enumerate(as_completed(futs), 1):
            t, out, err = f.result()
            if err:
                failed.append((t, err))
            else:
                res[t] = out
            if n % 50 == 0 or n == len(futs):
                print(f"  {n}/{len(futs)} ({time.time() - t0:.0f}s)", flush=True)

    counts = Counter()
    for out in res.values():
        for c in out["counts"]:
            counts[c] += 1
    L = [f"# Why checks fail ({'stored numbers' if stored else 'code now'}, {len(res)} companies)", "",
         "## Companies failing each check", "", "check | companies", "--- | ---"]
    L += [f"{c} | {n}" for c, n in counts.most_common()]

    ni = [x for out in res.values() for x in out["ni"]]
    tagc = Counter(t for x in ni for t in {g for g, _ in x["tags"]})
    L += ["", f"## Net income is not pretax minus tax: {len(ni)} company-years (last 8 years)", "",
          "### Tags whose value is the gap (company-years)", "", "tag | years", "--- | ---"]
    L += [f"{t} | {n}" for t, n in tagc.most_common(40)]
    L += ["", "### Per company-year ($M; gap = net income incl. minority - (pretax - tax + discontinued + extraordinary))",
          "", "ticker | year | check | pretax | tax | NI | NI incl NCI | NCI | disc | eq.method | RE gains | cont. | gap | "
          "tags = gap | sources", "--- | " * 14 + "---"]
    for x in sorted(ni, key=lambda x: (x["ticker"], x["year"])):
        L.append(" | ".join([x["ticker"], str(x["year"]), x["detail"], _m(x.get("pretax_income")),
                             _m(x.get("income_tax")), _m(x.get("net_income")), _m(x.get("net_income_incl_nci")),
                             _m(x.get("nci_income")), _m(x.get("discontinued_ops")), _m(x.get("equity_method_income")),
                             _m(x.get("real_estate_gains")), _m(x.get("income_continuing_incl_nci")), _m(x["gap"]),
                             ", ".join(f"{g}={v / 1e6:,.0f}" for g, v in x["tags"]) or "-",
                             "; ".join(f"{k}: {v}" for k, v in x["srcs"].items())]))

    q = [x for out in res.values() for x in out["q"]]
    L += ["", f"## Quarters do not add up to the year: {len(q)} company-year-items", "",
          "### By item", "", "item | count", "--- | ---"]
    L += [f"{k} | {n}" for k, n in Counter(x["item"] for x in q).most_common()]
    L += ["", "ticker | year | item | off | FY | Q1 | Q2 | Q3 | Q4 | FY source (method) | quarter sources | quarter methods",
          "--- | " * 11 + "---"]
    for x in sorted(q, key=lambda x: (x["ticker"], x["year"], x["item"])):
        L.append(" | ".join([x["ticker"], str(x["year"]), x["item"], x["detail"], _m(x["fy"]),
                             *[_m(v) for v in x["quarters"]], f"{x['fy_src']} ({x['fy_method']})",
                             "; ".join(x["q_src"]), ",".join(x["q_methods"])]))

    g = [x for out in res.values() for x in out["gaps"]]
    L += ["", f"## Missing periods: {len(g)}", "", "ticker | what | missing", "--- | --- | ---"]
    L += [f"{x['ticker']} | {x['what']} | {x['detail']}" for x in sorted(g, key=lambda x: x["ticker"])]
    if failed:
        L += ["", "## Failed", ""] + [f"- {t}: {e}" for t, e in failed]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"Done in {time.time() - t0:.0f}s: {OUT}")
    for c, n in counts.most_common():
        print(f"  {n:4d}  {c}")


if __name__ == "__main__":
    main(sys.argv[1:])
