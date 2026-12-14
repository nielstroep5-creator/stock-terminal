---
name: ship-change
description: >-
  Use this skill when starting, committing, or pushing any change to Stock
  Terminal so WORKING.md coordination, branch vs master policy, CHANGELOG.md,
  git hooks, and the pre-push self-test are followed cleanly.
---

# Ship-Change Checklist

Follow this workflow for every task on Stock Terminal (see `CLAUDE.md` for the full policy).

## 1. Before the First Edit

1. **Pull latest `master`**:
   ```powershell
   git checkout master
   git pull
   ```
2. **Check `WORKING.md`**: make sure no one else is already working on the files or area you plan to change.
3. **Claim the task in `WORKING.md` on `master`** (even if the work itself will go on a branch):
   - Add one line under `## Now`:
     `- <name>: <what you are doing> (<files or area>) - since YYYY-MM-DD`
   - Commit **only** `WORKING.md` and push it to `origin/master` before making code edits.
4. **Choose branch vs `master`**:
   - Small or medium changes Niels requested -> work directly on `master`.
   - Big or risky changes (new page/feature, DB schema or data-rule change, many files) -> create a feature branch and open a pull request.
   - Never create or push a git tag for a desktop release unless Niels explicitly asks.

## 2. Before Committing and Pushing

1. **Confirm hooks are enabled**:
   ```powershell
   git config core.hooksPath
   ```
   It must return `.githooks`. If empty, run `git config core.hooksPath .githooks`. Never bypass hooks with `--no-verify`.
2. **Check parity and build artifacts**:
   - If `ui/` changed: rebuild (`npm.cmd run build` on Windows PowerShell / `npm run build` on macOS/Linux) and stage `stockterminal/app/static/new/` together with `ui/`.
   - If any `.bat` helper changed: update the matching `.command` helper (and vice versa).
   - **Cloud deploy versioning & `CHANGELOG.md`:** Whenever deploying new changes to the cloud (`tenkra.app`), bump `__version__` in `stockterminal/__init__.py` and add a matching `## X.Y.Z (YYYY-MM-DD)` section at the top of `CHANGELOG.md` (`### Highlights`, `### Improved`, and/or `### Fixed`) before pulling and restarting the cloud server:
     - `+1.0.0` (Major): huge update / major product milestone or full overhaul (confirm with Niels if unsure).
     - `+0.1.0` (Minor): decent update / new page, substantial new feature, or major upgrade.
     - `+0.0.1` (Patch): small update / bug fixes, UI polish, wording or layout tweaks, minor data-rule fixes.
3. **Audit staged files** (`git status`, `git diff --cached`):
   - No `data/`, `sec_contact.txt`, `.venv/`, `*.db`, `*.zip`, secrets, personal email addresses, or PC-specific paths.
   - No hardcoded `sys.executable -m ...` for app modules (use `config.module_cmd(...)` and `config.DATA_DIR`).
4. **Run the self-test**:
   ```powershell
   .venv\Scripts\python.exe -m stockterminal.selftest
   ```
   (On macOS/Linux: `.venv/bin/python -m stockterminal.selftest`.) Do not push unless it prints `All good.` and exits `0`.

## 3. Commit, Push, and Release the Claim

1. Commit in small, working steps with a short, clear message describing what changed for the user.
2. Push the commit (`.githooks/pre-push` will re-verify no private files/emails and run `selftest`).
3. Once the work is pushed to `master` (or the PR is merged/abandoned), remove your claim line from `WORKING.md` on `master`, commit only `WORKING.md`, and push.
