"""Which SEC tag would have given Yahoo's number? A research helper for mapping fixes.

    python -m stockterminal.tagmatch [item ...]      # default: borrowings buybacks d_and_a

Reads the Yahoo comparison of the last baseline run (data/reports/quality_baseline_yahoo.csv). For every
annual number that is more than 1% off, it looks through all the company's facts for that year (standard
and company-specific tags, and ours plus one more tag) for a value within 1% of Yahoo's. Tags that explain
many companies are candidates for mapping.py; a tag that explains one company is usually a coincidence.
Writes data/reports/tagmatch.md. Changes nothing.
"""
import sys
from collections import Counter, defaultdict

import pandas as pd

from . import db
from .config import DATA_DIR

SRC = DATA_DIR / "reports" / "quality_baseline_yahoo.csv"
OUT = DATA_DIR / "reports" / "tagmatch.md"
INSTANT = {"borrowings", "cash", "total_assets", "total_equity"}
TOL = 0.01


def _close(a, b):
    return b and abs(a - b) <= TOL * abs(b)


def main(argv):
    items = argv or ["borrowings", "buybacks", "d_and_a"]
    y = pd.read_csv(SRC)
    y = y[y["item"].isin(items) & y["yahoo"].notna() & (y["yahoo"] != 0)]
    bad = y[~(y["diff_%"].abs() <= TOL * 100)]
    conn = db.connect()
    cik_of = dict(conn.execute("SELECT ticker, cik FROM companies").fetchall())
    lines = [f"# Which tag gives Yahoo's number ({pd.Timestamp.now():%Y-%m-%d %H:%M})", "",
             f"Items: {', '.join(items)}. Off by more than 1%: {len(bad)} company-years, "
             f"{bad.ticker.nunique()} companies.", ""]
    for item in items:
        b = bad[bad["item"] == item]
        single, plus, ours_src, none = Counter(), Counter(), Counter(), []
        single_cos, plus_cos = defaultdict(set), defaultdict(set)
        sign = Counter()
        for t, g in b.groupby("ticker"):
            cik = cik_of.get(t)
            if cik is None:
                continue
            facts = pd.read_sql_query(
                "SELECT tag, value, start_date, end_date FROM xbrl_facts WHERE cik=? AND unit='USD' "
                "AND taxonomy IN ('us-gaap','ext','ifrs-full')", conn, params=(cik,))
            facts["end_date"] = facts.end_date.astype(str)
            for r in g.itertuples(index=False):
                end = str(r.period_end)[:10]
                src = conn.execute("SELECT source FROM financials WHERE cik=? AND item=? AND period_type='FY' "
                                   "AND end_date=?", (cik, item, end)).fetchone()
                ours_src[src[0] if src else "(none)"] += 1
                f = facts[facts.end_date == end]
                if item not in INSTANT:
                    d = pd.to_datetime(f.end_date) - pd.to_datetime(f.start_date, errors="coerce")
                    f = f[(d.dt.days > 330) & (d.dt.days < 380)]
                f = f.groupby("tag").value.last()
                yv = abs(r.yahoo)
                if pd.notna(r.ours) and r.ours and abs(abs(r.ours) - yv) <= TOL * yv:
                    sign["sign only"] += 1
                hits = [tg for tg, v in f.items() if _close(abs(v), yv)]
                for tg in hits:
                    single[tg] += 1
                    single_cos[tg].add(t)
                if not hits and pd.notna(r.ours):
                    for tg, v in f.items():
                        if _close(abs(r.ours) + abs(v), yv):
                            plus[tg] += 1
                            plus_cos[tg].add(t)
                if not hits:
                    none.append(t)
        lines += [f"## {item}: {len(b)} company-years off, {b.ticker.nunique()} companies", "",
                  "Our source on those rows: " + ", ".join(f"{k} ({v})" for k, v in ours_src.most_common(8)), ""]
        if sign:
            lines += [f"Only the sign differs: {sign['sign only']}", ""]
        lines += ["**One tag equals Yahoo** (tag: company-years, companies)", ""]
        lines += [f"- {tg}: {n}, {len(single_cos[tg])} cos ({', '.join(sorted(single_cos[tg])[:12])})"
                  for tg, n in single.most_common(25) if len(single_cos[tg]) >= 2] or ["- none"]
        lines += ["", "**Ours + one more tag equals Yahoo**", ""]
        lines += [f"- ours + {tg}: {n}, {len(plus_cos[tg])} cos ({', '.join(sorted(plus_cos[tg])[:12])})"
                  for tg, n in plus.most_common(20) if len(plus_cos[tg]) >= 2] or ["- none"]
        nc = Counter(none)
        lines += ["", f"No tag found ({len(none)} company-years): " +
                  ", ".join(f"{t} ({n})" for t, n in nc.most_common(40)), ""]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    print(f"\nReport: {OUT}")


if __name__ == "__main__":
    main(sys.argv[1:])
