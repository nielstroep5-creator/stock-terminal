# Stock Terminal (Tenkra): rules for working on this project

This repository is public and open source (MIT). Niels and TvR maintain it, each with Claude or Gemini (Antigravity
reads these rules through `AGENTS.md`); others may send pull requests. Follow these rules so the app keeps working.

## Direction: cloud first (since 2026-12)
- The product is now the **website Tenkra at https://tenkra.app**: one server runs the app in cloud mode
  (`STOCKTERMINAL_MODE=cloud`) for guests and signed-in users. Build and test every feature for the website first.
- The desktop app (installer, update pop-ups, `.bat` / `.command` files, Releases) is **paused**, not deleted: Niels may
  release a standalone app again later. Keep local mode starting and working (`python -m stockterminal.app`), but
  don't spend work on desktop-only parts unless asked.
- The product name is **Tenkra** (Niels, 2026-12-12): use it in all new text people see (website, docs, release notes).
  The code, package and repo keep the name Stock Terminal (`stockterminal/`, `STOCKTERMINAL_*` settings); don't rename
  modules, paths or settings keys. Replacing the old name in existing screens is its own task.

## Stable, cloud deploys, and versioning
- `master` = live source for **tenkra.app**: the cloud server picks up changes when it pulls and restarts
  (`deploy/README.md`, section 10). So only push to `master` what may go live on the website.
- **Every cloud deploy MUST update `__version__` (`stockterminal/__init__.py`) and `CHANGELOG.md`** before pulling and
  restarting the cloud server. Add a dated `## X.Y.Z (YYYY-MM-DD)` section at the top of `CHANGELOG.md` with clear,
  user-facing bullets under `### Highlights`, `### Improved`, and/or `### Fixed` (no 2-space bullet indentation so
  `selftest.py` / `release_notes.py` parse it cleanly). Pick the version bump by the size of the changes going live:
  - **`+1.0.0` (Major — huge update, e.g. `2.0.0` → `3.0.0`):** major product milestone, full redesign, or breaking
    architectural shift. Confirm with Niels before bumping major if unsure.
  - **`+0.1.0` (Minor — decent update, e.g. `2.0.x` → `2.1.0`):** a new page, a substantial new feature, a major
    chart/analysis upgrade, or a notable set of new capabilities users clearly experience.
  - **`+0.0.1` (Patch — small update, e.g. `2.0.0` → `2.0.1`):** bug fixes, UI/visual polish (icons, crosshair,
    wording, layout tweaks), small improvements, or minor data-rule fixes.
- Desktop app Releases (git tags `vX.Y.Z`) are **paused**: never create or push a git tag for a desktop release unless
  Niels explicitly asks.
- Everything here is public: no personal data, emails, portfolios or tokens in code, commits, issues or PRs.

## Every time
1. **`git pull` before you start.** The other person may have pushed since.
2. **Always update `WORKING.md`, for every task, however small.** Don't change a part someone else has
   listed there. Before the first edit, add a line (`- name: what you are doing (files or part of the app) - since date`)
   and push it; remove it when the work is merged or abandoned. Do this on `master`, even when the work itself
   happens on a branch, because otherwise the other person cannot see it. Change only `WORKING.md` in that commit.
3. **Small steps:** when one change works, commit and push it right away. Don't collect a day of work.
4. **Run the self-test before every push:** `python -m stockterminal.selftest` (or `Run self-test.bat`).
   Don't push when it fails. GitHub runs the same test after every push and emails when it fails.
   The pre-push hook (`.githooks/pre-push`) runs it for you and blocks a failing push, or one that adds
   data files or email addresses. Make sure it is on (`git config core.hooksPath .githooks`; the start
   file sets it) and never bypass it with `--no-verify`. In a session without the packages it only warns:
   say so to the user.
   Safety net: after downloading a new version, `Start Stock Terminal.bat` runs the self-test and goes
   back to the previous version (with a message) when it fails, so a broken push never stops the app.
5. **Where work goes:** what Niels asks for reaches the website (and his test copy) only once it is on `master`.
   Small and medium work he asks for: push straight to `master` once the self-test passes, no pull request
   needed. Big or risky changes (a new page or feature, a database or data-rule change, sign-in / accounts /
   security, many files): a branch and a pull request, so he (or the other person) can look first.
6. Short, clear commit messages that say what changed for the user.

## Never
- Commit `data/` (database, settings, exports), `sec_contact.txt`, `.venv/`, zip files or any secret.
  Everyone keeps their own data folder; the self-test fails when such files are in git.
- Hardcode anything to one PC: no `C:\Users\...` paths, no one person's email or ticker list. Paths are
  relative to the app folder (`stockterminal/config.py`: `ROOT`, `DATA_DIR`).
- Start the app's own modules with `sys.executable -m ...`: use `config.module_cmd(module, ...)`, which also works in the
  installed app (no Python there). Data paths come from `config.DATA_DIR` (the user's own folder in the installed app).
- Break the app for someone who just downloaded it: a fresh install without data must start
  (`Start Stock Terminal.bat` pulls, installs packages and starts it).
- Commit server secrets or real hostnames' settings: `/etc/stockterminal.env` stays on the server; only
  `deploy/stockterminal.env.example` (with placeholders like `app.example.com`) is in git.
- Mix users' data: in cloud mode, personal things (portfolio, watchlists, alerts, settings, Trading 212 key) live
  per user in `data/users/<user_id>/` (`auth.user_dir`, `auth.current_user_id()`); shared company data in
  `data/terminal.db`. Never read or write another user's folder or the server's own `data/settings.json` for a user.

## Cloud mode (tenkra.app)
- `config.is_cloud()` tells which mode runs. Cloud mode hides local-PC settings, blocks desktop-only endpoints,
  sends exports as browser downloads and rate-limits expensive routes. Anything that touches the PC (files,
  scheduled tasks, app updates, opening folders) must be local-only.
- Accounts: Google sign-in (`auth.py`), invite-only while `STOCKTERMINAL_INVITE_ONLY=1`, admins in
  `STOCKTERMINAL_ADMIN_EMAILS` (only admins load new tickers or force refreshes), optional
  `STOCKTERMINAL_REQUIRE_LOGIN=1` locks every page. Guests can read stock research; personal pages need sign-in.
- AI overviews: one server key (`STOCKTERMINAL_AI_KEY`), per-user daily limits, cached results shared by everyone.
- Every new feature: check it as a guest, signed in, on a phone-width screen, and still in local mode.
- Server setup, env settings, Cloudflare Tunnel and encrypted backups: `deploy/README.md` and
  `deploy/stockterminal.env.example`.

## Settings and view choices
- Per-user settings live in `settings.json` (`stockterminal/settings.py`): in cloud mode in the signed-in user's
  folder `data/users/<user_id>/`, in local mode in `data/`. Not in browser storage (guests excepted: their view
  choices are kept in the browser by `useSettings()` itself).
- Every new switch / toggle / view choice must be remembered: `useSettings()` in `ui/src/lib/settings.tsx`
  (`update` for a real setting, `pref` / `setPref` for a view choice, group `ui2`). Never browser storage.
- A real setting (in the Settings menu): add it to `DEFAULTS` / `CHOICES` in `settings.py` and a row in
  `ui/src/pages/Settings.tsx` (`ROWS`, in the section it belongs to). The Settings search finds it by itself.
- Some choices keep the keys of the old screen (group `state`: `scrF`, `scrSaved`, `pfTab`, ...) so that what
  people saved before the redesign still shows. Keep using those keys.

## The screen (`ui/`)
- The screen is built from `ui/` (React + TypeScript + Tailwind) into `stockterminal/app/static/new/` and served
  at `/` (also `/new`). The old plain-JavaScript screen was removed on 2026-11-17; `/old` sends you to `/`.
- **New features follow `ui/DESIGN.md`** (building blocks, colours, tables, icons, wording, remembering choices,
  a checklist for a new page). Copy the nearest existing page rather than inventing a new look.
- After every change in `ui/`: `cd ui`, `npm install` (first time), `npm run build`, and commit the changed
  `stockterminal/app/static/new/` together with the source. The built files are in git so that nobody needs
  Node.js to start the app; the self-test fails when they are older than the source.
- While working: `python -m stockterminal.app --serve` plus `npm run dev` in `ui/` (live reload).

## Code layout
- `stockterminal/` Python package
  - `fetch.py`, `sec.py`, `prices.py`, `analyst.py`, `etf.py`, `holdings.py`: download data (SEC, Yahoo)
  - `standardize.py` + `mapping.py`: SEC facts -> standard line items; `metrics.py`: ratios, valuation
  - `dividends.py`: the Dividends tab (yield, growth, streaks, specials, payout ratios, payment history)
  - `watchlist.py`: the Watchlist page (named lists in `pf_watchlists` / `pf_watch`; `tickers()` = everything watched)
  - `alerts.py`: alerts (price limits, moves, results, dividend, analysts) for the portfolio, the watchlists and any stock with a bell alert, in the
    app (`pf_alerts`) and on the phone (ntfy); run by `daily.py` and "Check now"; rules in prefs `alerts` / `alerts_stock`
  - `intraday.py`: the 1D / 5D price charts (Yahoo minute prices incl. pre-market and after hours, in memory only), `/api/intraday/{symbol}`
  - `news.py`: news per stock from Yahoo (stock page Overview, holding page), cached half an hour in `news_cache`
  - `ai.py` + `ai_context.py`: Google AI Studio (Free Tier) client, task-based model routing (`TASK_ROUTES`), `429` fallback chain, and grounded local fact-packet builder (`ai_cache` in `data/terminal.db`, key in `data/ai.json`). **Before adding any new AI feature, read `AI_ROUTING.md` and research the best Free Tier model and rate limits for that task.**
  - `summary.py`: the morning / weekly summary to the phone (holdings, movers, the week ahead), sent after the alerts check
  - `logos.py`: company logos (GitHub logo set by ticker, else the website icon), cached in `data/logos/`, served at `/api/logo/{t}`
  - `screener.py`: the Screener page (one row per company with ~75 numbers, kept in memory; filtering happens in the screen)
  - `quality.py`, `validate.py`, `spotcheck.py`, `segcheck.py` (do segment splits add up to revenue, before/after a change), `tagmatch.py` (which SEC tag gives Yahoo's number), `stmtdump.py` (a company's own statement line by line from its latest 10-K, with tags), `checkdiag.py` (why the quality checks fail: net income vs pretax - tax with the tags that explain the gap, quarters that do not add up, missing periods), `rulecheck.py` (a data-rule change on every company in minutes: statements only, in memory, all CPU cores, vs a saved run and Yahoo; use it while iterating, full recalculation only after merge): data checks; `daily.py`: the 07:00 daily update
  - `db.py`: SQLite schema (`data/terminal.db`); `config.py`: paths
  - `app/server.py`: local web server (FastAPI) used by the app window; `app/__main__.py`: starts it
  - `app/static/new/`: the screen, **built files, never edit by hand** (made from `ui/`, see above); `app/static/logo.svg`
  - `auth.py`: cloud accounts (Google sign-in, sessions, invite list, per-user folders, encryption of saved keys);
    `migrate_user.py`: moves existing server data into one user's folder; `splitdb.py`: splits `terminal.db` (served data)
    from `raw_facts.db` (raw SEC facts)
  - `selftest.py`: the self-test
  - `appupdate.py`: updates of the app itself (Settings > About, pop-up at start): git copy = pull + packages + self-test
    with rollback; installed app = newest release in this repository's Releases (`RELEASES_REPO`)
  - `datasetup.py`: company data for a new install (Settings > Data, pop-up after the welcome screen): the starter pack
    from this repository's Releases (release asset `stock-terminal-data-*.zip`) or another copy's data, prepared in
    `data/incoming/` and swapped in at the next start (`apply_incoming`, before anything opens the database)
  - `release_notes.py`: CHANGELOG section -> GitHub release body (one line per note, install help) and the update
    pop-up's highlights; `schedule.py`: the installed app's daily update / earnings watch (Windows tasks, Mac LaunchAgents)
  - `report.py`: "Report a problem" (Settings > About): version + last errors of `data/logs/app_errors.log` (screen and
    server errors), emails / user names removed, to copy or open as an issue in this repository; never sent by itself
  - `__init__.py`: the app version (`__version__`, shown in Settings > About); change it together with `CHANGELOG.md`
    (release notes, newest first; add a line under the coming version for every change users notice, in its
    `### Highlights`, `### Improved` or `### Fixed` group; the update pop-up shows the Highlights)
- `packaging/`: the installed app (PyInstaller recipe `stock-terminal.spec`, `launcher.py` = the window, `runner.py` =
  background jobs, `installer.iss` = Windows installer, icons); built by `.github/workflows/build-app.yml` (also a clean-PC install test)
- `docs/`: the download page (GitHub Pages, branch master, folder /docs) and the screenshots of the README
- `ui/`: source of the screen (React + TypeScript + Tailwind, shadcn-style parts in `src/components/ui/`,
  shared page parts in `src/components/app/`, pages in `src/pages/`). `ui/DESIGN.md`: how to build in it.
- `deploy/`: the cloud server (systemd units, env example, Cloudflare Tunnel config, Google Drive backups, runbook)
- `.bat` files: double-click helpers for Windows (start, daily update, recalculate, self-test)
- `.command` files: the same helpers for macOS (start, daily update, self-test); keep both in step when you change one

## Running things
- App: `Start Stock Terminal.bat`, or `.venv\Scripts\python.exe -m stockterminal.app`
  (`--serve` = server only, open http://127.0.0.1:8765 in a browser)
- Recalculate all companies from local data: `python -m stockterminal.standardize [TICKER ...]`
- Load a company: `python -m stockterminal.fetch TICKER`
