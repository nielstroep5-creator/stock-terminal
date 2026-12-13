# The screen: how to add things so they look and work the same

The app was rebuilt in November 2026 (React + TypeScript + Tailwind, shadcn-style parts). The old plain-JavaScript
screen was removed on 2026-11-17, so everything lives here (`ui/`).

Read this before you add a page, a tab, a switch or a chart. When in doubt, copy the nearest existing page:
the Portfolio page (`src/pages/portfolio/`) and the stock page (`src/pages/stock/`) follow every rule below.

## The idea behind the look
- Light, calm and clean, in the spirit of stockanalysis.com and fiscal.ai: white cards on a quiet background,
  one blue accent, green and red only for up and down.
- Pages are rethought for what you want to know, not copied from the old screen. Lead with the answer
  (a number, a chart), details below.
- Icons only where they help: in the sidebar, on icon-only buttons (always with a tooltip and `aria-label`),
  and in front of a button's text when it makes the action quicker to spot. Icons come from `lucide-react`.
- Plain, short English. Say what a number means in a tooltip (`tip` on `Stat` / `Kv`), not in a paragraph.
  No jargon without a tooltip, no exclamation marks.
- Light and dark must both look right. Never write a colour by hand: use the tokens below.

## Building blocks (use these, don't make new versions)
| Need | Use | File |
|---|---|---|
| A page with a title and buttons on the right | `Page` (title, actions) | `components/app/Page.tsx` |
| A panel | `Card` | `components/app/Page.tsx` |
| A card title with switches on the right | `H2` (side) | `components/app/bits.tsx` |
| Big number with label and a line below (totals) | `Stat` | `components/app/bits.tsx` |
| Label and value list (key facts) | `Kv` | `components/app/bits.tsx` |
| Horizontal bars (sectors, countries) | `Bars` | `components/app/bits.tsx` |
| Nothing to show (yet) | `Empty` | `components/app/bits.tsx` |
| Loading: grey blocks in the page's shape | `StockSkeleton`, `TableSkeleton` (whole page), `TableBones` (a table inside a page), `Bone` | `components/app/Skeleton.tsx` |
| A type-ahead box (type, pick a suggestion) | `useCombo(open, at, n)`: spread `input`, `list`, `option(i)` for screen readers | `lib/combo.ts` |
| Copy a table to paste in Excel | `copyRows(rows)` next to the CSV button, toast "Copied" | `lib/utils.ts` |
| A block on Home (its kinds, sizes, the saved layout) | `useHomeLayout()`, new kinds in `Block` / `FIXED` and `render` in `pages/Home.tsx`; its title through `Section`, and what an empty block will show through `EditHint` (seen only while customizing) | `pages/dashboard/layout.ts`, `blocks.tsx` |
| Remember an opened stock / ETF (Home and search) | `<TrackRecent t kind name />` next to `Title` | `lib/recent.ts` |
| A company's / ETF's logo next to its ticker (`keep` in lists so tickers line up; `fallback` = what shows without one) | `Logo` | `components/app/Logo.tsx` |
| Buttons | `Button` (variants: `outline` default, `default` = blue, `ghost`, `link`; sizes `sm`, `icon`) | `components/ui/button.tsx` |
| Choose one of a few (1Y / 5Y, Bars / Lines) | `Segmented` (always give `label`) | `components/ui/segmented.tsx` |
| Tabs of a page | `TabLinks`: each tab is its own address (`/portfolio/xray`); the keys 1–9 open its tabs (only a `TabLinks` row, marked `data-tabs`) | `components/ui/tabs.tsx` |
| On / off | `Switch`, or `IconToggle` for an icon button (`disabled` + a `title` that says why when it can't apply) | `components/ui/` |
| Tooltip | `Hint` | `components/ui/tooltip.tsx` |
| Green / red change badge | `ChangePill` | `components/ui/pill.tsx` |
| A preview card on a ticker (hover / keyboard focus, never on touch; data from `/api/quote-card/{t}`, cached an hour) | `<TickerHover t>` around the ticker text or link (not the whole row) | `components/app/TickerHover.tsx` |
| Sortable header of a plain `.tbl` table (button + `aria-sort`, fixed arrow slot) | `SortTh` | `components/app/SortTh.tsx` |
| Save a chart as a picture (title, theme, size, 1x/2x, footer, copy / PNG / CSV with a live preview) | `ChartExportDialog` with an `ExportSpec` (`echarts: () => option` or `lw: (colors) => props`) | `components/app/ChartExport.tsx` |
| The remembered sort of a plain table (pref `ui2.<key>` = `key:dir`, empty values last) | `const s = useSortPref('my_sort', 'date:desc')`, then `s.th('date', 'Date')` in the header and `s.sort(rows, get)` | `components/app/SortTh.tsx` |
| CSV export of a table with the standard toast (browser download on the website, "Show in folder" locally) | `useCsvExport()(name, head, rows)` (never `api.post('/api/export')` by hand) | `lib/csv.ts` |
| A money flow for one period (revenue to net income, losses as their own band, never negative bands) | `buildFlow(get, segments)` + `flowOption(flow, colors, compact)`, ECharts `sankey` | `pages/stock/IncomeFlow.tsx` |
| Pop-up window | `Dialog` | `components/ui/dialog.tsx` |
| Short confirmation ("Saved") | `useToast()` | `lib/toast.tsx` |
| Charts | `EChart` with `baseOption(useChartColors())`; bars use `BAR_FIT`; hover rules below | `components/chart/EChart.tsx` |
| Numbers and dates | `fmt`, `big`, `pctSigned`, `money`, `tone`, `day` | `lib/format.ts` |
| Talking to the server | `api.get` / `api.post` with `useQuery` from @tanstack/react-query | `lib/api.ts` |

Charts use echarts with only the parts we need registered in `EChart.tsx`. If you need a new chart type,
register it there.

Hovering a chart works the same everywhere (`EChart.tsx`):
- Several numbers in one chart (revenue, gross profit, segments): give each series `FOCUS`, the tooltip
  `axisTip(c, format)` and the chart `<EChart hoverTip>`. Hovering a number lifts it in every period, dims the others,
  and shows it bright in the tooltip.
- One number per period (dividend per year, yearly return): `FOCUS_SELF` and `<EChart focusPeriod>`. Hovering anywhere in
  a period lights up that period's bar and dims the others.
- Many companies and numbers in one period (Compare): one box per period with every series, best first, the hovered
  one in bold (`hoveredSeries()` from `EChart.tsx` says which), and the fiscal year it belongs to.
- Bar charts spread `BAR_TIP` into their tooltip: no grey pointer line. Line and price charts keep the line.

## Colours and type
- Tokens in `src/index.css` (light at the top, dark below): `background`, `card`, `panel`, `primary`, `secondary`,
  `muted-foreground`, `border`, `up` / `up-bg`, `down` / `down-bg`, `flag` (warning), `series-1` to `series-6`
  (chart lines, in that order). Use them as Tailwind classes (`text-up`, `bg-down-bg`, `text-muted-foreground`).
- Up and down: `tone(value)` gives `text-up` / `text-down`. Use it for every signed number.
- Numbers line up: add `num` (same digit width) to anything with numbers outside a table.
- Text sizes in use: page title 22px bold, card title 15px semibold, body 13px, small notes `text-xs`.

## Writing numbers (one way everywhere, `lib/format.ts`)
- Percentages one decimal (`12.3%`); yields, expense ratios and small weights two (`0.30%`); past 1,000% none (`+1,016%`).
- A change always has its sign, with a real minus, coloured with `tone`. A price change (today, a chart range) has two
  decimals like the quote (`−2.72%`, `+30.53% past year`); a growth rate or margin one (`+15.1%`).
- Money: `$` and thousands separators (`$1,234.56`); big amounts short (`5.18T`, `385.1B`); per share 2 decimals,
  a dividend up to 4 where they matter (`$0.485`).
- Ratios with an `x` and one decimal (`21.5x`). Nothing known: `–`, never `0` or `NaN`.
- A number that cannot be right is not shown: hide it with a note (the Screener's `hidden`, the warning sign) and let
  Data health list it, rather than showing it at the top of a sort.
- Each number names its source and date where two sources could differ (an ETF's top 10: "From the fund's holdings
  report of ...").

## Tables
- `<table className="tbl">` inside a `Card` with `overflow-x-auto`. Numbers are right-aligned, the first
  column left. Extras: `sticky-first` (first column stays in view when scrolling sideways), `tight`
  (narrow columns), `left-2-4` / `left-3` (the first 4 / 3 columns left-aligned), `sticky-head` (the header row stays
  in view; put the table in a box with a max height and `overflow-auto`), `edge` (a soft shadow on the sticky column).
- Rows you can open get `tabIndex={0}` and the shared `rowFocus` / `rowKeys` (arrow keys, Enter, J / K).
- Long tables: a Copy button next to the CSV export. A long page of rows gets a heading (`h2`, `sr-only` when the page
  shows it otherwise) so screen readers can jump to it.
- `.tbl` is not in a Tailwind layer, so a Tailwind class that changes it needs `!` (`text-left!`).
- Sortable headers: a button with an up/down arrow, the sort choice remembered (see below).
- Years run oldest on the left, newest on the right, the same as the charts.

## Remembering choices (required)
Every switch, tab, sort order and range must be remembered across restarts, per person:
- `const { pref, setPref } = useSettings()` from `lib/settings.tsx`. A view choice: `pref('ui2', 'my_key', fallback)`
  and `setPref('ui2', 'my_key', value)`. The fallback decides the type.
- A choice that existed in the old screen (Screener screens, Compare, Portfolio tabs) keeps its old group `state` and key,
  so what people saved before the redesign still shows.
- A real setting (in Settings): add it to `DEFAULTS` / `CHOICES` in `stockterminal/settings.py` and a row in
  `ROWS` in `src/pages/Settings.tsx`; read it with `settings.x`, change it with `update({ x })`.
  The Settings search and the Ctrl+K search find it by itself.
- Never use localStorage or sessionStorage: the app window forgets them.
- `setPref` / `setPrefGroup` send only what changed (`prefs_changes`), so two windows never undo each other's choices.
  Don't send the whole `prefs` object yourself.
- Limits of the settings file: a value up to 2000 characters, 200 keys per group.

## A new page
1. Make `src/pages/MyPage.tsx` that returns `<Page title="...">` with `Card`s inside.
2. Add the route in `src/App.tsx`. Use the address for things you can link to (`/stock/AAPL/financials`).
3. A main page also gets a line in `NAV` in `src/lib/nav.ts` (sidebar and Ctrl+K search), with a lucide icon.
4. Loading: a skeleton in the page's shape (`Skeleton.tsx`), never just "Loading…". Missing data: say what is missing
   and what to do, with a button if there is one (and a way back).
5. Errors from the server: show them in the page in plain words, not a blank screen.

## Before you push
1. `cd ui`, `npm install` (first time), `npm run build`. Fix every TypeScript error.
2. Look at the page in light and in dark, and at a narrow window.
3. Commit the source and the built `stockterminal/app/static/new/` together. The self-test fails when the
   built files are older than the source.

## Blueprint milestone (Wave 3, Dec 2026)

The TENKRA UI/UX blueprint (waves 1 to 3) is built. When you add to a page, keep these habits it settled on:
- Every chart a person may want to keep gets the image button (`ImageDown`, aria-label "Export chart") that opens
  `ChartExportDialog`; tables get a CSV button through `useCsvExport`.
- Plain tables sort with `SortTh` / `useSortPref`; lists of companies or ETFs put `TickerHover` on the ticker.
- Multiples and other valuation numbers use calm, neutral colours (primary / muted); up / down colours are only for
  gains, losses, beats and misses, so the colour-blind palette works everywhere.
- Glossary cards (`Term`) give the definition and the formula only, never industry medians.
- Phones (390 px): the page never scrolls sideways; wide tables scroll inside their card (`relative` on the scroller)
  and open on the newest period (`scrollToNewest`).

