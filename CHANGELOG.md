# Release notes

What changed in each version of Stock Terminal, newest first. The version on your computer is in
Settings > About. Versions: 1.0.1 = fixes, 1.1.0 = new features.

## 1.7.0 (coming)

### Highlights
- AI overview on the stock page (under the price chart), powered by Google AI Studio with automatic task-based model routing (`gemini-3.5-flash-lite` for stock overviews with automatic fallback on rate limits, 5xx, timeouts, or empty replies) and local/shared caching in `ai_cache`.
- Cloud-first mode (`STOCKTERMINAL_MODE=cloud` + `STOCKTERMINAL_AI_KEY`): locks down local-only desktop endpoints, adds security headers and rate limits, streams CSV/PNG/PDF exports directly as browser downloads, hides local-PC settings and API key plumbing, and keeps local mode intact.
- Multi-user cloud accounts with Google OAuth ("Continue with Google", PKCE + JWKS verification, `HttpOnly` SHA-256 sessions, strict CSRF checks, and invite-only allowlist), per-user isolated storage (`data/users/<user_id>/personal.db`, `settings.json`, and AES-256-GCM encrypted Trading 212 credentials), per-user daily AI quotas, guest browser preferences, and `python -m stockterminal.migrate_user` for migrating existing server data.

### Improved
- Faster first load and final UI polish: split the main web bundle into cached vendor chunks (`echarts`, `react`, `tanstack`, `ui`) and lazy-loaded stock sub-tabs (cutting the initial JS chunk by ~80%), added image export buttons to the remaining stock charts (Dividend yield, Payout ratio, Expected growth, Rating history, Estimate history, and Insider trades), fixed phone-width Financials bar label overlap and pinned chart export/clear buttons, and added a Vitest suite for pure financial/math UI helpers.
- Compare: readable links like /compare/nvda,amd,avgo?metric=gross_margin&range=10y with a Share link button (old links still open), companies as chips in one box (type a ticker + Enter, Backspace removes the last), "Compare with peers" in every stock's header, series-coloured end-value pills, growth bars that go up and down from zero in the up/down colours, "View as table" and arrow-key reading of every chart, and a Side by side table with view tabs (Overview, Valuation, Growth, Margins, Dividends, Technical), the period under every column and Median / Average rows. Stock price chart: an optional RSI (14) pane and "Change symbol…" that keeps the chart's range and studies.
- Compare Studio: a Metric Browser (by category, segments included) to mix numbers for all companies or one company only (NVDA Data Center next to AMD Data Center), your own formulas (A ÷ B as %, x, $ or a number; presets SBC % of FCF, CapEx % and R&D % of revenue; signed-in users can save them), per-series options (line, bars, area or stacked bars, left / right axis, colour, an average / median / own reference line, hide), legend pills with the latest value, total change and growth per year (pp for margins), a shaded Estimates zone, and a Multi-Chart Board with templates (Valuation Pack, Growth & Margins, Cash Flow & Quality, Balance Sheet) that saves and shares like a chart. Side by side: bars behind the numbers and a chart button on every column.
- Markets: a new Heatmap page (S&P 500, Nasdaq 100 or all US companies sized by market cap, coloured by the price change over 1 day to 5 years, P/E or dividend yield; zoom into a sector and industry; arrow keys; table view; colour-blind safe orange / blue). Sectors: performance over 1D to 5Y with a bar chart around zero and links into the Screener (now also filters on industry, and has a 1-week return). Home: a mini heatmap, sectors today / this week / this month, earnings this week, movers of large and mid caps by default, a Russell 2000 (IWM) index card, and how fresh the index prices are. A Home you customized gets the new blocks once (remove them any time).
- ETFs: one long list that scrolls smoothly (fixed header and fund column), search, category (or only leveraged and inverse funds, marked with a chip), sort by any column with the keyboard, all kept in the link, and a CSV export. An ETF now has Holdings (every holding, findable and exportable), Exposure, Performance and Dividends tabs and a Compare link. Earnings calendar: past, this and next week or your own range in the link, search, only your watchlist or portfolio (sign in for that), large and mid caps by default, and per day the time (before open / after close), countdown, estimates and, once reported, beat or miss.
- Watchlist, Portfolio, Tax and Alerts: tables sort with the keyboard (column widths stay put while sorting), Compare buttons that open your watchlist or holdings in Compare, and Export to CSV for a watchlist, your holdings and your trades. On phones the tables show only the columns that fit (plus the one you sort by). Alerts opens with a short status (active limits, the nearest one, triggered limits, new alerts) and each price limit shows Triggered or how far it still has to go. Data health is for admins only on the website.
- Ticker previews: point at a ticker (or tab to its row) in the Screener, Heatmap, Watchlist, Portfolio, Home, Compare, ETF holdings or the Earnings calendar for a card with the price, a 3-month chart, four key numbers, the watchlist star and Compare. Charts in Compare (also each board chart) and on the stock page (price, Financials, Segments) now open an Export chart window: edit the title and caption, pick light or dark, 16:9, 4:3 or square and 1x or 2x, with or without the Tenkra footer, then copy the picture or download it as PNG, or the numbers as CSV.
- Stock pages, finished: Financials has an Income flow view (how revenue becomes net income for any year, quarter or the last 12 months, split by segment when the segments add up, with losses shown honestly as their own band and a table to read it as text). Valuation shows each multiple as a calm card with today against its own low, average and high. Every stock tab chart (valuation, estimates, results, dividends) can be exported as a picture, and the tables on Ratios, Earnings, Dividends and Ownership sort and export to CSV. The Earnings tab opens with a next-results card (date, before open or after close, countdown, estimates) and colours surprises above or below the estimate; Ownership adds Buy / Sell badges and the ETFs that hold the stock with their weights. The Earnings calendar has a Map view: the week's reporters as tiles by day and session, sized by market cap and coloured by the EPS surprise or the price reaction.
- Screener rebuilt: search filters by name or plain words ("cheap", "safe", "pays dividends"), type values with units (2B, 15%), pick Over / Under / Between / Exactly with a plain-English sentence and the typical range, and see the match count update as you type. New views Filtered on (one column per filter) and Charts (3-month mini charts), a column picker with drag to reorder, searchable presets with explanations, a fast table that keeps its header and Company column in view, the whole screen in a shareable link, Reset with Undo, and "Back to screen" with [ ] on the stock page. Phones get a filter chip bar and a full-screen filter sheet.
- Stock pages: a faster price chart (TradingView Lightweight Charts) with volume, crosshair tags on both axes, pre-market and after-hours shading and E / D / S markers for results, dividends and splits; a quiet "Delayed" / "Reconnecting…" note by the price. Every key number has a dotted underline that explains it (what it is and the formula). The Overview has an earnings countdown and Peers / Held-by chips, and the revenue / profit tiles keep their labels on phones. Financial tables have two-row headers (fiscal year over the period-end date), a units line, bold totals, a remembered ⇄ column swap, a View options menu and an inline chart with CAGR. After-hours prices show a moon (a sunrise only before the open). Segments no longer show a 0.0 sum or an empty chart when a split has no marked parts.
- New navigation: the sidebar is grouped (Markets, Research, My Tenkra), folds to an icon rail on medium screens and opens as a full-screen menu on phones; the top bar shows whether the US market is open. Stock and ETF pages have a larger price with a separate after-hours block, sector and industry links, a price bar that stays visible while you scroll, a Financials sub-menu, and previous / next ([ ]) when opened from the Screener, a watchlist or a sector. Search (Ctrl+K or /) has scopes, typo matching, company page shortcuts (Tab), warnings on leveraged and inverse ETFs, and quick density and theme switches. New one-key shortcuts T (theme) and D (density), and a setting to turn one-key shortcuts off.
- New name Tenkra in titles, link previews and screens. Settings › Display has two new choices: Density (Comfortable or Compact: table text, rows and card padding) and Up and down colours (Standard or Colour-blind safe blue/orange). Numbers line up in columns, millions and billions show one fixed decimal ($93.0B next to $216.8B), and growth, return and profit/loss figures always show + or −.
- Faster price & ETF loading and cleaner loading states: added TTL + `data_version`-invalidated in-memory caching and request coalescing for `/api/prices` and `/api/etfs`, replaced plain `"Loading…"` text with page-shaped skeletons across Home, Stock Overview, Dividends, Earnings, Watchlist, and ETFs (eliminating Home CLS), and removed the redundant `/api/etfs` double-fetch.
- Canonical `www.` → apex `301` redirect in cloud mode (based on `STOCKTERMINAL_PUBLIC_ORIGIN`) and optional `STOCKTERMINAL_REQUIRE_LOGIN=1` private preview gate that locks all pages, OpenGraph metadata, and market APIs behind Google sign-in without double-login.
- P/OCF (price / operating cash flow, TTM) valuation ratio added across Stock Overview, Valuation history & chart, Screener, Watchlist, Sectors, Compare, and AI overview context — useful for heavy-capex companies where P/FCF is distorted or negative.
- Cloud-first Phase 4 web polish: clean shareable path URLs (`/stock/NVDA`, `/screener`, `/compare`, with automatic redirects for legacy `/#/` bookmarks), server-rendered dynamic `<title>` and OpenGraph/Twitter link previews for stocks, ETFs, and pages, a guest Home landing hero with featured companies in cloud mode, and a mobile slide-over navigation drawer with narrow-screen layout fixes across Stock, ETF, Screener, Compare, and Earnings.
- Earnings calendar now covers all companies in the database by default (available to guests and signed-in users alike), with a subtle watchlist star indicator, quick ticker/name filtering, and optional Watchlists/Portfolio tabs when signed in.
- Cloud-first Phase 3 hardening & deployment: Cloudflare Tunnel runbook (`deploy/cloudflared-config.yml.example`), encrypted multi-user online backups (`deploy/backup_to_gdrive.py --encrypt`, scrubbing ephemeral sessions), `ntfy_server` SSRF lockdown in cloud mode, `Cache-Control: private, no-store` + `Vary: Cookie` defaults with immutable edge caching for static assets, loopback-only trusted proxy headers, `/api/health` liveness check, shared 60s quote caching with in-flight request coalescing, rate limits on public fetch/error endpoints, and multi-user cloud daily/live alert runs.
- Split hot serving data (`data/terminal.db`) from cold raw SEC filings (`data/raw_facts.db`, attached automatically by ingest/CLI tools via `ATTACH DATABASE`) with a verifiable `python -m stockterminal.splitdb` migration command, keeping the live serving database small enough to stay warm in OS RAM cache while remaining fully backward-compatible with existing single-file databases.
- Much faster Screener, Sectors, Company Overview, and Compare loading: added a persistent read-only SQLite connection pool, persisted `screener_snapshot` and `company_snapshot` read caches with background refresh, bulk queries in `screener.build()`, batched Compare/series queries, and explicit `data_version` invalidation so background jobs no longer expire read caches every 15 minutes.
- Cloud storage integration: optional `STOCKTERMINAL_RAW_DIR` override (e.g. for an `rclone` Google Drive mount),
  tiered `personal` / `slim` / `full` online SQLite backups in `deploy/backup_to_gdrive.py`, and matching `systemd` timers.
- Cloud server mode no longer shows "Update available" pop-ups or self-update prompts in the browser (updates are managed on the server).
- Mobile and tablet layout polish: larger touch targets on `<768px` (topbar controls, stock header actions, chart timeframe pills, and Sign-in CTA), auto-scrolling Stock/Segmented tabs with dynamic edge-fade masks, a 3-column Markets grid on tablet, horizontal scroll strip for Screener preset pills, and cleaner tablet wrapping for the Stock page header.

### Fixed
- Bank, REIT & broker-dealer accounting accuracy: ensured bank `Loans (gross)` never drops below `Loans (net)` (fixing JPMorgan FY2023–FY2025 gross/net inversion), populated `Net debt / EBITDA` and surfaced `P/FFO` + `FFO / share` prominently on REIT Stock Overview pages (`O`), and suppressed distorted customer-cash-flow FCF/OCF ratios for broker-dealers (`IBKR`, SIC 6211).
- Dotted NYSE share-class tickers (such as `BRK.B` and `BF.B`) now resolve cleanly to their canonical hyphenated ticker across all API endpoints, SSR link previews, and stock routes; negative or zero Forward P/E values are omitted (matching trailing P/E) and pushed to the bottom when sorting Screener valuation multiples ascending.
- Cloud & UI polish: reconciled AI-disabled state across the Guest Home hero, Topbar, and Settings (hiding AI copy, quota, and auto-generate toggles when AI is off); aligned Guest Home company count with Screener; fixed Stock Overview growth signs, EPS `$` formatting, light-mode monochrome logos, tab fit at 1440px, active nav highlighting on `/stock/*`, unknown-ticker recovery page, reserved Portfolio tab route guards, and cloud-aware copy across Portfolio, Tax, and Settings.
- Mobile overflow & interaction fixes: eliminated dark-mode flash on page load with a pre-paint theme script; prevented page-level horizontal overflow and narrowed sticky Company/Financials columns on narrow screens; kept Watchlist/Screener loading and empty states unclipped, Estimates tables horizontally scrollable, and Segments switcher single-line; added close/cancel buttons to Screener "Save this screen", guarded Home Customize `Esc` handling, and moved the Portfolio Trades `+ Add` button below the note field.
- Earnings watch no longer repeats the same `ntfy` phone notification every 5 minutes after a company reports (`alerts.send_pending()` now commits `pf_alerts.pushed` immediately after each push instead of relying on the caller to commit before closing the database).

## 1.6.0 (2026-12-07)

### Highlights
- 52-week range on the stock page's Overview: a bar with the lowest and highest close of the last 52 weeks and
  how far the price is above the low and below the high.
- Cloud server mode: host Stock Terminal 24/7 on a Linux server (opt-in `STOCKTERMINAL_ALLOWED_HOSTS`, `--host`,
  `systemd` units, and Google Drive backup helper in `deploy/`) and connect the desktop app to it under
  Settings > Data and accounts > **Cloud server** (with automatic fallback to local mode if unreachable).

### Improved
- Segments split revenue properly for many more companies: regions tagged per product are now read (Netflix shows
  UCAN, EMEA, LATAM and APAC back to 2017 instead of only "United States"), a split that covers only part of the
  revenue gets an "Other" or "Outside ..." line so it is never drawn as 100%, and a "split" with one member that is
  the whole company ("Reportable segment") is no longer shown.
- Debt, buybacks and depreciation are found for more companies: REITs and others that only tag their kinds of
  notes (Boston Properties, Digital Realty, Extra Space), companies with a single "repurchase of equity" line (Aon,
  Sherwin-Williams, Schlumberger) or one depreciation line (Airbnb, Workday), and debt that was counted twice
  now uses the company's own total. Lines tagged with the wrong sign (AES depreciation) are shown positive.
- Capital spending and free cash flow are complete for more companies: oil and gas drilling and acreage (Diamondback,
  Permian Resources, APA), trucks (Knight-Swift), leased vehicles (GM), lease fleets (Caterpillar) and software on its
  own line (Hilton, DoorDash) now count, and a large one-off purchase of rights (Synopsys) no longer does.
- Market cap counts the units that can be swapped into the listed shares, as Yahoo and the companies themselves
  do: Interactive Brokers (was a quarter of its value), Blackstone, Charter, Erie and REITs with partnership
  units (UDR, BXP, American Homes). Accenture no longer counts the shares it owns itself.
- Operating income is right for more companies without their own operating line: Bristol-Myers, Gallagher and
  HCA no longer show pretax income as operating income. Comfort Systems' 2025 shows its full year again instead of
  one quarter (a later quarterly report had labelled its quarter as the year).
- Banks and REITs: a bank's cash now includes its deposits at other banks and the central bank (JPMorgan, PNC,
  Truist), dividends paid include preferred dividends (Wells Fargo, Capital One, MetLife) and are found for
  Bank of America, Pfizer, GE, Colgate and others that use another line, Crown Castle's dividends are no longer
  negative, and FFO is shown for REITs that sold no property that year (American Tower, Welltower, Simon).
- Fourth quarters add up with the rest of the year where earlier quarters were slightly restated later
  (a business sold or spun off): Honeywell and S&P Global 2025, AbbVie, Northern Trust's interest lines.
- Gross profit is shown for more service companies, as revenue minus the direct costs they report: REITs'
  property costs (Alexandria, Realty Income, Ventas), utilities' fuel and maintenance, Live Nation, Medpace, and
  the staff costs of brokers and exchanges (Aon, Marsh, CME), the way Yahoo Finance counts it.
- Debt is shown for companies that give it only per part of the business: Ford (Ford Credit plus the rest),
  Berkshire, PACCAR, KKR and Lennar. Blackstone's notes are no longer counted twice.
- New listings no longer show another company's history: Vylor, Honeywell Aerospace, SpaceX, Robinhood, IQVIA and
  AppFolio had picked up the older numbers of an unrelated company; the daily update removes them.

### Fixed
- On the weekend the Home page said the market was in after hours: it now says "Market closed" from Friday 8 PM
  to Sunday 8 PM New York time. Friday's last after-hours price is still shown, with its date.

## 1.5.1 (2026-12-04)

### Improved
- 1D and 5D price charts look like Yahoo's: pre-market, after hours and overnight on a dotted background instead of
  coloured bands, the line and fill green above the previous close and red below it, and the last price as a dashed
  line with a tag on the price axis. Like Yahoo, the previous close gets a tag on the axis too, and hovering shows a
  crosshair with the time and the price in tags on the axes (also on the longer charts).
- Every price range now counts to the same newest price: after hours, pre-market or overnight (when Settings shows
  those prices), the 1M, YTD, 1Y and longer charts end on that price and their % badge uses it, like the 1D and 5D
  charts and like Yahoo. So 5D and 1M no longer disagree on a day a stock moves big after its earnings.

### Fixed
- 1D and 5D charts: the previous close is the official close (the closing auction) instead of the last minute
  of trading, so it matches the header and Yahoo to the cent (NVDA was 11 cents off).

## 1.5.0 (2026-12-03)

### Highlights
- Compare, polished: point at a year and one box lists every company and number for that year, best first, with
  the fiscal year it belongs to; the number search understands everyday words ("sales", "profit", "debt", "pe") and
  explains each number in one line; a legend above the chart shows each company's latest value and hides or
  highlights it with a click; "Add peers" suggests the biggest companies of the same industry; 5Y / 10Y / 20Y / Max
  buttons beside the year slider; and a log scale for companies of very different sizes.
- 1D and 5D on the price charts (stock page, ETF page, your holdings and the stock / ETF blocks on Home): today in
  1-minute steps that update every minute, or the past five trading days, live from Yahoo, with pre-market, after
  hours and overnight each shaded in their own colour (the hover shows the sunrise / sunset / moon icon) and a dotted
  line at the previous close. Yahoo keeps no overnight history, so the overnight line starts when the app first asks. "vs S&P 500" and "vs Nasdaq" work there too. Home blocks
  now open on 1D (a block where you picked another range keeps it), and 1D / 5D can be the opening range in
  Settings > Price charts.

### Improved
- Home: stock and ETF blocks show the pre-market, after-hours or overnight price under the close, with its icon,
  like the Markets cards (Settings > Price charts, extended hours).
- Compare: charts of many companies load quickly again (the data checks behind the warning triangles were redone
  every time the database changed, which took up to 10 seconds for 6 companies).
- Compare: notes under the chart say why a line is missing (an ETF has no financial statements, an old link names a
  number that no longer exists), where growth after a loss is left out, and when one company is so much bigger
  that the others hug the bottom (with "Show as Indexed" and "use a log scale" buttons).
- Compare, Growth %: a few figures from a tiny base (+4,000% after an almost-zero quarter) run off the chart instead
  of flattening every other line; the hover box still shows them.
- Compare: the chart stays in place (a little faded) while new numbers load instead of going blank; in a stacked
  chart each company keeps its own colour in every panel; bars start at zero; Estimates is greyed out with a reason
  when there are none.
- Compare: saving a chart under a name that exists asks to replace it; saved charts can be searched and show what
  they contain; the picture export includes the title and legend; the CSV gives percentages as 12.3, not 0.123, and
  a Copy button copies the table for a spreadsheet.
- Compare: Enter in the company box adds the ticker you typed even before the search answers; BRK.B finds BRK-B;
  Tab leaves the number search; the year slider works with the arrow, Home and End keys.
- Compare: with many companies, no two get the same colour (a colour you picked for one is no longer handed out
  again to another), and Indexed shows whole numbers (734, not 734.13).
- Compare, Side by side: rows with no data for any of the companies are left out (with a note saying how many).
- Home, Customize: Esc or Done leaves it; a removed block (or the switch back to the standard layout) can be undone
  from the message at the bottom; "Add" stays open so you can pick several blocks at once; each block's name is shown
  once (in its bar) instead of twice; blocks that are empty for now (Recently viewed, Alerts, Portfolio) say what they
  will show instead of an empty frame; a block moves with the keyboard (focus its handle, arrow up or down) and a
  screen reader hears where it went.
- Home with many stock and ETF blocks opens faster: one request for all their live prices instead of one per block
  every minute, and only the years of prices a block shows instead of the whole history.
- Home: a stock block whose company is no longer in the app, or a Compare chart that is no longer saved, says so.
  The watchlist block's rows work with the keyboard (arrows, Enter, J / K).
- Earnings tab: when the app has no revenue estimates for the quarters shown yet (it saves them itself from the day
  it is installed), the two empty revenue columns make way for one line that says why; the next results day says
  how many days away it is; the legend names "In line"; a Copy button copies the table for a spreadsheet; a link
  goes to the Earnings calendar; grey blocks while it loads; and a note when Yahoo could not be reached.
- DCF for lenders: a short note at the top says why MercadoLibre, PayPal and similar companies are valued from
  their earnings and pay for the growth of their loan book, and the starting point is called "Earnings" there.
- Logos: a logo that is downloaded for the first time shows the ticker tile meanwhile instead of an empty tile.
- Home, Customize: a "Fill gaps" switch (on by default, remembered) lets smaller blocks move up into holes in the
  grid, so a mix of sizes no longer leaves empty space.
- Home chart blocks: the date slider under a Compare chart is left out in the small Home block, so the chart is not
  squeezed.
- Home no longer jumps around while it loads: Markets, watchlists and Portfolio keep their place with grey blocks
  (a watchlist said "This list is empty" for a moment), and a stock block keeps room for its market cap line.
- Home: an Alerts or Portfolio block with nothing to show yet stays out of sight outside Customize (it showed a bare
  title); a stock block names its sector under the ticker instead of "Stock".
- Search: "pe ratio" finds P/E, and "roic" offers the Screener sorted by ROIC before an unknown fund called ROIC.
- Logos: a small ticker tile (in a list row) shows the first letter, readable instead of four tiny letters.
- The refresh button says "Recalculating the statements with the newest data rules" while it does that.

### Fixed
- Compare: an edited or old link with an unknown valuation number gave an error instead of an empty line.
- Compare: the price chart's percentages past +10,000% are shortened (+19.9K%) so they fit, and the log-scale
  labels no longer overlap the lines.
- The number keys 1 to 9 only switch tabs: on Home they opened a recently viewed stock, on Sectors and Settings a
  link of the page.
- Two app windows (or a browser next to the app) no longer undo each other's view choices and Home layout: each
  saves only what it changed.
- Update check: a failing or slow list of releases on GitHub no longer hides a new version, a version whose installer
  is still being uploaded is not offered yet, and "no internet" is said in plain words.
- Earnings tab of a company that reports in another currency: the fallback of the last four quarters (when Yahoo's
  calendar is not there) is converted to US dollars too.
- DCF for companies that lend to their customers (MercadoLibre, PayPal): their free cash flow leaves out the money
  they lend and counts customer money coming in, so the DCF made them look far too cheap. They now start from
  earnings (net income + depreciation - capex; the old starting points are one click away) and every projected
  year pays for the growth of the loan book (switch "Pay for the loan book", on by default). Press the refresh
  button on the stock once to get the new numbers.
- DCF: PayPal (and similar lenders whose investing cash flow is positive) is now recognised as a lender too.
- DCF: a company whose starting free cash flow is negative (Amazon after a big build-out year) no longer shows
  projected bars going deeper into the red; the chart stops at the past and says the model needs a positive start.
- The refresh button on a stock page also recalculates the company's statements when a newer version of the app
  added lines to them (like the loan lines above), so new numbers show up without recalculating by hand.
- A company or ETF without a logo (like SMH) now shows a small tile with its ticker in the logo's place, in every
  list, instead of an empty space.
- Logos: the app also looks for the icon a company's home page names, and asks once more for every logo it could
  not find before.

## 1.4.1 (2026-12-03)

### Fixed
- Home: every block has a title above it in the same style and spacing (Coming up, Alerts, Portfolio, a stock or
  ETF, a Compare chart and Shortcuts had none when placed on their own).
- Logos everywhere a company or ETF is listed: the ETFs page and its popular ETFs, the add boxes of Compare and the
  Watchlist, the Compare price chart's legend, the Alerts rules table and Data health.
- Update check: a new version shows up as soon as it is published, also while GitHub's list of releases is still
  catching up (1.4.0 stayed invisible for a while because of that).

## 1.4.0 (2026-12-02)

### Highlights
- Home is yours to arrange: "Customize" adds any watchlist, any stock or ETF (price, today, a small chart with its own
  range), any saved Compare chart (drawn live) and the standard blocks, in the order and size you choose (drag, or the
  arrows). "Add to Home" on a stock or ETF page and the pin in Compare's saved charts do the same.
- New Earnings tab on every stock page: each reported quarter against what analysts expected (beat, miss or in
  line, for EPS and revenue), the share price move on the results, and the next results day. Up to ten years of
  EPS history from Yahoo in one request per company; revenue surprises build up from the estimates the app
  saves every day. Companies that report in another currency are shown in US dollars.

## 1.3.0 (2026-12-02)

### Highlights
- Recently viewed: the stocks and ETFs you opened last are on Home (with today's change) and at the top of the
  search when you have not typed yet.
- Search finds numbers too: "dividend yield" or "roic" opens the Screener sorted by it, with the column added.
- My trades: a trade can be changed (the pencil next to it) and given a note, instead of deleted and typed again.
- With Trading 212: a Trades tab lists every synced trade (per year, with a search, the totals bought and sold, fees
  and realised gains).
- A holding without prices, or with the wrong listing, can get its Yahoo symbol by hand on its page ("Choose one",
  e.g. VUSA.L); "Automatic again" undoes it.
- Phone alerts say more: today's move with a price limit, and for a holding how many shares you hold and what they
  are worth. Tapping the message opens the stock on Yahoo Finance.
- Copy buttons on the Screener and on Financials copy the table as you see it, to paste into Excel or Sheets.
- Share counts filed in thousands or millions by mistake are repaired, also in a starter pack: McDonald's showed a
  market value of $191,952 and a P/E of 0.0x, ConocoPhillips, Garmin, W. R. Berkley, Everest and 6 more had years
  with per-share numbers 1,000x off, and about 100 companies had older quarters with a share count in another unit
  or below zero (McDonald's Q4 2021: -2.26 billion shares, Coca-Cola 2017: 4,334 shares), which broke those
  quarters' EPS and TTM figures. The first start after the update recalculates all ratios once (a few minutes).
- Mac app: the daily update at 07:00 and the 5-minute earnings watch are now scheduled (they only ran on Windows,
  while Settings said they ran). A Mac that was asleep at 07:00 runs the update when it wakes.
- Safer: the app's local server answers only the app itself, so a web page you visit cannot read or change your
  portfolio through it.

### Improved
- Similar companies on the Overview use live prices, like the price at the top (market cap and P/E agreed
  with the header only after the daily update).
- One way of writing percentages: growth and payout with one decimal on the Dividends tab too (it used two),
  yields with two decimals on the Valuation tab too (it showed 0.3%), and very large changes as "+1,016%"
  instead of "+1016.0%".
- The window title names the page ("AAPL · Apple Inc. · Stock Terminal"), so the taskbar and the browser's
  history tell pages apart.
- Stock and ETF pages no longer jump down when the live price and the before / after hours line arrive.
- Search: a word such as "dividend", "dark" or "pe ratio" shows the matching pages and settings first, above
  companies that are not in the app; every page can be found by more words ("holdings", "box 3", "funds").
- Keyboard: the alert bell and the Alerts menu can be used with the keyboard; the row or card that has focus is
  clearly outlined; "Skip to content" as the first Tab; after opening a page with the keyboard the next Tab starts
  on that page; explanations behind dotted labels open on focus; wide tables scroll with the arrow keys; a focused
  element is no longer hidden under the top bar.
- Mac: shortcuts read ⌘K and ⌥←, and Option+arrow inside a text box moves the cursor again instead of leaving
  the page (the same for Alt+arrow on Windows).
- The Screener's Columns and Add filter menus fit on a laptop screen (they ran off the bottom).
- Clearer colours in light mode (orange warnings, focus rings, faint icons, links in text), screen-reader names for
  buttons, charts and table headers, and less motion for people who turned on "reduce motion" on their computer.
- A table is one Tab stop (it was one per row, 100 in the Screener): Tab moves past it, the arrow keys move
  inside. Watchlist rows move up and down with Alt+arrow, like dragging.
- Data health lists more numbers that cannot be right: a P/E below 1, a market value below 1% of revenue or of
  zero, and an insurer earning more than its revenue (MetLife, Hartford: revenue without the premiums).
- DEGIRO's export imports with its fees ("Transactiekosten en/of") and currencies (in unnamed columns); a fee in
  another currency than the share is left out, as before.
- Tax: holdings that are not counted (no prices or exchange rate from Yahoo) are listed above the year instead of
  silently making the box 3 values too low.
- The morning summary is not sent twice when you sent one by hand ("Send one now"), and never at night when quiet
  hours are off.
- Errors in plain words ("no internet connection, or the site did not answer") instead of a library's text in the
  Allocation footer and the alerts feed. With your own trades the "Trading 212 says 0" warning is gone.
- Keys: 1 to 9 open a page's tabs (Overview, Financials, ...), J and K move through table rows (see the ? list).
- Financials: the row of years stays in view while you scroll down a long table.
- The top bar fits a phone-sized window (search shrinks to its icon), and a stock's buttons wrap instead of running
  off the side.
- Settings: Page width is a row of buttons like the other choices.
- Prices over 1,000 have a thousands separator ($1,234.56), like the other numbers.
- The ETF list can be sorted by any column and shows 1, 3 and 5-year returns; its yield is the same as on the ETF's
  own page (it used another definition).
- The Earnings page works offline: dates and past results come from what the app stored, instead of an empty page.
- The Overview's net cash explains that the Screener and Compare call it "Net cash (debt)".
- While a page loads it shows grey blocks in its own shape instead of the word "Loading", so nothing jumps when the
  numbers arrive.
- When adding a stock or ETF fails, the message says why (the SEC refused, asked too often, no internet, or no such
  ticker) and a Back button returns to where you were.
- An ETF's Overview takes its top 10, number of holdings and sectors from the same holdings report as the Holdings tab,
  and says so (SPY showed Apple at 7.7% on one and 7.90% on the other, 504 and 503 holdings, and "Financials" next to
  "Financial Services"). Money market funds are no longer counted as a holding.
- The "past year" change on a stock's chart ends at the live price, like the header and the Screener's 1-year return
  (they could differ by several percent during the day).
- Screen readers: the add boxes on the Watchlist and Compare announce their suggestions, and Financials, the Screener
  and the Portfolio tabs have headings to jump to.
- The Screener no longer shows numbers that cannot be right at the top of a sort: a market value of zero or below 1% of
  revenue (a share count in the wrong unit) hides that company's market value and ratios, and a P/E below 1 hides the
  P/E, with a warning sign next to the name. Data health still lists them.
- First start: the company data is offered in one place, the Get started card on Home, instead of a pop-up that said
  the same over it. A pop-up only comes when downloaded data is ready and you are on another page.
- Stock and ETF pages: a long name wraps next to the logo instead of pushing the buttons under it (SPY's buttons sat
  below its name), and on a phone the buttons line up on the left.
- Starting the app a second time brings the open window to the front instead of starting a second copy on the same
  data.
- The update pop-up lists the new version's highlights as plain text with a link to all notes (it showed raw markdown,
  cut off halfway), and the release page has each note on one line.
- When the app window cannot start, a message says why and where the details are, instead of nothing happening.
- Code copies: "Start Stock Terminal" makes its Python environment the first time, or says that Python 3.12 is missing
  (the window closed without a word); the Windows and Mac start files follow the branch the copy is on.
- Every release lists SHA-256 checksums of its downloads, and the installed app is built from fixed package versions,
  so two builds of one version are the same program.
- README and download page: what the Mac app needs (Apple chip) and the "Open Anyway" step of macOS 15, how updates
  work on each system, where your data lives, how to uninstall, and a few questions; SECURITY.md lists every site the
  app talks to and what each receives.
- Portfolio: the € / $ switch is called "Show in" and explains that it converts at today's rate (returns and the
  currency effect stay those of your account's currency). The holdings list says when hidden holdings are left out
  (its weights then add up to less than 100%).
- The Costs tab names holdings Yahoo has no fund data for, instead of saying "You hold no ETFs".
- My trades: a price far from that day's close (a typo, another currency, a date before a split) gets a warning.
- Connecting Trading 212 explains how to make a read-only key, and that your own trades stay saved meanwhile.
- Free cash flow explains how it is counted (equipment sold is not counted back, so it can be lower than the company's
  own figure). Every dotted label and tile with an explanation opens it from the keyboard too, and long explanations
  wrap at a readable width.
- The box 3 overview (PDF and CSV) writes every number the Dutch way, also the ones inside its labels ("€57.684,00").
- The Earnings page asks Yahoo again only when its stored dates are more than 20 hours old (it asked twice on every
  open).

### Fixed
- Looking up a ticker that does not exist no longer makes the top bar say "Offline" and stop live prices for a while.
- Offline, a stock page opens straight away instead of waiting 6 to 11 seconds for Yahoo and the SEC to time out.
- When Yahoo answers only part of the analyst data, the last full set is kept, so forward P/E, PEG, the price
  target and the Analysts card no longer go empty for a day.
- The Screener and the top bar say which day the prices are from correctly: "Prices of the Nov 13 close" no longer
  shows next to today's prices, and "Live, history to <day>" replaces "Old prices" when prices are live but the
  daily update has not run.
- Tables that open scrolled to the newest year (Financials, Segments, Compare's "Numbers in this chart") no
  longer show a column half hidden under the names ("85.1B" for 385.1B).
- A day without internet no longer leaves companies without a logo for 30 days: logos that could not be
  downloaded because there was no connection are tried again later.
- ETF pages: the price chart was missing in windows narrower than about 1,020 px, and it now uses the same
  scale as a stock's chart (it started at 0, which flattened the line).
- The price change shows its sign in both places: "−9.52 (−2.72%)".
- A company with a share count of 0 in its filings shows no market value instead of $0 (Honeywell Aerospace).
- Dividend streaks: a switch from yearly to quarterly payments no longer counts as a special dividend and a cut
  (McDonald's 18 years of growth is now 50), a payment Yahoo halved around a split no longer breaks the streak
  (Procter & Gamble), and a streak that reaches back to the start of the payment history shows as "63+".
- My trades: a sale of more shares than you held that day is refused (it booked the whole sale as profit), and the
  warnings under the trades are those of the trade you just added (they were one step behind).
- Quarterly payers no longer show "5 times a year" in the dividend calendar, also with dates stored before the update.
- Dividends in the Portfolio calendar say "Raised", "Same" or "Cut" compared with the one before, instead of "Neutral
  result". With your own trades a holding's dividend list says "Ex-date" (it said "Paid", while they are booked on the
  ex-date).
- Sells on a holding's page show the shares and amount without a minus sign, like My trades and the Trades tab
  (Trading 212's sells had one, your own trades' did not).
- Home no longer says "All 0 companies" before there is company data, and the starter pack offer is two plain sentences.
- A buy-below price alert says how far the price has to fall (14.8%) instead of "4217.8%".
- A price alert of 0 or below says it is not saved instead of quietly being ignored.
- A typo such as "appel" no longer offers to load a company called APPEL: it shows Apple.
- Small screens and windows: the year on the Overview's Free cash flow tile is no longer cut off, the Alerts rules show
  their full text, the quiet hours stay on one line, and Compare's chart buttons wrap as one group.

## 1.2.0 (2026-12-02)

- Each copy keeps its own list of companies: the list that copies shared through this repository is gone, so the
  daily update only loads the companies you added yourself.
- A second copy on the same PC (such as a test copy next to the installed app) now notices results too while it is
  open: the 5-minute earnings watch only ran for one copy, so the other never showed the "reported" bar.
- ETFs from other fund companies than SPDR (QQQ, SMH, ...) get their full holdings list and Holdings tab again:
  the SEC changed what its fund-report search accepts.
- Updating a git copy no longer fails over and over when its ratios still need recalculating: the update's
  self-test no longer starts that recalculation (or the daily update) on your data.
- First start: one pop-up at a time (the data download comes before the update question), the Home page offers
  the S&P 500 download right there, the starter pack shows the date of its numbers, and the folder example fits
  your computer (Windows or Mac).
- Your own trades work offline for US shares already in the app: adding one, its price on the day and the
  portfolio value come from the app's own daily prices (split-aware) until Yahoo answers again.
- Importing a broker file (DEGIRO) with the company name in the ticker column now finds the share by its ISIN,
  and a file with 2024-03-15 style dates says "year-month-day" instead of a code.
- Settings in a small window: the section links sit in a row above the settings instead of lying on top of them.
- The top bar shows how fresh the prices are: "Live", or "Offline, closes of Nov 13" / "Old prices" in orange
  when Yahoo does not answer or the daily update has not run, and "Recalculating ratios 40%" while the ratios
  are worked out again after a starter pack or an update.
- Without internet the app no longer hangs: the Ownership tab answers in a few seconds instead of 16, Home's
  index cards right away, and the Dow Jones card has its small chart from the stored closes too.
- Search: "google" finds Alphabet, "facebook" Meta (and other well-known brand names); "apple" no longer lists
  Pineapple or Applied Materials.
- Company names in capitals with a few small letters ("COCA-COLA EUROPACIFIC PARTNERS plc") are written
  normally, and "of", "and", "the" stay small ("Bank of America").
- No more red errors in the browser console for companies without a logo.
- The update pop-up of a copy made with git lists the new release notes instead of the programmers' commit titles.
- Negative numbers use a real minus sign (−1.2B), the stock page says "Net debt 12.3B" instead of "Net cash -12.3B",
  and growth numbers, ratings and the Compare analyst rows show one decimal instead of two.
- Home: "Biggest moves" says it covers all companies in the app (not only yours).
- Compare: the latest numbers at the end of the lines no longer sit on top of each other, and the tables that
  scroll sideways show a soft edge instead of a column that looks cut off.
- Alerts > Rules fits a small window (below about 1000 pixels the list ran off the side).
- ETFs page without internet: the change column shows the last stored day ("Last day") instead of staying empty.
- Less small print: the explanations under the Earnings calendar, the Compare chart and some Portfolio tabs sit
  behind a "How to read this" button.
- Earnings page and Home's "Coming up": US shares in your portfolio now count (they were missing, so the page
  stayed empty for a portfolio of your own trades).
- Data from the first starter pack gets its missing operating income (J&J, Lilly, Exxon, IBM and about 120 more)
  worked out from the stored lines at the next start, so their operating margin and related ratios show.
- Gross, operating and EBITDA margins above 100% (an incomplete revenue line, mostly REITs) are left blank instead
  of showing an impossible number.
- Notes per stock: the note button on a stock page keeps your own note (why you own it, what to watch for); it
  shows under the name, and on the Watchlist where the list has no note of its own.
- Dividends tab: before the company announces the next dividend, the expected date (the last one plus the usual
  time between payments) shows under the last ex-dividend date.
- Search (Ctrl+K) also finds sectors and industries ("semiconductors", "banks").
- The code is now open source: github.com/nielstroep5-creator/stock-terminal (MIT licence).

## 1.1.0 (2026-11-25)

- Sectors page (under Screener): every sector and industry with its companies, the median valuation, margins,
  growth and returns, and each company's rank inside its group ("#3/24"). A stock's Overview shows where it
  ranks in its industry and sector; Sector and Industry in its profile link to these pages.
- Settings > Data and accounts > Data folder: which folder this copy uses for your data, with a button to open it.
  A test copy (the code folder) says "TEST" next to the name and in the window title, so it can't be mixed up
  with the installed app.
- Ownership tab on the stock page: insider trades from the SEC's Form 4 filings (buys and sales per month, every
  trade with price and value), the largest institutional holders, and which famous investors (Buffett, Ackman,
  Burry, ...) hold the stock according to their 13F reports, with what they bought or sold last quarter.
  A fund without a recent 13F report is listed last and marked "old".
  A new alert tells you when an insider buys a stock you own or watch.
- Data from a starter pack or another copy made by an older version gets its ratios recalculated once, in the
  background, at the next start (this fills the 3/5/10-year growth numbers that the first starter pack lacked).
- Your own trades (without Trading 212) now also work on the box 3 tax page (amounts in euros, also for a
  portfolio kept in dollars) and in the Costs tab (the fees on your trades).

## 1.0.0 (2026-11-25)

The first release: everything built so far, made ready for anyone to install.

**Companies**
- Every US company that files with the SEC: search by name or ticker, a click loads it.
- Stock page: Overview (price chart, key stats, news), Financials, Segments, Ratios, Valuation,
  Estimates (analysts) and Dividends, annual, quarterly and TTM, back to 2009.
- All numbers in US dollars, also for foreign companies (form 20-F, e.g. ASML).
- Data checks: each company's numbers are compared with Yahoo; a data-quality card shows the result.

**Tools**
- Screener with about 75 numbers per company, saved screens.
- Compare: chart any number (revenue growth, margins, price, ...) for several companies side by side.
- DCF on the Valuation tab: fair value per share from your own growth and discount rate, the growth today's
  price assumes (reverse DCF), and a table of what happens if you are a bit off. Your numbers are remembered.
- Watchlists, ETF pages with holdings, home screen with the market and your lists.
- Earnings page: when the companies on your watchlists and in your portfolio report next (week view or a list with
  estimates), and past surprises (reported EPS against the estimate, beat rate, share price reaction).
- Portfolio from Trading 212 (holdings, history, allocation, X-ray, calendar) and a Dutch box 3 tax overview.
- Portfolio without Trading 212: add your own buys and sells, or import your broker's CSV export. Holdings,
  dividends (worked out from Yahoo) and the comparison with the S&P 500 work the same.
- Alerts in the app and on your phone (price limits, big moves, results, dividends, analysts), and a
  morning or weekly summary.

**Data**
- Free sources only: SEC EDGAR and Yahoo Finance, no account or API key.
- Daily update at 07:00 and a check for new results every 5 minutes on results days.
- Starter pack: the S&P 500 ready in minutes instead of hours.
- After a stock split, the company is recalculated the same day, so market cap, EPS and P/E stay right (before, the
  numbers waited for the next quarterly report); a split the numbers missed shows as a market cap warning.

**The app**
- A real app: Stock Terminal.exe with a Windows installer (no Python needed), Stock Terminal.app for Mac.
  Your data lives in your own user folder and survives updates and reinstalling.
- Company data in one click on a new install: get the S&P 500 (starter pack from the download page) or use the
  data of another Stock Terminal copy on your computer. Offered after the welcome screen, and in Settings > Data.
- Report a problem (Settings > About, or "Report this" on an error page): a short report with the version and the
  last errors, to copy or send on GitHub. You see everything in it first; nothing is sent by itself.
- A download page with the newest version for Windows and Mac. Every build is installed on a clean Windows PC
  and loads a company before it is published.
- Settings > About: your version, "Check for updates" and "Update now" (downloads, tests and installs the new
  version, then restarts the app); a pop-up at start when a newer version is available (can be skipped or turned off).
