# Stock Terminal UI (`ui/`) — Directory Rules

Read and follow the UI design system in `ui/DESIGN.md`:

@[UI Design Guide (DESIGN.md)](DESIGN.md)

## Required `ui/` Guardrails

- **Build output**: After every edit in `ui/`, run `npm.cmd run build` (Windows PowerShell) or `npm run build` (macOS/Linux) inside `ui/`. This runs `tsc -b`, builds into `stockterminal/app/static/new/`, and updates `build.json` (`scripts/stamp.mjs`). Commit `stockterminal/app/static/new/` alongside the `ui/` changes — `stockterminal.selftest` fails if the built hash is stale.
- **Never edit built assets**: Do not manually modify anything in `stockterminal/app/static/new/`.
- **State persistence**: Store every switch, toggle, sort, and view choice via `useSettings()` (`lib/settings.tsx`), never `localStorage` or `sessionStorage`.
- **Visual check**: Verify changes in both light and dark themes and at a narrow window width.
