"""Show a company's own statement, line by line, as its latest annual report (10-K / 20-F) has it.

    python -m stockterminal.stmtdump NFLX                 # cash-flow statement
    python -m stockterminal.stmtdump NFLX FANG income     # income statement (or: balance)
    python -m stockterminal.stmtdump --file tickers.txt   # many companies (one ticker per line)

Per line: the company's label, the tag behind it (own tags marked with *), and the value of the latest fiscal
year (and the year before). Use it to see which lines make up a number Yahoo shows (capex, debt, ...) when
ours differs. Reads only the cached filings in data/raw/filings (no download when the filing is cached).
Writes data/reports/stmtdump.md.
"""
import re
import sys
import xml.etree.ElementTree as ET

import pandas as pd

from . import db, filings
from .config import DATA_DIR

REPORT = DATA_DIR / "reports" / "stmtdump.md"


def _ordered_concepts(blobs, statement):
    """Concepts of one primary statement in presentation order."""
    pat = filings.STATEMENT_ROLES[statement]
    for data in blobs:
        root = ET.fromstring(data)
        for link in root.iter(filings.LINK + "presentationLink"):
            role = (link.get(filings.XLINK + "role") or "").lower()
            if re.search(pat, role) and not re.search(filings.NOT_STATEMENT, role):
                locs = {l.get(filings.XLINK + "label"): filings._qname_from_href(l.get(filings.XLINK + "href"))
                        for l in link.iter(filings.LINK + "loc")}
                arcs = [(a.get(filings.XLINK + "from"), a.get(filings.XLINK + "to"), float(a.get("order") or 0))
                        for a in link.iter(filings.LINK + "presentationArc")]
                kids = {}
                for f, t, o in arcs:
                    kids.setdefault(f, []).append((o, t))
                roots = [l for l in locs if l not in {t for _, t, _ in arcs}]
                out, seen = [], set()

                def walk(lab, depth):
                    q = locs.get(lab)
                    if q and q not in seen:
                        seen.add(q)
                        out.append((q, depth))
                    for _, t in sorted(kids.get(lab, [])):
                        walk(t, depth + 1)
                for r in roots:
                    walk(r, 0)
                return out
    return []


def dump(conn, ticker, statement="cashflow"):
    row = conn.execute("SELECT cik FROM companies WHERE ticker=?", (ticker,)).fetchone()
    if not row:
        return [f"## {ticker}", "", "not in the database", ""]
    cik = row[0]
    fil = conn.execute("SELECT accn, form, filing_date FROM filings WHERE cik=? AND form IN ('10-K','20-F','40-F','10-KT') "
                       "ORDER BY filing_date DESC LIMIT 1", (cik,)).fetchone()
    if not fil:
        return [f"## {ticker}", "", "no annual report", ""]
    accn, form, filed = fil
    acc = accn.replace("-", "")
    files = filings.filing_files(cik, acc)
    if not files:
        return [f"## {ticker}", "", f"{form} {accn}: no XBRL", ""]
    facts = filings.parse_instance(filings._cached(cik, acc, files["instance"]))
    labels = filings.parse_labels([filings._cached(cik, acc, n) for n in files["lab"]])
    order = _ordered_concepts([filings._cached(cik, acc, n) for n in files["pre"]], statement)
    plain = [f for f in facts if not f["ctx"][2] and not f["ctx"][3] and f["unit"] and f["value"] is not None]
    df = pd.DataFrame([(f["concept"], f["ctx"][0], f["ctx"][1], f["value"], f["extension"]) for f in plain],
                      columns=["q", "start", "end", "value", "ext"])
    if df.empty:
        return [f"## {ticker}", "", "no facts", ""]
    df["end"] = pd.to_datetime(df.end)
    df["start"] = pd.to_datetime(df.start, errors="coerce")
    days = (df.end - df.start).dt.days
    if statement == "balance":
        df = df[df.start.isna()]
    else:
        df = df[(days > 330) & (days < 380)]
    ends = sorted(df.end.unique())[-2:]
    out = [f"## {ticker} ({form} filed {filed}, {statement})", "",
           "| line | tag | " + " | ".join(pd.Timestamp(e).strftime("%Y-%m-%d") for e in reversed(ends)) + " |",
           "|---|---|" + "---|" * len(ends)]
    ext = {f["concept"] for f in facts if f["extension"]}
    for q, depth in order:
        vals = [df[(df.q == q) & (df.end == e)].value for e in reversed(ends)]
        if all(len(v) == 0 for v in vals) and not q.endswith(("Abstract", "LineItems", "Table", "Axis", "Member")):
            continue
        cells = ["" if len(v) == 0 else f"{v.iloc[0] / 1e6:,.0f}" for v in vals]
        lab = filings.display_label(labels, q) or q
        out.append(f"| {'&nbsp;' * 2 * depth}{lab} | {q.split(':')[-1]}{'*' if q in ext else ''} | " + " | ".join(cells) + " |")
    return out + [""]


def main(argv):
    if "--file" in argv:
        i = argv.index("--file")
        argv = argv[:i] + [t.strip() for t in open(argv[i + 1]) if t.strip()] + argv[i + 2:]
    stmt = next((a for a in argv if a in filings.STATEMENT_ROLES), "cashflow")
    tickers = [a.upper() for a in argv if a not in filings.STATEMENT_ROLES]
    conn = db.connect()
    out = [f"# Statements as filed ({stmt})", "", "Values in $ millions (company's own currency). * = company's own tag.", ""]
    for t in tickers:
        try:
            out += dump(conn, t, stmt)
        except Exception as e:  # noqa: BLE001
            out += [f"## {t}", "", f"failed: {e}", ""]
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text("\n".join(out), encoding="utf-8")
    print(f"Report: {REPORT} ({len(tickers)} companies)")


if __name__ == "__main__":
    main(sys.argv[1:])
