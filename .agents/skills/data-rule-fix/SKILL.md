---
name: data-rule-fix
description: >-
  Use this skill when investigating or fixing SEC EDGAR / XBRL financial statement
  standardization, tag mappings, segments, share counts, metrics, or data-quality
  discrepancies in stockterminal/ (mapping.py, standardize.py, metrics.py,
  segments.py, filings.py).
---

# Data-Rule Investigation & Fix Workflow

All commands below use the project virtualenv (`.venv\Scripts\python.exe` on Windows, `.venv/bin/python` on macOS/Linux). None of the diagnostic tools modify `data/terminal.db`.

## 1. Diagnose the Root Cause (Read-Only)

Pick the helper that matches the issue:

- **Inspect a company's actual 10-K / 20-F lines & XBRL tags** (writes `data/reports/stmtdump.md`):
  ```powershell
  .venv\Scripts\python.exe -m stockterminal.stmtdump TICKER [income|balance]
  ```
- **Find SEC tags that match Yahoo across mismatched companies** (writes `data/reports/tagmatch.md`):
  ```powershell
  .venv\Scripts\python.exe -m stockterminal.tagmatch [item ...]
  .venv\Scripts\python.exe -m stockterminal.tagmatch --costs
  .venv\Scripts\python.exe -m stockterminal.tagmatch --rows borrowings
  ```
- **Diagnose failing consistency checks** (net income vs pretax - tax, quarters vs year, missing periods; writes `data/reports/checkdiag.md`):
  ```powershell
  .venv\Scripts\python.exe -m stockterminal.checkdiag [TICKER ...]
  ```
- **Check segment revenue splits** (writes `data/reports/segments_check.md`):
  ```powershell
  .venv\Scripts\python.exe -m stockterminal.segcheck [TICKER ...]
  ```

## 2. Save a Baseline Before Editing

Before changing `mapping.py`, `standardize.py`, or related rules, capture the current output in memory across all loaded companies:

```powershell
.venv\Scripts\python.exe -m stockterminal.rulecheck save before
```

For segment-only changes, `segcheck --compare` compares against stored segments directly without needing a separate snapshot.

## 3. Implement a General Rule

- **No company-specific rules**: never branch on ticker, CIK, or company name in `mapping.py` or `standardize.py`. Base rules on XBRL tags, statement structure, labels, SIC industry codes, or general accounting identities.
- Keep `data/` untouched while iterating; do not run a full database recalculation yet.

## 4. Evaluate Impact Across Every Loaded Company

Run the in-memory comparison (uses all CPU cores, read-only DB, writes `data/reports/rulecheck.md` and `data/reports/rulecheck.csv`):

```powershell
.venv\Scripts\python.exe -m stockterminal.rulecheck before
```

For segment changes:

```powershell
.venv\Scripts\python.exe -m stockterminal.segcheck --compare
```

Review `data/reports/rulecheck.md` (or `segments_check.md`):
- Confirm the target companies are fixed.
- Check every company-year that moved **away** from Yahoo or introduced new consistency warnings; refine the rule if unintended regressions appear.

## 5. Add an Offline Regression Test & Verify

1. Add a focused offline test using made-up facts or an in-memory SQLite database (no internet, no reliance on local `data/terminal.db`) in `stockterminal/selftest.py` (follow existing tests such as `data_rules`, `segment_rules`, or `share_units`).
2. Run the full self-test:
   ```powershell
   .venv\Scripts\python.exe -m stockterminal.selftest
   ```
3. Add a user-facing bullet under the coming version in `CHANGELOG.md` if users will notice improved numbers.
4. Use a branch and pull request for broad data-rule changes (per `CLAUDE.md`). Only run full recalculation (`.venv\Scripts\python.exe -m stockterminal.standardize`) after the change is approved/merged.
