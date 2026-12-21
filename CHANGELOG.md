# Release notes

What changed in each version of Tenkra, newest first. Click the version in Settings > About to read the full changelog.

## 2.3.0 (2026-12-21)

### Highlights
- **ETF bond exposure, NAV freshness & holdings overlap:** Added bond profile & credit-quality exposure cards (`bond_info` duration, maturity, yield, rating mix) for fixed-income ETFs, added `NAV as of <date>` freshness timestamps, added an interactive **Holdings overlap** tool comparing any two loaded ETFs (e.g. `SPY` vs `QQQ`), and added `python -m stockterminal.etf --core` for pre-loading core equity, dividend, bond, and international ETFs (`VOO`, `SCHD`, `BND`, `TLT`, `VXUS`).
- **REIT FFO & AFFO reconciliation, FCF ex-SBC & formula audit trail:** Added a NAREIT-style **FFO & estimated AFFO** bridge below REIT income statements, added an **FCF ex-SBC** toggle on Cash Flow and Ratios (including charting, sparklines, and CSV export), and upgraded the Financials cell popover to show step-by-step formula breakdowns (`TTM`, `operating_cf − capex`, `fcf − sbc`, etc.) for calculated rows.
- **Unified Watchlist / Portfolio Catalyst Timeline:** Added `/api/catalysts` and a unified chronological timeline combining upcoming earnings and ex-dividend/pay dates across portfolio holdings and all watchlists (available in **Portfolio → Calendar** and **Watchlist**).
- **DCF WACC builder & Bull / Base / Bear scenarios:** Added an interactive **WACC** estimator (`Risk-free + Beta × ERP`, weighted with debt/tax when applicable) next to the discount rate and side-by-side **Bear / Base / Bull** scenario cards with one-click Apply.

### Improved
- **DRIP calculator enhancements:** Added `Annual / Monthly` contribution frequency, `Start / End of year` contribution timing, and side-by-side **After-tax & Pre-tax Yield on Cost** readouts (plus pre-tax YoC in the schedule table and CSV export).
- **Insider trades filtering:** Split the insider filter into **All market**, **Buys only**, **Sells only**, **Non-10b5-1** (discretionary trades), and **All**.
- **Compare Studio outlier trimming & pill spacing:** Added a **Trim outliers** toggle (`p10–p90` y-axis bounds with a one-click prompt when spikes compress the chart) and improved end-of-series pill collision avoidance.
- **Heatmap percentile scales:** Added **Fixed / Percentile** color scaling for Valuation and Growth overlays so extreme outliers stop saturating peer colors.
- **Screener NM cap & multi-select Compare:** Added an **NM cap** toggle (`>150x` or `≤ 0` multiples marked `NM` and sorted last) plus row checkboxes to send up to 5 stocks straight into Compare Studio.
- **CSV export parity & Sector clarity:** Added CSV exports on **Earnings** and **Sectors** (both sector medians and industry peer tables) and explicit Screener links alongside industry peer-rank navigation.

### Fixed
- **REIT balance sheet & statement ordering:** Added standard REIT real-estate property balance-sheet lines (**Real Estate Properties (at cost)**, **Real Estate Accumulated Depreciation**, and **Real Estate Properties (net)**), and placed **Total Costs & Expenses** below **Operating Income** (just before **Pretax Income**) whenever it includes interest or other non-operating expenses.
- **False transition-period quarters:** Tightened transition-period detection so repeated 1-month dividend or buyback disclosures inside normal `10-Q` filings no longer mislabel current calendar quarters as prior-year transition quarters (e.g. `FY26 Q1–Q3` instead of `FY25 Q5–Q7`).
- **Segment labels, Compare naming & partition consistency:** Stripped trailing SEC table footnote numbers (such as `(2)`, `(3)`, `(4)`) from segment labels, stopped Compare from duplicating `"revenue"` on segment names (e.g. **Other revenue** instead of **Other revenue revenue**), excluded leaked legacy geography rows from **Business segments** when a true business-segment split exists, guarded against parent-plus-child double counting when no exact partition exists, and displayed `–` (with tooltip) for superseded values in the **Segments** table and CSV export so rows match the chart and **Sum of segments**.

## 2.2.2 (2026-12-21)

### Fixed
- **Price chart TA mode & Export Chart preview:** Added explicit daily date formatting on Lightweight Charts so the rightmost X-axis tick never shows bare day digits (`"3"`, `"8"`), set `minimumWidth` / `entireTextOnly` on price and RSI scales so labels stop colliding, hid non-main moving-average axis pills, and waited for RSI pane layout before capturing exported PNGs so RSI(14) no longer cuts off mid-chart.
- **Mobile Compare & Tablet Screener layouts:** Initialized Compare `FinChart` width from the viewport (avoiding ~25% right-edge clipping on `390px` phones), suppressed reserved end-pill padding below `480px`, and reset Screener horizontal scroll when columns change so Tablet `1024px` never opens clipped behind the sticky `Company` column.
- **Bank Sankey Income Flow:** Added full bank & pretax-income Sankey flows (`Net interest income` + `Noninterest income` → `Revenue` → `Noninterest expense`, `Credit loss provision`, `Pretax income` → `Tax`, `Net income`), fixing `JPM`'s stopped Annual flow and blank Quarterly canvas; guarded empty-links graphs cleanly.
- **Calendars, EPS surprise & price consistency:** Switched Dividend Calendar projections to calendar months (preserving month-end schedules like `Nov 30` → `Dec 31`), unified EPS surprise `%` between `/estimates` and `/earnings`, widened Earnings watch-feed deduplication to prevent duplicate `preliminary` rows (`NKE`), aligned beat-count tolerance (`0.5%`), filtered stale delisted entries (`>24m` old with no upcoming date) from **Per company**, labeled **Beat rate (4Q)** / **Avg surprise (4Q)** clearly, added stored `terminal.db` fallback for `/portfolio/calendar`, backfilled missing `close` prices on Home movers (`ANT`), and returned `200` (empty rank) instead of `404` on `/api/sectors/rank` for price-only loaded tickers.

### Improved
- **Data health transparency:** Added an explanatory tooltip on **Checks passed** and a `missing line` badge whenever a company passes mathematical checks (`>= 95%`) while still missing a core statement line (`APO`).

## 2.2.1 (2026-12-21)

### Fixed
- **DCF & DRIP calculator accuracy:** Fixed the DCF label when a stock trades above fair value (now reads **Downside to fair value** with its matching negative `%`), keyed DCF state per ticker so switching stocks resets cleanly, included the **Year 1** annual contribution in the DRIP calculator (15 contributions over 15Y instead of 14), and compared DRIP after-tax yield on cost against today's yield on the same after-tax basis.
- **Calendar, formatting & copy polish:** Aligned Dividend Calendar's **This week** Sunday cutoff with Earnings Calendar, fixed `"1 companies"` pluralization on Home and `"well-known well-known"` typo on Ownership, stopped `fmt()` / `pp()` from printing signed zeros (`-0.0%`, `-0.0 pp`), fixed negative currency formatting (`−$1.29` instead of `$-1.29`), and preserved short all-caps names (`RH`, `YNDX`) in `niceName()`.
- **Layout & dark-mode fixes:** Added `overflow-hidden` to the sidebar so text never bleeds over tables while collapsing/resizing, added horizontal scrolling to the Home **Sectors** block and a minimum width for **Markets** sparklines (2×2 grid on mid-desktop, 4-across on `2xl`), styled confirmation toasts cleanly for Dark mode, persisted the local Welcome dialog's **Later** dismissal via settings, and showed active sector/industry chips in the Screener's collapsed filter bar.

### Improved
- **Sortable & aligned tables:** Made the **Heatmap** table, **Dividend calendar**, and **Data health** tables sortable with remembered sort preferences; gave Dividend calendar day groups fixed column widths so columns align vertically and `Yield` no longer crowds `Schedule`; hid the Heatmap legend in Table mode; auto-closed the Heatmap Colour menu on selection; and showed `–` instead of `0.0%` for non-dividend stocks.
- **Table & chart readability:** Suppressed overlapping bar value labels on dense/40-period **Financials** charts (`periods <= 12`, `hideOverlap`), widened peer company names on **Sectors** at desktop width, removed the irrelevant `Expense ratio` column from the Watchlist **Dividends** preset, and kept 4-decimal dividend precision on Holding detail rows when sub-cent payouts differ.

## 2.2.0 (2026-12-20)

### Highlights
- **Financials power-up:** Click any reported figure on Income Statement, Balance Sheet, or Cash Flow to copy its XBRL tag and open the exact SEC filing (`10-K` / `10-Q`) in a new tab; browse every stored filing in the new **Filings** tab with form filters and search; scan trends instantly with **inline row sparklines**; flip statements into **common-size %** (`% of revenue` / `% of total assets`) and choose `K / M / B / Auto` units that carry into Copy and CSV exports.
- **Screener `Map` view, richer Heatmap & Watchlist presets:** Visualize any filtered Screener result set directly as an interactive sector treemap (**Map** tab); colour Heatmaps by 12 metrics across Performance, Valuation, and Growth & Quality (`Forward P/E`, `EV/EBITDA`, `P/FCF`, `FCF yield`, `Revenue growth`, `Gross/Operating margin`, `ROE`, `ROIC`); toggle **company logos** on map tiles; switch Watchlist columns in one click with **Overview · Valuation · Performance · Fundamentals · Dividends** preset tabs.
- **Income & Dividends suite:** Forecast your next 12 months of dividend cash flow on the new **Portfolio → Income** tab (annual total, monthly average, portfolio yield, yield on cost, monthly bar chart, and holding breakdown); simulate compounding on any dividend stock with the interactive **Dividend & DRIP calculator**; browse upcoming and recent payouts across stocks and ETFs on the new **Dividend calendar** page (`/dividends`).

### Improved
- **Dividend yield history chart:** Added a `5Y / 10Y / All` range toggle and a summary line showing the current yield versus its period average and range.

## 2.1.4 (2026-12-20)

### Fixed
- **Delisted Yahoo symbols no longer hang event refreshes:** `events.fetch()` now checks the Yahoo v7 quote status first and immediately negative-caches delisted or non-existent tickers (such as `YNDX`) for 7 days instead of making 8 sequential 404/timeout requests that stalled background refreshes for ~60–90 seconds.

## 2.1.3 (2026-12-20)

### Fixed
- **Eliminated post-daily-update cold-load stalls (~60s loads after 24 hours):** `screener.rows()` now reloads the fresh `screener_snapshot` already written by the 07:00 daily update instead of triggering a full database rebuild; bulk version bumps no longer wipe `company_snapshot` (stale-while-revalidate stays warm); `/api/data/status` caches the latest SEC filing date in `data_meta` instead of scanning the entire `filings` table.
- **Prevented event-loop blocking & database write storms:** Added a 60-second in-memory session cache and coalesced 24-hour session-expiry updates in `auth.py`, skipped session lookups for static assets, and memoized SQLite schema/migration checks so requests stop re-running DDL and migrations on every call.
- **Bounded quote wait times:** Deduplicated coalesced in-flight waits under a single shared 15-second deadline in `quote.get_quotes()`, locked Yahoo client initialization, and added an explicit 8-second timeout to market index chart downloads.

### Improved
- **Faster Home & Watchlist endpoints:** Built `/api/companies` and `/api/watchlists/{id}/rows` directly from the in-memory Screener table (avoiding full `financials` scans and per-ticker snapshot rebuilds), cached `heatmap.members()` and `/api/market` stored index closes per `data_version`, added a lightweight `/api/earnings-calendar?scope=all&lite=1` mode for Home's Earnings this week card (skipping 2-year price-reaction scans), cached the git commit in `/api/about`, and kept a quiet background cache warmer watching `data_version`.
- **Leaner frontend boot:** Bundled `etf_count` into `/api/auth/me`, reused `useAuth()` for AI status and ETF count instead of extra startup fetches, shared the Topbar alert query cache on Home, skipped `/api/about` in cloud mode inside the Sidebar, and deferred live Yahoo upgrades until stored data renders.

## 2.1.2 (2026-12-17)

### Improved
- **Much faster cold loads on Home:** Markets, Biggest moves, Popular companies, Watchlist, and Portfolio cards now render immediately from stored/cached data and upgrade to live Yahoo prices in the background, and the 4 market index charts fetch in parallel instead of one by one.
- **Faster startup & lower server load:** Bundled user settings into `/api/auth/me` to remove a blocking startup round-trip, added response gzip compression, skipped redundant off-hours Yahoo overnight passes on bulk market tables, extended quote/index cache lifetimes during closed weekend markets, batched earnings-calendar price-reaction lookups with in-memory caching, and eliminated repeated `financials` table scans in `/api/data/status`.

## 2.1.1 (2026-12-15)

### Improved
- **Price chart top-left legend:** Added the signed percentage change (`+` / `−`, coloured green/red) right after the hovered price across all timeframes (versus previous close on `1D`/`5D`, and start of range on `1M`–`Max`), plus the matching pre-market (`Sunrise`), after-hours (`SunMoon`), and overnight (`Moon`) session icons on intraday charts.

## 2.1.0 (2026-12-14)

### Highlights
- **ETF price chart upgraded to TradingView Lightweight Charts:** ETF Overview pages now use the same interactive Lightweight Charts engine as Stock pages, adding **Technical analysis mode** (candlesticks, 50 & 200-day moving averages, volume, and RSI (14)) and **Chart Export** (PNG and CSV).
- **Technical analysis mode on Stock price charts:** Reorganised the Stock Overview price chart controls around a clean **Technical analysis** toggle (candlesticks, 50 & 200-day moving averages, volume, and RSI (14)), opening on a clean default view synced to your preferred default timeframe in Settings.

### Improved
- **Price chart crosshair:** Snapped the horizontal crosshair line and right-axis price badge to the hovered point's price (or close price in candlestick mode) instead of the vertical cursor position, across both Stock and ETF price charts.
- **Extended-hours session icons:** Restored distinct icons and tints for every session — amber `Sunrise` (pre-market), orange `SunMoon` (after hours), and indigo `Moon` (overnight) — across price headers, Home market cards, and intraday tooltips.
- **Home & Financials polish:** Placed **Recently viewed** first on Home by default, highlighted the active Financials dropdown item with a primary tint and checkmark, and removed the underline from the Financials dropdown arrow.

### Fixed
- **ETF daily price chart:** Fixed the latest-point date format (`YYYY-MM-DD`) so Lightweight Charts renders the most recent daily price cleanly on ETF pages.

## 2.0.0 (2026-12-13)

### Highlights
- **Tenkra on the web (v2.0):** Complete UI redesign and cloud-first launch at tenkra.app with clean shareable URLs (`/stock/NVDA`, `/screener`, `/compare/nvda,amd`), dynamic link previews, Google sign-in for private watchlists, portfolios, alerts, and settings, and instant guest access to all stock and ETF research.
- **Compare Studio:** Metric Browser (including segment splits), custom formulas (e.g. SBC % of FCF, CapEx % and R&D % of revenue), per-series styling (line, bar, area, stacked, left/right axis, average/median/custom reference lines), shaded analyst Estimates zone, and Multi-Chart Boards with templates (Valuation Pack, Growth & Margins, Cash Flow & Quality, Balance Sheet).
- **Income flow (Sankey) & finished Stock pages:** Visualise how revenue flows into net income for any year, quarter, or TTM (split by segment where available, with losses shown honestly as their own band and an accessible table view). Valuation cards show each multiple against its own historical low, average, and high; every stock chart exports cleanly as PNG or CSV.
- **Rebuilt Screener, Market Heatmap & Earnings Map:** Plain-English Screener filter builder with unit parsing (`2B`, `15%`), column picker, searchable presets, and `Filtered on` / `Charts` views; interactive Market Heatmap (S&P 500, Nasdaq 100, or all US stocks with sector/industry zoom and colour-blind safe palette); and an Earnings calendar Map view sizing the week's reporters by market cap and colouring by EPS surprise or price reaction.
- **AI stock overviews:** Structured company overviews under the stock price chart, grounded in stored SEC financials, valuation, segments, and news, with shared caching and daily quotas.

### Improved
- **Faster loading & web performance:** Split the frontend into long-lived cached vendor chunks (`echarts`, `react`, `tanstack`, `ui`) and lazy-loaded stock sub-tabs (cutting the initial JS payload by ~80%), added in-memory TTL + `data_version` caching for `/api/prices` and `/api/etfs`, persistent read-only SQLite connection pooling with snapshot caches, and page-shaped skeletons across Home, Stock, ETF, Watchlist, and Earnings.
- **Ticker hover previews & Chart Export studio:** Hover or keyboard-focus any ticker across Screener, Heatmap, Watchlist, Portfolio, Home, Compare, ETF holdings, and Earnings for an instant preview card with price, 3-month chart, key metrics, watchlist star, and Compare link. Export any chart with custom title/caption, light/dark theme, 16:9 / 4:3 / square ratio, 1x/2x scale, optional Tenkra footer, PNG download/copy, or CSV data.
- **Stock pages:** TradingView Lightweight Charts price chart with volume, crosshair axis tags, RSI (14) pane, pre-market/after-hours shading, E / D / S event markers, and "Change symbol…" keeping your range and studies. Dotted-underline glossary tooltips on every key metric, two-row financial headers with remembered column order, Ownership Buy/Sell badges and ETF holder weights, and next-results countdown card on the Earnings tab.
- **Navigation, Search & Display:** Grouped sidebar (Markets, Research, My Tenkra) folding to an icon rail on tablets and a slide-over menu on phones, live US market status in the top bar, `Ctrl+K` / `/` search with scopes, typo matching, and company shortcuts, plus Display settings for **Density** (Comfortable / Compact), **Colour-blind safe** blue/orange palette, and one-key `T` (theme) / `D` (density) shortcuts.
- **ETFs, Watchlist, Portfolio, Tax & Alerts:** Virtualized full ETF list with category/leveraged filters and CSV export, full ETF Holdings / Exposure / Performance / Dividends tabs, keyboard-sortable tables with CSV export across Watchlist, Portfolio, Tax, and Alerts, Compare buttons for your watchlists and holdings, and a live Alerts status bar.
- **P/OCF valuation ratio:** Added Price / Operating Cash Flow (TTM) across Stock Overview, Valuation history & chart, Screener, Watchlist, Sectors, Compare, and AI overview context for heavy-capex companies.
- **Earnings calendar:** Covers all companies in the database by default for both guests and signed-in users, with watchlist stars, quick search, session timing, countdowns, estimates, and beats/misses.

### Fixed
- **Bank, REIT & broker-dealer accounting accuracy:** Ensured bank `Loans (gross)` never drops below `Loans (net)`, populated `Net debt / EBITDA` and surfaced `P/FFO` + `FFO / share` prominently on REIT Stock Overview pages (`O`), and suppressed distorted customer-cash-flow FCF/OCF ratios for broker-dealers (`IBKR`).
- **Share-class tickers & valuation edge cases:** Dotted NYSE share-class tickers (`BRK.B`, `BF.B`) resolve cleanly across API routes and link previews; negative or zero multiples are excluded from Valuation card stats and pushed to the bottom when sorting Screener multiples ascending.
- **Income flow & earnings labels:** Fixed tax-benefit residual math and omitted missing tax rows in Income flow, and formatted transition-period quarters cleanly (no invalid `Q5`–`Q7` labels on Earnings cards).
- **Mobile & desktop layout polish:** Eliminated dark-mode load flash, prevented horizontal page overflow across 390px viewports, pinned Financials chart export/clear controls and hid crowded bar labels on phones, prevented Overview price chart toolbar clipping, and fixed duplicate `ntfy` earnings notifications.

## 1.6.0 (2026-12-07)

### Highlights
- **52-week range on Stock Overview:** A visual bar showing the lowest and highest close of the last 52 weeks and how far the price sits above the low and below the high.

### Improved
- **Segment splits:** Regions tagged per product are now read (Netflix shows UCAN, EMEA, LATAM, and APAC back to 2017), partial splits include an "Other" remainder line so they are never drawn as 100%, and single-member "Reportable segment" splits are omitted.
- **Debt, buybacks & depreciation:** Improved SEC tag coverage for REITs (Boston Properties, Digital Realty, Extra Space), single-line equity repurchases (Aon, Sherwin-Williams, Schlumberger), single-line depreciation (Airbnb, Workday), and multi-division debt (Ford, Berkshire, PACCAR, KKR, Lennar) without double-counting.
- **CapEx & free cash flow:** Oil and gas drilling/acreage, fleet trucks, leased vehicles, and capitalized software now count accurately, while one-off rights purchases are excluded.
- **Market cap & partnership units:** Counts exchangeable partnership units (Interactive Brokers, Blackstone, Charter, Erie, and UPREITs) and excludes treasury shares (Accenture).
- **Banks, REITs & service companies:** Bank cash includes central-bank and interbank deposits; dividends include preferred dividends; FFO computes even when a REIT sold no property that year; gross profit calculates for REITs, utilities, and exchanges/brokers from direct operating costs.
- **Fourth quarters & new listings:** Q4 reconciles cleanly when earlier quarters were restated after a spin-off, and new listings no longer inherit unrelated predecessor history.

### Fixed
- Home now shows "Market closed" on weekends (Friday 8 PM to Sunday 8 PM New York time) instead of "After hours", while still showing Friday's last after-hours price.

## 1.5.1 (2026-12-04)

### Improved
- **1D and 5D intraday charts:** Pre-market, after-hours, and overnight sessions appear on a dotted background, coloured green above and red below the previous close, with dashed last-price and previous-close axis tags and interactive crosshairs.
- **Consistent range end-prices:** 1M, YTD, 1Y, and longer charts end on the same extended-hours price as 1D/5D when extended hours are enabled.

### Fixed
- 1D and 5D charts use the official closing auction as the previous close so changes match the header and Yahoo Finance to the cent.

## 1.5.0 (2026-12-03)

### Highlights
- **Compare polish:** Unified hover tooltip sorted best-first with fiscal year, everyday-word metric search ("sales", "profit", "debt", "pe") with one-line explanations, clickable legend with latest values, "Add peers" from the same industry, quick 5Y / 10Y / 20Y / Max range buttons, and log scale.
- **1D and 5D live intraday price charts:** 1-minute live updates across Stock, ETF, Holdings, and Home cards with pre-market, after-hours, and overnight shading plus `vs S&P 500` and `vs Nasdaq` comparisons.

### Improved
- Home stock and ETF blocks show extended-hours prices with session icons.
- Faster multi-company Compare loading, plain-English notes for missing series or growth-after-loss gaps, and outlier clamping on Growth % charts.
- Compare charts stay softly visible while loading new series, keep consistent per-company colours in stacked panels, support Copy-to-spreadsheet, and avoid duplicate colours across many tickers.
- Compare keyboard navigation: `Enter` adds typed tickers immediately, `BRK.B` resolves to `BRK-B`, and the year slider supports arrow / Home / End keys.

## 1.4.1 (2026-12-03)

### Fixed
- Consistent titles and spacing across all Home blocks.
- Company and ETF logos displayed everywhere a ticker appears (ETFs, Compare, Watchlist, Alerts, Data health).

## 1.4.0 (2026-12-02)

### Highlights
- **Customizable Home:** Arrange watchlists, pinned stocks/ETFs with mini charts, saved Compare charts, and market blocks in any order and size.
- **Stock Earnings tab:** Up to 10 years of reported quarters against analyst estimates (EPS and revenue beat/miss), share price move on results day, next results countdown, and automatic USD conversion for foreign filers.

## 1.3.0 (2026-12-02)

### Highlights
- **Recently viewed:** Last opened stocks and ETFs appear on Home and at the top of Search.
- **Metric search:** Searching `"dividend yield"` or `"roic"` opens the Screener sorted by that metric.
- **My trades & Trading 212:** Edit trades inline with notes, view synced Trading 212 trade history (totals, fees, realised gains), and manually override Yahoo symbols for holdings with non-US listings.
- **Phone alerts:** Richer alert text with holding share counts and values.
- **Copy to spreadsheet:** One-click Copy buttons on Screener and Financials.
- **Share-count unit repairs:** Automatically detects and repairs SEC share counts filed in thousands or millions by mistake across historical quarters and TTM figures.

### Improved
- Live prices on Overview peer cards, consistent percentage and yield decimal formatting, descriptive browser tab titles, and layout-shift prevention when live prices arrive.
- Comprehensive keyboard navigation (`1`–`9` for tabs, `J`/`K` for rows, `Skip to content`, focus outlines, reduced-motion support).
- DEGIRO CSV import with fees and multi-currency handling, Dutch number formatting on Box 3 tax exports, and Screener flagging/hiding of implausible ratios (`P/E < 1`, zero market cap).
- Unified ETF holdings reporting between Overview and Holdings tabs (excluding money-market funds).

### Fixed
- Non-existent tickers no longer trigger false "Offline" states; partial Yahoo analyst responses preserve prior full snapshots.
- Fixed dividend growth streaks across annual-to-quarterly switches and stock splits (e.g. McDonald's 50-year streak, Procter & Gamble), and prevented negative/over-sold trade bookings.
- Fixed buy-below alert distance percentages, typo matching in search (`"appel"` → Apple), and narrow-screen button wrapping.

## 1.2.0 (2026-12-02)

### Improved
- Full SEC N-PORT holdings support for non-SPDR ETFs (`QQQ`, `SMH`, etc.) and ISIN matching on DEGIRO CSV imports.
- Brand-name search aliases (`"google"` → Alphabet, `"facebook"` → Meta), sector/industry search in `Ctrl+K`, and normalized company name casing.
- Personal stock notes (shown on Stock pages and Watchlists), expected next dividend dates, and clean minus signs (`−1.2B`) with "Net debt" labelling when net cash is negative.
- Operating income derived from stored lines where missing, and impossible >100% margins left blank.
- Released as open source under the MIT licence.

## 1.1.0 (2026-11-25)

### Highlights
- **Sectors & Industries page:** Sector and industry medians for valuation, margins, growth, and returns, with per-company ranks (`#3/24`) linked from every Stock Overview.
- **Ownership tab:** SEC Form 4 insider trades (monthly buy/sell chart and full trade table), largest institutional holders, and 13F filings from famous investors (with insider-buy alerts).
- **Manual trades on Tax & Costs:** Own trades (without Trading 212) now feed the Box 3 tax overview in euros and the Portfolio Costs tab.

## 1.0.0 (2026-11-25)

### Highlights
- **Companies & Statements:** All US SEC-filing companies with Overview, Financials, Segments, Ratios, Valuation, Estimates, and Dividends (annual, quarterly, and TTM back to 2009), automatic USD conversion for foreign 20-F filers, split-aware recalculations, and automated Yahoo data-quality checks.
- **Research Tools:** Screener (~75 metrics and saved screens), multi-company Compare, interactive DCF & Reverse DCF calculator, Watchlists, ETF pages, and Earnings calendar.
- **Portfolio, Tax & Alerts:** Trading 212 sync and manual/CSV trade tracking with Allocation, X-Ray, Calendar, and Dutch Box 3 tax exports, plus in-app and `ntfy` phone alerts with morning/weekly summaries.
