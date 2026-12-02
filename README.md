<p align="center"><img src="docs/icon.png" width="72" alt=""></p>

<h1 align="center">Stock Terminal</h1>

<p align="center">
A free stock research app for your own computer.<br>
The financials of every US listed company, a screener, side-by-side charts, watchlists and alerts,<br>
built on free public data. No account, no subscription, no API keys.
</p>

<p align="center">
<a href="https://github.com/nielstroep5-creator/stock-terminal/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/nielstroep5-creator/stock-terminal?label=download"></a>
<a href="https://github.com/nielstroep5-creator/stock-terminal/actions/workflows/selftest.yml"><img alt="Self-test" src="https://github.com/nielstroep5-creator/stock-terminal/actions/workflows/selftest.yml/badge.svg"></a>
<a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-blue"></a>
</p>

<p align="center">
<a href="https://github.com/nielstroep5-creator/stock-terminal/releases/latest"><b>Download for Windows or Mac</b></a> ·
<a href="https://nielstroep5-creator.github.io/stock-terminal/">Website</a> ·
<a href="CHANGELOG.md">What's new</a> ·
<a href="CONTRIBUTING.md">Contribute</a>
</p>

<p align="center"><img src="docs/screenshots/stock-page.png" alt="A company page: price chart, valuation, growth and financial highlights" width="900"></p>

## What it does

- **Every US company.** Income statement, balance sheet, cash flow, segments, ratios and valuation, annual,
  quarterly and TTM, back to 2009, straight from the SEC filings. All numbers in US dollars. Foreign companies that
  file US-style statements (20-F in US GAAP, such as ASML) get their annual numbers converted to dollars; those that
  file under IFRS (such as TSMC) show prices, dividends and analyst data only, for now.
- **Compare.** Chart any number (revenue growth, margins, ROIC, P/E, price) for several companies side by
  side, with analyst estimates for the years ahead. Save your charts and export them.
- **Screener.** Filter on about 75 numbers per company, start from ready-made screens and save your own.
- **Watchlists, alerts and a portfolio.** Price limits, big moves, results and dividend changes, in the app and on
  your phone. Link a Trading 212 account, import a DEGIRO export, or type your own trades. The Tax page works out
  the Dutch wealth tax (box 3) on your holdings; outside the Netherlands you can ignore it.
- **ETFs, dividends, earnings calendar, sectors, insiders and big investors.**
- **Your data stays yours.** Everything is stored on your own computer. No account, no tracking.

<p align="center"><img src="docs/screenshots/compare.png" alt="Compare: revenue and operating margin of two companies over time" width="700"></p>

<p align="center"><img src="docs/screenshots/screener.png" alt="Screener with ready-made screens and filters" width="900"></p>

<p align="center"><img src="docs/screenshots/portfolio.png" alt="Portfolio: total value, return and performance against the S&P 500" width="800"></p>

<p align="center"><img src="docs/screenshots/alerts.png" alt="Alert rules: price limits, daily moves, results, dividends and analysts, also on your phone" width="800"></p>

## Install

**Needs:** Windows 10 or 11 (64-bit), or a Mac with an Apple chip (M1 or newer; Intel Macs can
[run from source](#run-from-source)). About 3 GB of free disk space for the S&P 500 (the database is about 2 GB), and an internet connection for
new prices and filings (what is stored opens offline).

1. Download the newest version from [Releases](https://github.com/nielstroep5-creator/stock-terminal/releases/latest):
   `Stock-Terminal-Setup-*.exe` for Windows, or `Stock-Terminal-*-mac.zip` for a Mac.
2. **Windows** may warn about an unknown publisher (the app is not code-signed): click **More info**, then
   **Run anyway**.
   **Mac:** unzip, drag Stock Terminal to Applications and open it. macOS says it cannot check the app: open
   **System Settings > Privacy & Security**, scroll down and click **Open Anyway** (once).
3. Enter an email address on first start. The SEC asks every tool for a contact address: it is sent along with every
   request to the SEC, and nowhere else.
4. On Home, click **Get the S&P 500** for a ready-made starter pack, or search any company to load it.

**Updates.** On Windows the app updates itself (Settings > About > Update now). On a Mac it tells you when a new
version is out; download it from Releases and replace the app. Either way your data and settings stay.
The daily update (new prices and filings at 07:00) and the earnings watch run by themselves on both.

Problems? In the app: Settings > About > **Report a problem**, or [open an issue](https://github.com/nielstroep5-creator/stock-terminal/issues/new/choose).

### Where your data lives

| | Windows | Mac |
|---|---|---|
| The app | `%LOCALAPPDATA%\Programs\Stock Terminal` | `/Applications/Stock Terminal.app` |
| Your data (database, settings, portfolio, logs) | `%LOCALAPPDATA%\Stock Terminal\data` | `~/Library/Application Support/Stock Terminal/data` |

Settings > Data and accounts shows the folder and opens it. A copy run from source keeps its data in its own `data`
folder.

### Uninstall

- **Windows:** Settings > Apps > Stock Terminal > Uninstall. This removes the app and its two scheduled tasks; your
  data folder stays, so delete it too if you want everything gone.
- **Mac:** drag Stock Terminal from Applications to the Bin, and delete `~/Library/Application Support/Stock Terminal`
  and the two `com.stockterminal.*.plist` files in `~/Library/LaunchAgents` (the daily update and the earnings watch).

### Questions

- **Is it free?** Yes, and it stays free: the data comes from free public sources and the code is MIT licensed.
- **Does it send my portfolio anywhere?** No. It asks the SEC, Yahoo Finance and a few other sites for public data
  (see [SECURITY.md](SECURITY.md) for the full list); your holdings, trades and settings stay on your computer.
- **Why is a number different from another website?** Sites define lines differently (adjusted EPS, free cash flow).
  Each company page has a Data quality card that compares the main numbers with Yahoo Finance and says where they
  differ; Data health lists numbers that look wrong.
- **Non-US stocks?** Prices, dividends and analyst data for anything on Yahoo Finance; full financials for companies
  that file with the SEC (see above).

## Where the data comes from

- [SEC EDGAR](https://www.sec.gov/edgar): every XBRL financial fact companies file, turned into standard line
  items by rules that work for all companies (no per-company tweaks).
- Yahoo Finance (through [yfinance](https://github.com/ranaroussi/yfinance)): prices, dividends, splits, analyst
  estimates, news.

> **Not investment advice.** All numbers are processed automatically from free sources and can be late or wrong.
> Check important numbers in the company's own reports.

## Run from source

Windows: install [Python 3.12](https://www.python.org/downloads/) and [Git](https://git-scm.com/download/win), then

```
git clone https://github.com/nielstroep5-creator/stock-terminal.git
cd stock-terminal
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

and double-click **Start Stock Terminal.bat**.

macOS or Linux: install Python 3.12 and Git, then

```
git clone https://github.com/nielstroep5-creator/stock-terminal.git
cd stock-terminal
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

and double-click **Start Stock Terminal.command** (macOS), or run `.venv/bin/python -m stockterminal.app --serve`
and open http://127.0.0.1:8765 in a browser (Linux). A copy made this way
follows the newest development code; the installer only gets finished releases.
How the code is organised: [DEVELOPING.md](DEVELOPING.md).

## Stable releases and development

- `master` is where development happens. Every change goes through the self-test on GitHub.
- Finished versions are tagged (`v1.0.0`, `v1.1.0`, ...) and published under Releases. The installed app only
  updates to those.
- Test versions (`v1.1.0-rc1`) are published as pre-releases for people who want to try them first.

## Credits and licence

Built by Niels ([@nielstroep5-creator](https://github.com/nielstroep5-creator)) and TvR, with Claude.
Free and open source under the [MIT licence](LICENSE).
