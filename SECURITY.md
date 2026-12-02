# Security and privacy

Stock Terminal runs on your own computer and keeps your data there: the database, your settings, watchlists,
portfolio, trades and alerts are files in your data folder (Settings > Data and accounts shows where). There is no
Stock Terminal server, no account and no tracking.

## Reporting a problem

If you find a security problem, please do not open a public issue. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/nielstroep5-creator/stock-terminal/security/advisories/new).
We will answer as soon as we can.

## What the app sends, and to whom

The app only asks outside sites for public data. This is the complete list:

| Site | What for | What it receives |
|---|---|---|
| SEC EDGAR (sec.gov) | Financial reports, the company list, insider and fund filings | The ticker or company number asked for, and **your contact email**, which the SEC requires in every request |
| Yahoo Finance | Prices, dividends, splits, analyst data, news, fund data, looking up a symbol | The ticker asked for; when you import a broker file, the ISIN codes of shares the app does not know yet |
| GitHub (github.com, api.github.com) | Checking for a new version, the starter pack download | Nothing about you (the app's version number) |
| GitHub logo set (raw.githubusercontent.com, nvstly/icons) | Company logos | The ticker |
| Google's website-icon service (google.com/s2/favicons) | A logo when the logo set has none | The company's website address |
| Wikipedia | The list of S&P 500 / 400 companies, when you load one of those lists | Nothing about you |
| State Street (ssga.com) | The daily holdings file of SPDR ETFs | The ETF's ticker |
| OpenFIGI (api.openfigi.com) | Turning the CUSIP codes in an ETF's SEC holdings report into tickers | Those CUSIP codes (public data of the fund, never your holdings) |
| ntfy (ntfy.sh, or your own server) | Only when you turn on phone alerts | The alert text, on the topic name you chose |
| Trading 212 | Only when you link your account | Your read-only API key, to read your own holdings and trades |

Your portfolio, trades, notes, watchlists and settings are never sent anywhere. "Report a problem" (Settings > About)
shows you the report first and only sends it when you choose to open it as a GitHub issue; emails and user names are
taken out of it.

## The local server

The app window talks to a small server on your own computer (127.0.0.1). It does not accept connections from other
computers, and it answers only the app itself: a web page you visit cannot call it to read or change your data.
