# Stock Terminal — Antigravity Workspace Rules

This project's shared maintainer rules live in `CLAUDE.md` (single source of truth — update project-wide rules there so Claude and Antigravity stay in sync):

@[Project Rules (CLAUDE.md)](CLAUDE.md)

## Antigravity & Local Environment Notes

- **Python interpreter**: Always use the project virtualenv instead of bare `python` (on Windows, bare `python` may hit the Microsoft Store stub):
  - Windows: `.venv\Scripts\python.exe -m stockterminal.<module>`
  - macOS / Linux: `.venv/bin/python -m stockterminal.<module>`
- **Frontend (`ui/`) commands**:
  - On Windows PowerShell with restricted script execution policy, `npm` fails on `npm.ps1`; use `npm.cmd` instead (`npm.cmd run check`, `npm.cmd run build`, `npm.cmd run dev`).
  - After any change under `ui/`, rebuild `stockterminal/app/static/new/` and commit the built output together with the source. Never edit files in `stockterminal/app/static/new/` by hand.
- **Self-test before pushing**: Always run `.venv\Scripts\python.exe -m stockterminal.selftest` (or `.venv/bin/python -m stockterminal.selftest`) and confirm `All good.` before committing/pushing. Confirm `git config core.hooksPath` is `.githooks` and never use `--no-verify`.
- **Live UI preview**: Start the backend with `python -m stockterminal.app --serve` (`http://127.0.0.1:8765`), optionally paired with `npm.cmd run dev` in `ui/` for live reload. Check light mode, dark mode, and a narrow viewport before finishing UI work.
- **Public repo safety**: Never commit `data/`, `sec_contact.txt`, `.venv/`, `*.db`, `*.zip`, secrets, personal email addresses, or PC-specific paths (all checked by `selftest.py` and `.githooks/pre-push`).

## Workspace Skills (`.agents/skills/`)

Use these on-demand runbooks when the task matches:
- **`ui-change`**: Building or editing React/TypeScript/Tailwind screens in `ui/`, persisting preferences via `useSettings()`, rebuilding `stockterminal/app/static/new/`, and verifying light/dark/narrow layouts.
- **`data-rule-fix`**: Diagnosing and fixing SEC/XBRL standardization, mapping, segments, or ratios (`stmtdump`, `tagmatch`, `checkdiag`, `segcheck`, `rulecheck`) and adding offline regression checks to `selftest.py`.
- **`ship-change`**: Following the repo's `WORKING.md` claim/release flow, branch vs `master` policy, `CHANGELOG.md` updates, `.bat`/`.command` parity, and pre-push self-test verification.
