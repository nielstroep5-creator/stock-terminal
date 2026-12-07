---
name: ui-change
description: >-
  Use this skill when adding or modifying anything in the Stock Terminal frontend
  under ui/ (React, TypeScript, Tailwind, ECharts pages, components, settings, or
  styles) to follow DESIGN.md, persist choices via settings.json, rebuild
  stockterminal/app/static/new/, and visually verify light/dark/narrow layouts.
---

# UI Change Workflow (`ui/`)

## 1. Match the Design System

1. Read `ui/DESIGN.md` before designing a new page, tab, chart, table, or toggle.
2. Copy the structure and patterns of the nearest existing page (especially `ui/src/pages/portfolio/` and `ui/src/pages/stock/`).
3. Reuse existing building blocks from `ui/src/components/app/` (`Page`, `Card`, `H2`, `Stat`, `Kv`, `Bars`, `Empty`, `Skeleton`, `Logo`), `ui/src/components/ui/`, `ui/src/components/chart/EChart.tsx`, and formatters from `ui/src/lib/format.ts`.
4. Use theme tokens from `ui/src/index.css` — never hardcode colors. Use `tone()` for signed numbers and `num` for tabular digits outside tables.
5. For a new main page: add the route in `ui/src/App.tsx`, add an entry to `NAV` in `ui/src/lib/nav.ts`, use skeleton loaders (not `"Loading..."`), and render plain-English error/empty states.

## 2. Persist Every Choice (No Browser Storage)

The desktop window discards browser storage on close. Never use `localStorage` or `sessionStorage`.

- **View choices** (toggles, tabs, sort order, ranges): use `useSettings()` from `ui/src/lib/settings.tsx` with `pref('ui2', '<key>', fallback)` and `setPref('ui2', '<key>', value)`.
- **Legacy keys**: keep existing group `state` keys (`scrF`, `scrSaved`, `pfTab`, etc.) so saved user state continues to work.
- **Settings-menu options**: add defaults/choices in `stockterminal/settings.py` (`DEFAULTS` / `CHOICES`), add a row to `ROWS` in `ui/src/pages/Settings.tsx`, and read/write via `settings.<key>` / `update({ <key> })`.

## 3. Type-Check and Build Into `stockterminal/app/static/new/`

Run inside `ui/` (use `npm.cmd` in Windows PowerShell to avoid `npm.ps1` execution-policy errors; use `npm` on macOS/Linux):

```powershell
Set-Location ui
npm.cmd run build
```

- `npm run build` runs `tsc -b && vite build && node scripts/stamp.mjs`, updating `stockterminal/app/static/new/` and `build.json`.
- Fix every TypeScript error.
- Never edit files inside `stockterminal/app/static/new/` by hand.

## 4. Visually Verify Light, Dark, and Narrow Views

1. Start the local server:
   - Windows: `.venv\Scripts\python.exe -m stockterminal.app --serve`
   - macOS / Linux: `.venv/bin/python -m stockterminal.app --serve`
2. Open `http://127.0.0.1:8765` (or use `npm.cmd run dev` in `ui/` alongside `--serve` for live reload).
3. Inspect the changed screen in:
   - Light theme
   - Dark theme
   - Narrow viewport width
4. Confirm saved toggles/sorts persist across a page reload.

## 5. Run Self-Test and Prepare Commit

1. Run `.venv\Scripts\python.exe -m stockterminal.selftest` (or `.venv/bin/python -m stockterminal.selftest`) and verify `new design is built and current` and `server starts and answers` pass.
2. If users will notice the change, add a concise bullet under the coming version in `CHANGELOG.md` (`### Highlights`, `### Improved`, or `### Fixed`).
3. Always commit `ui/` source changes and the rebuilt `stockterminal/app/static/new/` together.
