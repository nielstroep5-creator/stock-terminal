"""Which SEC tag would have given Yahoo's number? A research helper for mapping fixes.

    python -m stockterminal.tagmatch [item ...]      # default: borrowings buybacks d_and_a
    python -m stockterminal.tagmatch --costs           # gross profit we lack or that is off: the cost tag(s) that
                                                       # give Yahoo's cost of revenue (revenue - gross profit)
    python -m stockterminal.tagmatch --rows borrowings   # per company (latest mismatched year): ours, Yahoo and
                                                         # every debt tag of that year, in $ millions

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


DEBT_TAGS = ["LongTermDebt", "LongTermDebtNoncurrent", "LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings",
             "CommercialPaper", "DebtLongtermAndShorttermCombinedAmount", "DebtInstrumentCarryingAmount",
             "LongTermDebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities",
             "DebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligationsCurrent", "FinanceLeaseLiability",
             "SeniorNotes", "NotesPayable", "SecuredDebt", "UnsecuredDebt", "UnsecuredLongTermDebt", "OtherBorrowings",
             "LinesOfCreditCurrent", "LongTermLineOfCredit", "ConvertibleNotesPayable", "OperatingLeaseLiability"]
ROW_TAGS = {"borrowings": DEBT_TAGS,
            "buybacks": ["PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity",
                         "PaymentsRelatedToTaxWithholdingForShareBasedCompensation",
                         "PaymentsForRepurchaseOfPreferredStockAndPreferenceStock", "TreasuryStockValueAcquiredCostMethod"],
            "capex": None,
            "cash": ["CashAndCashEquivalentsAtCarryingValue", "Cash", "CashAndDueFromBanks", "InterestBearingDepositsInBanks",
                     "InterestBearingDepositsInBanksAndOtherFinancialInstitutions", "CashAndCashEquivalentsFairValueDisclosure",
                     "FederalFundsSold", "FederalFundsSoldAndSecuritiesPurchasedUnderAgreementsToResell",
                     "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "RestrictedCash",
                     "CashAndSecuritiesSegregatedUnderFederalAndOtherRegulations", "TimeDepositsAtCarryingValue",
                     "DepositsWithOtherBanks", "InterestBearingDepositsInBanksAndOtherFinancialInstitutionsAtCarryingValue"],
            "dividends_paid": ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock",
                               "PaymentsOfDividendsPreferredStockAndPreferenceStock", "PaymentsOfDividendsMinorityInterest",
                               "DividendsCommonStockCash", "DividendsPreferredStockCash", "DividendsCash", "Dividends",
                               "PaymentsOfOrdinaryDividends", "PaymentsOfDistributionsToAffiliates",
                               "DistributionMadeToLimitedPartnerCashDistributionsPaid"],          # every investing payment line of that year (see rows())
            "operating_income": ["OperatingIncomeLoss", "Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                                 "CostsAndExpenses", "OperatingExpenses", "OperatingCostsAndExpenses", "GrossProfit",
                                 "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
                                 "InterestExpense", "InterestExpenseNonoperating", "NonoperatingIncomeExpense",
                                 "OtherNonoperatingIncomeExpense", "RestructuringCharges", "GoodwillImpairmentLoss",
                                 "AssetImpairmentCharges", "ResearchAndDevelopmentInProcess",
                                 "IncomeLossFromEquityMethodInvestments", "GainLossOnSaleOfPropertyPlantEquipment",
                                 "OtherOperatingIncomeExpenseNet", "SellingGeneralAndAdministrativeExpense"],
            "d_and_a": ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization",
                        "DepreciationAmortizationAndAccretionNet", "Depreciation", "AmortizationOfIntangibleAssets",
                        "OtherDepreciationAndAmortization", "OperatingLeaseRightOfUseAssetAmortizationExpense"]}


def rows(item):
    """One line per company: its latest mismatched year with ours, Yahoo, our source and the related tags."""
    y = pd.read_csv(SRC)
    y = y[(y["item"] == item) & y["yahoo"].notna() & (y["yahoo"] != 0)]
    bad = y[~(y["diff_%"].abs() <= TOL * 100)].sort_values("period_end").groupby("ticker").tail(1)
    conn = db.connect()
    cik_of = dict(conn.execute("SELECT ticker, cik FROM companies").fetchall())
    tags = ROW_TAGS[item]
    m = lambda v: "-" if v is None or pd.isna(v) else f"{v / 1e6:,.0f}"  # noqa: E731
    out = [f"# {item}: one line per company, latest year off by more than 1% ($ millions)", "",
           "ticker | year end | ours | Yahoo | our source | tags that year (* = within 1% of Yahoo)", ""]
    for r in bad.sort_values("ticker").itertuples(index=False):
        cik = cik_of.get(r.ticker)
        end = str(r.period_end)[:10]
        src = conn.execute("SELECT source FROM financials WHERE cik=? AND item=? AND period_type='FY' AND end_date=?",
                           (cik, item, end)).fetchone()
        if tags is None:       # capex / fcf: every investing payment line and the company's own lines
            q = ("SELECT CASE WHEN taxonomy='us-gaap' THEN tag ELSE taxonomy || ':' || tag END AS tag, value, start_date "
                 "FROM xbrl_facts WHERE cik=? AND unit='USD' AND end_date=? AND value > 0 AND "
                 "((taxonomy='us-gaap' AND (tag LIKE 'PaymentsTo%' OR tag LIKE 'PaymentsFor%' "
                 "OR tag LIKE 'NetCashProvidedByUsedInInvesting%')) OR taxonomy='ext')")
            f = pd.read_sql_query(q, conn, params=[cik, end])
        else:
            q = (f"SELECT tag, value, start_date FROM xbrl_facts WHERE cik=? AND unit='USD' AND end_date=? "
                 f"AND tag IN ({','.join('?' * len(tags))})")
            f = pd.read_sql_query(q, conn, params=[cik, end, *tags])
            if item == "operating_income":     # and the company's own income-statement lines
                own = pd.read_sql_query("SELECT 'ext:' || tag AS tag, value, start_date FROM xbrl_facts WHERE cik=? "
                                        "AND unit='USD' AND end_date=? AND taxonomy='ext'", conn, params=[cik, end])
                f = pd.concat([f, own])
        if item not in INSTANT:
            d = pd.to_datetime(end) - pd.to_datetime(f.start_date, errors="coerce")
            f = f[(d.dt.days > 330) & (d.dt.days < 380)]
        vals = f.groupby("tag").value.last()
        if tags is None:
            vals = vals.sort_values(ascending=False).head(15)
        elif item == "operating_income":
            own = vals[vals.index.str.startswith("ext:")]
            vals = pd.concat([vals[~vals.index.str.startswith("ext:")], own.reindex(own.abs().sort_values(ascending=False).index).head(10)])
        yv = abs(r.yahoo)
        cells = [f"{t}={m(v)}{'*' if _close(abs(v), yv) else ''}" for t, v in vals.items()]
        out.append(f"{r.ticker} | {end} | {m(r.ours)} | {m(r.yahoo)} | {src[0] if src else '(none)'} | "
                   + ", ".join(cells))
    path = DATA_DIR / "reports" / f"tagmatch_{item}.md"
    path.write_text("\n".join(out), encoding="utf-8")
    print("\n".join(out))
    print(f"\nReport: {path}")


def costs():
    """Gross profit that we lack or that is off: which cost tag(s) give Yahoo's cost of revenue (Yahoo revenue -
    Yahoo gross profit)? One tag, or two tags added. Writes data/reports/tagmatch_costs.md."""
    y = pd.read_csv(SRC)
    gp = y[(y["item"] == "gross_profit") & y["yahoo"].notna()]
    gp = gp[~(gp["diff_%"].abs() <= TOL * 100)]
    rev = y[y["item"] == "revenue"][["ticker", "period_end", "yahoo"]].rename(columns={"yahoo": "rev"})
    gp = gp.merge(rev, on=["ticker", "period_end"])
    gp["cost"] = gp.rev - gp.yahoo
    conn = db.connect()
    cik_of = dict(conn.execute("SELECT ticker, cik FROM companies").fetchall())
    m = lambda v: "-" if v is None or pd.isna(v) else f"{v / 1e6:,.0f}"  # noqa: E731
    single, pair, cos1, cos2, rows_out, none = Counter(), Counter(), defaultdict(set), defaultdict(set), [], []
    for t, g in gp.groupby("ticker"):
        cik = cik_of.get(t)
        if cik is None:
            continue
        facts = pd.read_sql_query(
            "SELECT CASE WHEN taxonomy='us-gaap' THEN tag ELSE taxonomy || ':' || tag END AS tag, value, start_date, "
            "end_date FROM xbrl_facts WHERE cik=? AND unit='USD' AND value > 0", conn, params=(cik,))
        for r in g.itertuples(index=False):
            end = str(r.period_end)[:10]
            f = facts[facts.end_date == end]
            d = pd.to_datetime(f.end_date) - pd.to_datetime(f.start_date, errors="coerce")
            f = f[(d.dt.days > 330) & (d.dt.days < 380)].groupby("tag").value.last()
            f = f[(f > 0.02 * r.rev) & (f < 1.0 * r.rev)]
            hits = [tg for tg, v in f.items() if _close(v, r.cost)]
            twos = []
            if not hits:
                vals = list(f.sort_values(ascending=False).head(60).items())
                for i, (a, va) in enumerate(vals):
                    for b, vb in vals[i + 1:]:
                        if _close(va + vb, r.cost):
                            twos.append(f"{a} + {b}")
            for tg in hits:
                single[tg] += 1
                cos1[tg].add(t)
            for tg in twos[:3]:
                pair[tg] += 1
                cos2[tg].add(t)
            if not hits and not twos:
                none.append(t)
            rows_out.append(f"{t} | {end} | {m(r.ours)} | {m(r.yahoo)} | {m(r.rev)} | {m(r.cost)} | "
                            f"{', '.join(hits) or '-'} | {'; '.join(twos[:3]) or '-'}")
    out = ["# Gross profit: which cost tags give Yahoo's cost of revenue ($ millions)", "",
           "## One tag (company-years, companies)", ""]
    out += [f"- {tg}: {n}, {len(cos1[tg])} cos ({', '.join(sorted(cos1[tg])[:15])})" for tg, n in single.most_common(40)]
    out += ["", "## Two tags added", ""]
    out += [f"- {tg}: {n}, {len(cos2[tg])} cos ({', '.join(sorted(cos2[tg])[:15])})" for tg, n in pair.most_common(40)]
    out += ["", f"## Nothing found ({len(none)} company-years): " + ", ".join(sorted(set(none))), "",
            "ticker | year end | our GP | Yahoo GP | Yahoo revenue | Yahoo cost | one tag | two tags", "--- | " * 7 + "---"]
    out += rows_out
    path = DATA_DIR / "reports" / "tagmatch_costs.md"
    path.write_text("\n".join(out), encoding="utf-8")
    print("\n".join(out[:80]))
    print(f"\nReport: {path}")


def main(argv):
    if argv[:1] == ["--costs"]:
        costs()
        return
    if argv[:1] == ["--rows"]:
        for item in argv[1:] or ["borrowings"]:
            rows(item)
        return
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
