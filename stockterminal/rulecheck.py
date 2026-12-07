"""Quick check of a data-rule change (mapping.py / standardize.py) on every company, in a few minutes.

    python -m stockterminal.rulecheck save NAME      # statements of every company with the code as it is now,
                                                     # kept as NAME (e.g. on master, before the change)
    python -m stockterminal.rulecheck [NAME]         # the same with the code now, compared with NAME (default:
                                                     # the newest saved run) and with Yahoo
    python -m stockterminal.rulecheck list           # the saved runs
    options: TICKER ... (only these), --workers N (default: all CPU cores but one)

Only the statements are rebuilt, in memory, on all CPU cores at once; ratios, daily valuation, segments and
quality checks are skipped and the database is never changed (it is opened read-only). A full recalculation
(`python -m stockterminal.standardize`) is needed only once the change is merged.

Typical use for a fix on a branch: `git checkout master` -> `rulecheck save master` -> `git checkout <branch>`
-> `rulecheck master`. Yahoo's numbers come from the last baseline run (data/reports/quality_baseline_yahoo.csv,
any day; `python -m stockterminal.baseline` fetches them), so no internet is needed.

Writes data/reports/rulecheck.md (per item: numbers changed, Yahoo match before / after; company-years that
moved away from Yahoo and towards it) and rulecheck.csv (every changed number). Saved runs live in
data/snapshots/rules_NAME.csv.gz (never in git).
"""
import os
import sqlite3
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime

import pandas as pd

from .config import DATA_DIR, DB_PATH

SNAP_DIR = DATA_DIR / "snapshots"
REPORT = DATA_DIR / "reports" / "rulecheck.md"
YAHOO_CSV = DATA_DIR / "reports" / "quality_baseline_yahoo.csv"
KEY = ["ticker", "item", "period_type", "fiscal_year", "fiscal_quarter"]
TOL = 1.0          # % from Yahoo that counts as a match (same as the baseline)
MOVED = 0.5        # % change that counts as "moved"


def _ro():
    from . import db
    conn = sqlite3.connect(f"file:{DB_PATH.as_posix()}?mode=ro", uri=True, timeout=60)
    db.attach_raw(conn, readonly=True)
    return conn


def _one(args):
    """Worker: the statements of one company with the code now, as rows (no database writes)."""
    ticker, cik = args
    from . import standardize
    conn = _ro()
    try:
        rows = standardize.standardize_company(conn, cik, ticker, write=False)
    except Exception as e:  # noqa: BLE001
        return ticker, None, str(e)[:200]
    finally:
        conn.close()
    out = [(ticker, r[1], r[2], r[3], r[4] or 0, r[7], r[8], r[11]) for r in rows
           if r[2] in ("FY", "Q") and r[8] is not None]
    return ticker, out, None


def companies(tickers=None):
    conn = _ro()
    rows = conn.execute("SELECT ticker, cik FROM companies WHERE ticker IS NOT NULL ORDER BY ticker").fetchall()
    try:
        slim = {c for (c,) in conn.execute("SELECT cik FROM slim_companies")}
    except sqlite3.OperationalError:
        slim = set()
    conn.close()
    want = {t.upper() for t in tickers or ()}
    return [(t, c) for t, c in rows if c not in slim and (not want or t in want)]


def run(tickers=None, workers=None):
    """Every company's FY and quarter numbers with the code now: DataFrame (ticker, item, period_type,
    fiscal_year, fiscal_quarter, end_date, value, source)."""
    cos = companies(tickers)
    workers = workers or max(1, (os.cpu_count() or 2) - 1)
    t0, parts, failed = time.time(), [], []
    print(f"Rebuilding the statements of {len(cos)} companies in memory on {workers} cores ...", flush=True)
    with ProcessPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(_one, c) for c in cos]
        for i, f in enumerate(as_completed(futs), 1):
            t, rows, err = f.result()
            if err:
                failed.append((t, err))
            else:
                parts.extend(rows)
            if i % 50 == 0 or i == len(futs):
                print(f"  {i}/{len(futs)} ({time.time() - t0:.0f}s)", flush=True)
    df = pd.DataFrame(parts, columns=[*KEY, "end_date", "value", "source"])
    return df, failed


def _snap(name):
    return SNAP_DIR / f"rules_{name}.csv.gz"


def save(name, tickers=None, workers=None):
    df, failed = run(tickers, workers)
    SNAP_DIR.mkdir(parents=True, exist_ok=True)
    df.to_csv(_snap(name), index=False)
    print(f"Saved {len(df):,} numbers of {df.ticker.nunique()} companies as '{name}'"
          + (f" ({len(failed)} failed)" if failed else ""))


def saved():
    return sorted(SNAP_DIR.glob("rules_*.csv.gz"), key=lambda p: p.stat().st_mtime)


def _yahoo_match(df, yahoo):
    """Our FY numbers next to Yahoo's (period ends within 7 days): ticker, item, period_end, ours, yahoo, diff_%."""
    fy = df[df.period_type == "FY"][["ticker", "item", "end_date", "value"]].copy()
    fy["end"] = pd.to_datetime(fy.end_date)
    y = yahoo[["ticker", "item", "period_end", "yahoo"]].copy()
    y["end"] = pd.to_datetime(y.period_end)
    m = y.merge(fy, on=["ticker", "item"], how="inner", suffixes=("", "_o"))
    m = m[(m.end_o - m.end).abs() <= pd.Timedelta(days=7)]
    m = m.sort_values("end_o").drop_duplicates(["ticker", "item", "period_end"])
    # a Yahoo year we have no number for stays in, as "we have none" (also when we have other years)
    m = y.drop(columns="end").merge(m[["ticker", "item", "period_end", "value"]],
                                    on=["ticker", "item", "period_end"], how="left")
    m["diff_%"] = (m.value - m.yahoo) / m.yahoo.abs() * 100
    return m.rename(columns={"value": "ours"})[["ticker", "item", "period_end", "ours", "yahoo", "diff_%"]]


def compare(name=None, tickers=None, workers=None):
    snaps = saved()
    path = _snap(name) if name else (snaps[-1] if snaps else None)
    if not path or not path.exists():
        print("No saved run to compare with: run `python -m stockterminal.rulecheck save NAME` first "
              "(e.g. on master, before the change).")
        return
    before = pd.read_csv(path)
    after, failed = run(tickers, workers)
    if tickers:
        before = before[before.ticker.isin(after.ticker.unique())]
    m = before.merge(after, on=KEY, how="outer", suffixes=("_before", "_after"))
    b, a = m.value_before, m.value_after
    m["change_%"] = (a - b) / b.abs() * 100
    m["what"] = ["new" if pd.isna(x) else "gone" if pd.isna(y) else
                 "moved" if (abs(y - x) > abs(x) * MOVED / 100 if x else y != 0) else ""
                 for x, y in zip(b, a)]
    changed = m[m.what != ""].copy()

    out = [f"# Rule check: code now vs '{path.name[6:-7]}' ({datetime.now():%Y-%m-%d %H:%M})", "",
           f"{after.ticker.nunique()} companies rebuilt in memory (database not changed)."
           + (f" {len(failed)} failed: " + ", ".join(t for t, _ in failed[:30]) if failed else ""), "",
           f"**{changed.ticker.nunique()} companies changed; {(changed.what == 'moved').sum():,} numbers moved more "
           f"than {MOVED}%, {(changed.what == 'new').sum():,} new, {(changed.what == 'gone').sum():,} gone.**", ""]
    if len(changed):
        g = changed.groupby("item").agg(moved=("what", lambda s: (s == "moved").sum()),
                                        new=("what", lambda s: (s == "new").sum()),
                                        gone=("what", lambda s: (s == "gone").sum()),
                                        companies=("ticker", "nunique")).sort_values("companies", ascending=False)
        out += ["| item | moved | new | gone | companies |", "|---|---|---|---|---|"]
        out += [f"| {i} | {r.moved} | {r.new} | {r.gone} | {r.companies} |" for i, r in g.iterrows()]
        out.append("")

    if YAHOO_CSV.exists():
        yahoo = pd.read_csv(YAHOO_CSV)
        yb, ya = _yahoo_match(before, yahoo), _yahoo_match(after, yahoo)
        y = yb.merge(ya, on=["ticker", "item", "period_end", "yahoo"], suffixes=("_before", "_after"))
        y["ok_before"] = y["diff_%_before"].abs() <= TOL
        y["ok_after"] = y["diff_%_after"].abs() <= TOL
        s = y.groupby("item").agg(n=("yahoo", "size"), before=("ok_before", "sum"), after=("ok_after", "sum"),
                                  none_before=("ours_before", lambda v: v.isna().sum()),
                                  none_after=("ours_after", lambda v: v.isna().sum()))
        s = s[(s.before != s.after) | (s.none_before != s.none_after)]
        tot_b, tot_a = y.ok_before.sum(), y.ok_after.sum()
        n_b, n_a = y.ours_before.notna().sum(), y.ours_after.notna().sum()   # same base as the baseline report
        out += [f"## Against Yahoo (last {len(y):,} yearly numbers, {YAHOO_CSV.name})", "",
                f"**Within {TOL}% of Yahoo: {tot_b:,} of {n_b:,} -> {tot_a:,} of {n_a:,} ({100 * tot_b / max(n_b, 1):.1f}% -> "
                f"{100 * tot_a / max(n_a, 1):.1f}%); we have none for {len(y) - n_b:,} -> {len(y) - n_a:,}.** "
                f"Items that changed (% of all Yahoo numbers):", "",
                "| item | compared | match before | match after | % before | % after | none before | none after |",
                "|---|---|---|---|---|---|---|---|"]
        out += [f"| {i} | {r.n} | {r.before} | {r.after} | {100 * r.before / r.n:.1f} | {100 * r.after / r.n:.1f} "
                f"| {r.none_before} | {r.none_after} |" for i, r in s.iterrows()]
        db_ = y["diff_%_before"].abs().fillna(1e9)
        da_ = y["diff_%_after"].abs().fillna(1e9)
        worse = y[(da_ > db_ + 0.5) & (da_ > TOL)].copy()
        better = y[(da_ + 0.5 < db_) & (db_ > TOL)]
        fmt = lambda v: "-" if pd.isna(v) else f"{v / 1e6:,.0f}"  # noqa: E731
        out += ["", f"### Further from Yahoo: {len(worse)} company-years (closer: {len(better)})", ""]
        if len(worse):
            src = after.set_index(["ticker", "item", "end_date"]).source if len(after) else None
            out += ["| ticker | item | year end | before | after | Yahoo | source now |", "|---|---|---|---|---|---|---|"]
            for _, r in worse.sort_values(["item", "ticker", "period_end"]).iterrows():
                sn = ""
                if src is not None:
                    hit = after[(after.ticker == r.ticker) & (after.item == r["item"]) & (after.period_type == "FY")
                                & ((pd.to_datetime(after.end_date) - pd.Timestamp(r.period_end)).abs()
                                   <= pd.Timedelta(days=7))]
                    sn = hit.source.iloc[0] if len(hit) else ""
                out.append(f"| {r.ticker} | {r['item']} | {r.period_end} | {fmt(r.ours_before)} | {fmt(r.ours_after)} "
                           f"| {fmt(r.yahoo)} | {sn} |")
    else:
        out += ["_No Yahoo numbers yet: run `python -m stockterminal.baseline` once to fetch them._"]

    if len(changed):
        big = changed.assign(a=changed["change_%"].abs().fillna(1e9)).sort_values("a", ascending=False)
        out += ["", "## Biggest moves per item ($ millions; shares and per-share as is)", ""]
        for item, g in big.groupby("item", sort=False):
            lines = [f"{r.ticker} {r.period_type} {r.fiscal_year}{'' if r.period_type == 'FY' else ' Q' + str(r.fiscal_quarter)}: "
                     f"{_m(r.value_before, item)} -> {_m(r.value_after, item)}" for _, r in g.head(10).iterrows()]
            out.append(f"- **{item}**: " + "; ".join(lines))
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text("\n".join(out) + "\n", encoding="utf-8")
    changed.drop(columns=["a"], errors="ignore").to_csv(REPORT.with_suffix(".csv"), index=False)
    print("\n".join(out[:12]))
    print(f"\nReport: {REPORT}")


def _m(v, item):
    if pd.isna(v):
        return "-"
    if item.startswith(("eps", "dps", "shares")):
        return f"{v:,.2f}" if abs(v) < 1e4 else f"{v / 1e6:,.1f}M"
    return f"{v / 1e6:,.0f}"


def main(argv):
    workers = None
    if "--workers" in argv:
        i = argv.index("--workers")
        workers = int(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    if argv[:1] == ["list"]:
        for p in saved():
            print(f"{p.name[6:-7]}  ({datetime.fromtimestamp(p.stat().st_mtime):%Y-%m-%d %H:%M})")
        return
    if argv[:1] == ["save"]:
        if len(argv) < 2:
            print("usage: python -m stockterminal.rulecheck save NAME [TICKER ...]")
            return
        save(argv[1], argv[2:] or None, workers)
        return
    names = {p.name[6:-7] for p in saved()}
    name = argv[0] if argv and argv[0] in names else None
    tickers = argv[1:] if name else argv
    compare(name, tickers or None, workers)


if __name__ == "__main__":
    main(sys.argv[1:])
