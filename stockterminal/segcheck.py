"""Segment health: does each company's revenue split actually split its revenue?

    python -m stockterminal.segcheck              # report on what is stored now
    python -m stockterminal.segcheck --compare    # also recalculate every company's segments in memory with
                                                  # the current code and list what would change
                                                  # (the database is not changed)
    python -m stockterminal.segcheck NFLX AAPL    # only these companies

Per company and split (products, business segments, regions), latest fiscal year:
  * adds up   - the drawn members add up to total revenue (within 0.5%)
  * partial   - they cover less than the total (e.g. only "United States")
  * too much  - more than the total (overlapping cuts)
  * single    - one member that is the total itself ("Reportable segment")
Writes data/reports/segments_check.md (+ segments_check.csv with every company and split).
"""
import argparse
import sys
from datetime import datetime

import pandas as pd

from . import db, segments
from .config import DATA_DIR

REPORT = DATA_DIR / "reports" / "segments_check.md"
COLS = ["cik", "breakdown", "member_key", "member_label", "in_partition", "item", "period_type",
        "fiscal_year", "fiscal_quarter", "calendar_quarter", "start_date", "end_date", "value",
        "original_value", "source", "method", "filed"]
ADDS_UP = 0.005


def health(seg, totals):
    """One row per company and split: the latest fiscal year that is drawn, and its status."""
    rev = seg[(seg.item == "revenue") & (seg.period_type == "FY")]
    out = []
    for (cik, bd), g in rev.groupby(["cik", "breakdown"]):
        drawn = g[g.in_partition == 1]
        if drawn.empty:
            out.append(dict(cik=cik, breakdown=bd, fiscal_year=int(g.fiscal_year.max()), members=0,
                            cover=None, remainder=False, status="not drawn", years=0))
            continue
        fy = int(drawn.fiscal_year.max())
        last = drawn[drawn.fiscal_year == fy]
        total = totals.get((cik, fy))
        s = last.value.sum()
        cover = s / total if total else None
        rem = bool((last.member_key == segments.REMAINDER_KEY).any())
        n = len(last) - rem
        if cover is None:
            st = "no total"
        elif n == 1 and not rem and abs(cover - 1) <= ADDS_UP:
            st = "single"
        elif cover > 1 + ADDS_UP:
            st = "too much"
        elif cover < 1 - ADDS_UP:
            st = "partial"
        else:
            st = "adds up (with remainder line)" if rem else "adds up"
        out.append(dict(cik=cik, breakdown=bd, fiscal_year=fy, members=n, cover=cover, remainder=rem,
                        status=st, years=int(drawn.fiscal_year.nunique())))
    return pd.DataFrame(out)


def _summary(h, name):
    if h.empty:
        return pd.DataFrame()
    t = h.groupby("status").agg(splits=("cik", "size"), companies=("cik", "nunique")).reset_index()
    t.columns = ["status", f"splits ({name})", f"companies ({name})"]
    return t


def main(argv=None):
    p = argparse.ArgumentParser(description="Check every company's segment splits against total revenue")
    p.add_argument("tickers", nargs="*")
    p.add_argument("--compare", action="store_true", help="recalculate in memory with the current code and compare")
    a = p.parse_args(argv)
    conn = db.connect()
    names = dict(conn.execute("SELECT cik, ticker FROM companies").fetchall())
    if a.tickers:
        want = [r[0] for r in conn.execute(
            f"SELECT cik FROM companies WHERE ticker IN ({','.join('?' * len(a.tickers))})",
            [t.upper() for t in a.tickers])]
    else:
        want = [r[0] for r in conn.execute("SELECT DISTINCT cik FROM segment_facts")]
    marks = ",".join("?" * len(want)) or "NULL"
    totals = {(c, fy): v for c, fy, v in conn.execute(
        f"SELECT cik, fiscal_year, value FROM financials WHERE item='revenue' AND period_type='FY' "
        f"AND cik IN ({marks})", want)}
    old = pd.read_sql_query(f"SELECT * FROM segment_financials WHERE cik IN ({marks})", conn, params=want)
    h_old = health(old, totals)
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    t0 = datetime.now()
    lines = [f"# Segment check ({t0:%Y-%m-%d %H:%M})", ""]
    if a.compare:
        rows, failed = [], []
        for i, cik in enumerate(want, 1):
            try:
                rows += segments.standardize_segments(conn, cik, write=False)
            except Exception as e:  # noqa: BLE001 - one company must not stop the check
                failed.append(f"{names.get(cik, cik)}: {e}"[:200])
            if i % 50 == 0:
                print(f"  {i}/{len(want)}", file=sys.stderr)
        new = pd.DataFrame(rows, columns=COLS)
        h_new = health(new, totals)
        both = h_old.merge(h_new, on=["cik", "breakdown"], how="outer", suffixes=("_before", "_after"))
        both["ticker"] = both.cik.map(names)
        lines += [f"{len(want)} companies, recalculated in memory with the current code in "
                  f"{(datetime.now() - t0).seconds}s. The database was not changed.", "",
                  "## Latest year, every split", ""]
        summ = _summary(h_old, "before").merge(_summary(h_new, "after"), on="status", how="outer").fillna(0)
        lines += [summ.to_markdown(index=False), ""]
        ok = lambda h: h[h.status.str.startswith("adds up")].cik.nunique()  # noqa: E731
        lines += [f"Companies with at least one split that adds up to revenue: **{ok(h_old)} before, "
                  f"{ok(h_new)} after** (of {len(set(old.cik) | set(new.cik))} with segments).", ""]
        ch = both[(both.status_before.fillna("") != both.status_after.fillna(""))]
        for title, mask in [("Now drawn, or now adds up", ch.status_after.fillna("").str.startswith("adds up")),
                            ("No longer drawn (check these)", ch.status_after.isin(["not drawn"]) | ch.status_after.isna()),
                            ("Other changes", None)]:
            part = ch[mask] if mask is not None else ch.drop(
                ch[ch.status_after.fillna("").str.startswith("adds up") | ch.status_after.isin(["not drawn"])
                   | ch.status_after.isna()].index)
            lines += [f"## {title} ({len(part)})", ""]
            if len(part):
                lines += [part[["ticker", "breakdown", "status_before", "members_before", "cover_before",
                                "status_after", "members_after", "cover_after", "years_after"]]
                          .sort_values(["ticker", "breakdown"]).to_markdown(index=False, floatfmt=".3f"), ""]
        if failed:
            lines += ["## Failed", ""] + [f"- {f}" for f in failed] + [""]
        both.to_csv(REPORT.with_suffix(".csv"), index=False)
    else:
        h_old["ticker"] = h_old.cik.map(names)
        lines += [f"{h_old.cik.nunique()} companies with segments.", "", _summary(h_old, "now").to_markdown(index=False), ""]
        for st in ["partial", "too much", "single"]:
            part = h_old[h_old.status == st]
            lines += [f"## {st} ({len(part)})", "",
                      ", ".join(f"{t} ({b})" for t, b in zip(part.ticker, part.breakdown)) or "none", ""]
        h_old.to_csv(REPORT.with_suffix(".csv"), index=False)
    REPORT.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[:40]))
    print(f"\nReport: {REPORT}")


if __name__ == "__main__":
    main()
