"""Quick self-test: does the app still start and answer? Run before every push.

    python -m stockterminal.selftest           # or double-click "Run self-test.bat"

Checks (about 10-20 seconds, no internet needed):
  1. every Python file compiles and every module imports
  2. no data, contact email or PC-specific path is committed to git
  3. the screen (stockterminal/app/static/new, built from ui/) is complete and not older than its source
  4. the local server starts and its pages / API answer without errors; checks that need data
     (a stock, an ETF) use whatever is in this PC's database and are skipped when it is empty

Exit code 0 = all good, 1 = something is broken (the lines marked FAIL say what).
"""
import hashlib
import importlib
import json
import pkgutil
import py_compile
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "stockterminal"
results = []


def check(name, fn):
    t = time.time()
    try:
        note = fn()
        results.append((True, name))
        print(f"  ok    {name}" + (f"  ({note})" if note else "") + f"  [{time.time() - t:.1f}s]")
    except Exception as e:  # noqa: BLE001
        results.append((False, name))
        print(f"  FAIL  {name}: {type(e).__name__}: {e}")


def version_notes():
    """The version in stockterminal/__init__.py is MAJOR.MINOR.PATCH (optionally -dev, -rc1, ...) and
    CHANGELOG.md has a section for it, so every release ships with its notes."""
    from stockterminal import __version__ as v
    m = re.fullmatch(r"(\d+\.\d+\.\d+)(-(dev|rc\d+))?", v)
    if not m:
        raise RuntimeError(f"version {v!r} is not like 1.2.3, 1.2.3-dev or 1.2.3-rc1")
    notes = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    if not re.search(rf"^## {re.escape(m.group(1))}\b", notes, re.M):
        raise RuntimeError(f"CHANGELOG.md has no '## {m.group(1)}' section")
    if not (ROOT / "LICENSE").exists():
        raise RuntimeError("LICENSE file missing")
    from . import release_notes                       # the GitHub release and the update pop-up read the same notes
    body = release_notes.release_body(v)
    top, total = release_notes.highlights(body)
    if not top or total < len(top) or any(line.startswith("  ") for line in body.splitlines()):
        raise RuntimeError("the release notes of this version cannot be read back (release_notes.py)")
    return v


def compile_all():
    files = list(PKG.rglob("*.py"))
    for f in files:
        py_compile.compile(str(f), doraise=True)
    return f"{len(files)} files"


def import_all():
    n = 0
    for m in pkgutil.walk_packages([str(PKG)], "stockterminal."):
        if m.name.endswith(".selftest"):
            continue
        importlib.import_module(m.name)
        n += 1
    return f"{n} modules"


def git_files():
    git = shutil.which("git")
    if not git or not (ROOT / ".git").exists():
        return "skipped: not a git folder"
    files = subprocess.run([git, "ls-files"], cwd=ROOT, capture_output=True, text=True).stdout.splitlines()
    bad = [f for f in files if f.startswith("data/") or f == "sec_contact.txt" or f.endswith((".db", ".zip"))]
    if bad:
        raise RuntimeError("must not be in git: " + ", ".join(bad[:5]))
    # paths of one PC (C:\Users\..., /home/..., /Users/...) in code
    pc = re.compile(r"[A-Za-z]:\\\\?Users\\\\?|/home/[a-z]|/Users/[A-Za-z]")
    hits = []
    for f in files:
        if (f.endswith((".py", ".js", ".ts", ".tsx", ".bat", ".command", ".html", ".css")) and "vendor/" not in f
                and "static/new/" not in f and not f.endswith("selftest.py")):      # static/new is built from ui/
            text = (ROOT / f).read_text(encoding="utf-8", errors="ignore")
            if pc.search(text):
                hits.append(f)
    if hits:
        raise RuntimeError("a path of one PC in: " + ", ".join(hits))
    # secrets and personal email addresses: the repository is public
    secret = re.compile(r"gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[abp]-[A-Za-z0-9-]{10,}"
                        r"|-----BEGIN [A-Z ]*PRIVATE KEY-----"
                        r"|[A-Za-z0-9._%+-]+@(gmail|hotmail|outlook|live|yahoo|icloud|proton|protonmail)\.[a-z.]{2,}", re.I)
    leaks = []
    for f in files:
        if f.endswith((".png", ".ico", ".icns", ".woff", ".woff2", ".svg")) or f.endswith("selftest.py"):
            continue
        p = ROOT / f
        if p.is_file() and _has_match(p, secret):
            leaks.append(f)
    if leaks:
        raise RuntimeError("a key, token or personal email address in: " + ", ".join(leaks[:5]))
    return f"{len(files)} tracked files"


def _has_match(path, pattern):
    try:
        return bool(pattern.search(path.read_text(encoding="utf-8", errors="ignore")))
    except OSError:
        return False


NEW_UI = PKG / "app" / "static" / "new"
UI_INPUTS = ("src", "index.html", "package.json", "vite.config.ts")     # the same list as ui/scripts/hash.mjs


def ui_source_hash():
    """The fingerprint ui/scripts/hash.mjs writes into build.json, computed the same way."""
    ui = ROOT / "ui"
    files = []
    for i in UI_INPUTS:
        p = ui / i
        files += [f for f in p.rglob("*") if f.is_file()] if p.is_dir() else [p]
    h = hashlib.sha256()
    for rel, f in sorted((f.relative_to(ui).as_posix(), f) for f in files):
        h.update((rel + "\n").encode())
        h.update((f.read_bytes().decode("utf-8").replace("\r", "") + "\n").encode())
    return h.hexdigest()


def new_ui():
    """The new design is served from built files that are in git (so nobody needs Node.js to start the app).
    They must be complete, and rebuilt after every change in ui/ (cd ui, npm install, npm run build)."""
    page = NEW_UI / "index.html"
    if not page.exists():
        raise RuntimeError("stockterminal/app/static/new/index.html is missing: run `npm run build` in ui/")
    refs = re.findall(r'(?:src|href)="/static/new/([^"]+)"', page.read_text(encoding="utf-8"))
    missing = [r for r in refs if not (NEW_UI / r).exists()]
    if not refs or missing:
        raise RuntimeError("the page points at files that are missing: " + (", ".join(missing) or "no files at all"))
    if not (ROOT / "ui" / "src").exists():
        return f"{len(refs)} files, source folder ui/ not here: freshness not checked"
    built = json.loads((NEW_UI / "build.json").read_text(encoding="utf-8")).get("source")
    if built != ui_source_hash():
        raise RuntimeError("ui/ changed after the last build: run `npm run build` in ui/ and commit stockterminal/app/static/new")
    return f"{len(refs)} files, built from the current ui/ source"


def server():
    import requests
    import uvicorn

    os.environ["STOCKTERMINAL_SELFTEST"] = "1"     # no daily update or ratio recalculation from this test server
    from .app.server import app
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    for _ in range(200):
        if srv.started:
            break
        time.sleep(0.05)
    if not srv.started:
        raise RuntimeError("server did not start")
    base = f"http://127.0.0.1:{port}"
    done = []

    def get(path, timeout=30):
        try:
            r = requests.get(base + path, timeout=timeout)
        except requests.exceptions.ReadTimeout:
            raise RuntimeError(f"{path} took longer than {timeout} s") from None
        if r.status_code != 200:
            raise RuntimeError(f"{path} -> HTTP {r.status_code}: {r.text[:200]}")
        done.append(path)
        return r

    try:
        get("/")
        if get("/old").url.endswith("/old"):                 # bookmarks of the removed old screen
            raise RuntimeError("/old does not lead to the app")
        page = get("/new").text                              # the screen and the files it loads
        refs = re.findall(r'(?:src|href)="(/static/new/[^"]+)"', page)
        if not refs:
            raise RuntimeError("/new does not give the new design")
        for r in refs:
            get(r)
        get("/api/settings")
        for bad in ({"Host": "evil.example"}, {"Origin": "https://evil.example"}):    # a web page elsewhere gets nothing
            if requests.get(base + "/api/settings", headers=bad, timeout=10).status_code != 403:
                raise RuntimeError(f"the server answered a call from another site ({bad})")
        prev_hosts = os.environ.get("STOCKTERMINAL_ALLOWED_HOSTS")
        os.environ["STOCKTERMINAL_ALLOWED_HOSTS"] = "https://cloud.example.ts.net"
        try:
            if requests.get(base + "/api/settings", headers={"Host": "cloud.example.ts.net", "Origin": "https://cloud.example.ts.net"}, timeout=10).status_code != 200:
                raise RuntimeError("STOCKTERMINAL_ALLOWED_HOSTS did not allow the configured host")
            if requests.get(base + "/api/about", headers={"Host": "cloud.example.ts.net"}, timeout=10).json().get("kind") != "cloud server":
                raise RuntimeError("/api/about did not report kind='cloud server' when STOCKTERMINAL_ALLOWED_HOSTS is set")
            if requests.get(base + "/api/settings", headers={"Host": "evil.example"}, timeout=10).status_code != 403:
                raise RuntimeError("STOCKTERMINAL_ALLOWED_HOSTS allowed an unlisted host")
        finally:
            if prev_hosts is None:
                os.environ.pop("STOCKTERMINAL_ALLOWED_HOSTS", None)
            else:
                os.environ["STOCKTERMINAL_ALLOWED_HOSTS"] = prev_hosts
        if requests.get(base + "/api/settings", headers={"Origin": "http://localhost:5173"}, timeout=10).status_code != 200:
            raise RuntimeError("the server refused the screen's own development server")
        get("/api/about")                    # Settings > About: version
        get("/api/t212/sync")                # its sync status (also no internet)
        pf = get("/api/portfolio").json()    # Portfolio page from the database (live=0: no internet)
        if pf.get("positions"):              # and one holding's own page
            get("/api/portfolio/holding/" + pf["positions"][0]["t212_ticker"])
        get("/api/portfolio/history?refresh=0")   # its chart, from stored prices only
        get("/api/portfolio/own")            # your own trades (without Trading 212)
        get("/api/portfolio/allocation")     # its allocation tab, from stored data only
        get("/api/portfolio/xray")           # its X-ray tab, from stored data only
        get("/api/portfolio/calendar")       # its calendar tab, from stored data only
        get("/api/portfolio/costs")          # its costs tab, from stored data only
        get("/api/portfolio/analysis")       # its analysis tab, from stored data only
        get("/api/tax")                      # the box 3 page, from stored data only
        get("/api/alerts")                   # the Alerts page and the bell, from stored data only
        get("/api/alerts?light=1&limit=8&q=a&kind=earnings&origin=watchlist&unread=1")   # the bell, Home, the feed's filters
        get("/api/alerts/stocks")            # Rules: Your stocks
        get("/api/alerts/stock/AAPL")        # the bell on a stock page
        get("/api/t212/status")              # Trading 212 link (no internet: only reads the local file)
        cos = get("/api/companies").json()
        get("/api/etfs")
        get("/api/fields")
        # the Screener page, from stored data only. Its first answer builds the table of every company (about
        # 8 s for the S&P 500, much longer while the PC is busy starting the app), so it gets more time
        get("/api/screener", timeout=180)
        get("/api/sectors")                  # the Sectors page, from the same table
        for wl in get("/api/watchlists").json()["lists"][:3]:   # your watchlists, from stored data only
            get(f"/api/watchlists/{wl['id']}/rows")
            get(f"/api/watchlists/{wl['id']}/events")
        stock = next((c["ticker"] for c in cos if c.get("ticker")), None)
        if stock:                                   # pages of one company from this PC's database
            for p in (f"/api/company/{stock}", f"/api/statements/{stock}?period=FY", f"/api/metrics/{stock}?period=FY",
                      f"/api/valuation/{stock}", f"/api/dcf/{stock}", f"/api/prices/{stock}", f"/api/analyst/{stock}",
                      f"/api/fields?tickers={stock}", f"/api/series?tickers={stock}&field=item:revenue&period=FY",
                      f"/api/estimates_annual?tickers={stock}", f"/api/compare_table?tickers={stock}", f"/api/earnings/{stock}"):
                get(p)
        # Compare: saved charts, links and Home blocks name their numbers by key, so those keys must stay
        keys = {f["key"] for g in get("/api/fields").json() for f in g["fields"]}
        gone = [k for k in COMPARE_KEYS if k not in keys]
        if gone:
            raise RuntimeError(f"numbers that saved Compare charts use are gone from /api/fields: {gone}")
        if stock:
            # an unknown number (an old or edited link) gives no data, not an error; Add peers answers
            if get(f"/api/series?tickers={stock}&field=val:no_such_number&period=FY").json() != {stock: []}:
                raise RuntimeError("/api/series gave data for a number that does not exist")
            get(f"/api/peers?tickers={stock}")
        etfs = get("/api/etfs").json()
        etf = next((e.get("ticker") for e in etfs if isinstance(e, dict) and e.get("ticker")), None)
        if etf:
            get(f"/api/etf/{etf}")
        note = f"{len(done)} requests" + (f", stock {stock}" if stock else ", no companies in the database: data checks skipped")
        return note + (f", ETF {etf}" if etf else "")
    finally:
        srv.should_exit = True


def exports():
    """The PDF writer makes a valid file, and the box 3 export works on this PC's data (in memory, no files written)."""
    from . import pdf, tax
    doc = pdf.Pdf("selftest")
    doc.heading("Test € é")
    doc.table([("A", 100, "l"), ("B", 50, "r")], [["x", "1"]] * 80, bold_rows={0})
    raw = doc.output()
    assert raw.startswith(b"%PDF-") and raw.rstrip().endswith(b"%%EOF") and raw.count(b"/Type /Page ") >= 2, "PDF writer output is broken"
    # the page's own words in the box 3 overview are written the Dutch way, like its amounts
    got = tax._nl_text("Tax-free (2 × €57,684.00), 6.04% on average, 1 Jan 2026, version 1.3.0")
    assert got == "Tax-free (2 × €57.684,00), 6,04% on average, 1 Jan 2026, version 1.3.0", got
    d = tax.build()
    if d.get("empty"):
        return "PDF writer ok, no Trading 212 data: box 3 export skipped"
    year = max(int(y) for y in d["years"])
    for fmt in ("csv", "pdf"):
        name, raw = tax.export(year, fmt, {})
        assert raw and name, f"empty {fmt} export"
    return f"PDF writer ok, box 3 {year} as CSV and PDF"


def earnings():
    """The earnings watch reads revenue and EPS from a press release table, keeps only numbers that fit the
    expectation, and writes the alert text (offline, no database)."""
    from . import earnings_watch as ew
    html = ("<p>($ in millions, except per share data)</p><table><tr><td>Revenue</td><td>$</td><td>57,006</td></tr>"
            "<tr><td>Diluted earnings per share</td><td>$</td><td>1.30</td></tr></table>"
            "<p>Non-GAAP</p><table><tr><td>Revenue</td><td>$ 57,006</td></tr><tr><td>Diluted earnings per share</td><td>$ 1.32</td></tr></table>")
    exp = dict(eps=1.25, revenue=54.9e9)
    got = ew.press_numbers(ew.parse_press_release(html), exp)
    assert got == dict(revenue=57006e6, eps_adj=1.32, eps_gaap=1.30), got
    assert "revenue" not in ew.press_numbers(ew.parse_press_release(html), dict(eps=1.25, revenue=5.49e9)), "wrong unit accepted"
    s = ew.summary(dict(expect=exp, result={f"pr_{k}": v for k, v in got.items()}, official=None))
    assert s and s[0] == "beat" and "+3.8%" in s[1] and "+5.6%" in s[1], s
    return "press release table read, wrong unit refused, alert text ok"


def alert_checks():
    """The alert checks with made-up prices (in memory, no internet, nothing saved): price limits fire once and re-arm,
    daily moves (close and during the day), the dividend rule (a smaller interim dividend is no cut), old per-stock
    settings keys, quiet hours across midnight, the phone: one message per stock per day except limits and results, and
    when the morning summary is due."""
    import datetime as dt
    import sqlite3
    from . import alerts as al
    from . import db as dbm
    conn = sqlite3.connect(":memory:")
    conn.executescript(dbm.SCHEMA)
    dbm._migrate(conn)
    assert al.normalize_stock_prefs({"AAPL_US_EQ|below": 150, "wl:AAPL|below": 140, "wl:tsla|off": "move", "VWCEd_EQ|above": 9,
                                     "BRK_B_US_EQ|above": 500, "NVDA|below": None}) == \
        {"AAPL|below": 150, "TSLA|off": "move", "VWCEd_EQ|above": 9, "BRK.B|above": 500}, "old settings keys"
    rules = dict(al.DEFAULTS, ntfy_topic="test", quiet_on=False)
    per = {"NVDA": {"below": 100}, "KO": {"move": 2}}
    now = dt.datetime(2026, 11, 18, 15, 40)
    new = []
    add = al._adder(conn, per, now, new)
    t = dict(t212_ticker="NVDA_US_EQ", sid="NVDA", ticker="NVDA", name="NVIDIA", yahoo="NVDA", currency="USD", price=120, etf=False,
             origin="portfolio", held=12, live=dict(price=95, change=-0.07, day="2026-11-18", state="REGULAR", at="15:39"))
    al._limits(conn, t, rules, per, now, add)
    al._limits(conn, t, rules, per, now + dt.timedelta(minutes=5), add)
    assert [n["kind"] for n in new] == ["limit"] and "$95.00 at 15:39, −7.0% today" in new[0]["body"] \
        and "You hold 12 shares ($1,140.00)." in new[0]["body"], new
    t["live"]["price"] = 101                          # back, but not 2% past the limit: still not armed
    al._limits(conn, t, rules, per, now + dt.timedelta(minutes=10), add)
    t["live"]["price"] = 103                          # armed again
    al._limits(conn, t, rules, per, now + dt.timedelta(minutes=15), add)
    t["live"]["price"] = 99
    al._limits(conn, t, rules, per, now + dt.timedelta(minutes=20), add)
    assert [n["kind"] for n in new] == ["limit", "limit"], f"re-arming: {new}"
    al._move_today(t, rules, per, add)
    assert new[-1]["kind"] == "move" and "today" in new[-1]["title"], new[-1]
    t["live"]["state"] = "POST"                       # the morning check: same day, same key, nothing new
    conn.execute("INSERT INTO pf_prices VALUES ('NVDA','2026-11-17',103,103,NULL), ('NVDA','2026-11-18',95.79,95.79,NULL)")
    n = len(new)
    al._move(conn, t, rules, per, "2026-11-19", add)
    assert len(new) == n, "the close repeated the move of the day"
    ko = dict(t, t212_ticker="KO_US_EQ", sid="KO", ticker="KO", name="Coca-Cola", yahoo="KO",
              live=dict(price=60, change=-0.025, day="2026-11-18", state="POST", at="22:00"))
    al._move(conn, dict(ko, origin="watchlist"), rules, per, "2026-11-18", add)
    assert new[-1]["title"].startswith("Coca-Cola −2.5%") and "for this stock" in new[-1]["body"], "own move % per stock"
    interim = [["2024-05-01", 0.5], ["2024-11-01", 1.0], ["2025-05-01", 0.5], ["2025-11-01", 1.0], ["2026-05-01", 0.55]]
    assert al.dividend_change(interim)[0] == 0, "a smaller interim dividend counted as a cut"
    cut = [["2025-02-01", 0.51], ["2025-05-01", 0.51], ["2025-08-01", 0.51], ["2025-11-01", 0.51], ["2026-02-01", 0.43]]
    assert al.dividend_change(cut)[0] < -0.15, "a real cut was missed"
    r = dict(rules, quiet_on=True, quiet_from="22:00", quiet_to="07:00")
    assert al._quiet(r, dt.datetime(2026, 1, 1, 23, 30)) and al._quiet(r, dt.datetime(2026, 1, 1, 6, 59)) \
        and not al._quiet(r, dt.datetime(2026, 1, 1, 7, 0)), "quiet hours across midnight"
    sent = []
    real_push = al.push
    links = []
    al.push = lambda rules, title, body, **k: (sent.append(title), links.append(k.get("click")))
    try:
        conn.execute("UPDATE pf_alerts SET pushed='2026-11-18 09:00' WHERE kind='limit'")   # one message today already
        conn.execute("""INSERT INTO pf_alerts (key, created, kind, t212_ticker, ticker, name, title, body, level, push) VALUES
                        ('earnings|NVDA_US_EQ|2026-11-18','2026-11-18 22:10','earnings','NVDA_US_EQ','NVDA','NVIDIA','NVIDIA results: beat','x',2,1)""")
        conn.execute("UPDATE pf_alerts SET pushed=NULL WHERE kind='move'")
        al.send_pending(conn, rules, dt.datetime(2026, 11, 18, 22, 15), [])
        assert "NVIDIA results: beat" in sent and not any(x.startswith("NVIDIA −") for x in sent), f"phone cap: {sent}"
        assert links[sent.index("NVIDIA results: beat")] == "https://finance.yahoo.com/quote/NVDA", f"phone link: {links}"
        assert conn.execute("SELECT pushed FROM pf_alerts WHERE kind='move' AND t212_ticker='NVDA_US_EQ'").fetchone()[0] == "no"
    finally:
        al.push = real_push
    assert al._results_alert(conn, "NVDA_US_EQ", "2026-11-19"), "results alert a day apart not found"
    assert al._results_alert(conn, "wl:NVDA", "2026-11-19", ticker="NVDA"), "results alert across watchlist/portfolio not found"
    # Regression: send_pending must commit pushed state immediately so callers that close conn (earnings_watch)
    # never re-send the same ntfy notification every 5 minutes.
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "alerts_persist.db"
        c0 = sqlite3.connect(p)
        c0.executescript(dbm.SCHEMA)
        dbm._migrate(c0)
        c0.execute("""INSERT INTO pf_alerts (key, created, kind, t212_ticker, ticker, name, title, body, level, push) VALUES
                      ('earnings|AVGO_US_EQ|2026-12-09','2026-12-09 22:10','earnings','AVGO_US_EQ','AVGO','Broadcom','Broadcom results: beat','x',2,1)""")
        c0.commit()
        c0.close()
        sent2 = []
        al.push = lambda rules, title, body, **k: sent2.append(title)
        try:
            c1 = sqlite3.connect(p)
            try:
                assert al.send_pending(c1, rules, dt.datetime(2026, 12, 9, 22, 15), []) == 1
            finally:
                c1.close()                                # intentionally no c1.commit()
            c2 = sqlite3.connect(p)
            try:
                assert al.send_pending(c2, rules, dt.datetime(2026, 12, 9, 22, 20), []) == 0
            finally:
                c2.close()
        finally:
            al.push = real_push
        assert sent2 == ["Broadcom results: beat"], f"duplicate ntfy push after close: {sent2}"
    e = dict(earnings=["2026-11-20"])
    al._earnings(conn, dict(t, name="Tesla", t212_ticker="wl:TSLA"), e, rules, "2026-11-18", add)
    assert new[-1]["body"].startswith("No analyst estimates"), new[-1]
    from . import summary                             # morning summary: when it is due (summary.py)
    r = dict(rules, sum_daily=True, sum_weekly=True, sum_weekday=0, quiet_on=True, quiet_from="22:00", quiet_to="07:00")
    mon = dt.datetime(2026, 11, 23, 7, 5)
    assert summary.due(conn, r, mon) == "weekly" and summary.due(conn, r, mon.replace(hour=6)) is None, "summary: weekly / quiet hours"
    assert summary.due(conn, dict(r, quiet_on=False), mon.replace(hour=2)) is None, "summary at night (quiet hours off)"
    al._set_state(conn, "summary_week", "2026-W48")
    assert summary.due(conn, r, mon) == "daily", "summary: daily after the weekly"
    al._set_state(conn, "summary_day", "2026-11-23")
    assert summary.due(conn, r, mon) is None and summary.due(conn, dict(r, sum_weekly=False), dt.datetime(2026, 11, 28, 8)) is None, \
        "summary: twice a day, or on a Saturday"
    return "limits and re-arming, moves, dividend rule, old settings, quiet hours, phone cap, summary timing ok"


def own_trades():
    """A portfolio from your own trades (own.py) with made-up Yahoo prices (in memory, no internet, nothing saved):
    a split, a sale at average cost, a euro share in a dollar portfolio, dividends from the shares held, and a
    broker CSV with European numbers, day/month dates and lines that are not trades."""
    import sqlite3
    from . import db as dbm
    from . import own, tax, trading212
    conn = sqlite3.connect(":memory:")
    conn.executescript(dbm.SCHEMA)
    dbm._migrate(conn)
    days = ["2024-01-02", "2024-03-01", "2024-05-10", "2024-06-03", "2024-07-01", "2024-08-12", "2024-09-02"]
    aapl = dict(zip(days, [50, 55, 58, 60, 60, 65, 70]))          # already split-adjusted, as Yahoo gives them
    hist = {"AAPL": [(d, c, c, 2.0 if d == "2024-06-03" else None) for d, c in aapl.items()],
            "ASML.AS": [(d, 600 if d < "2024-09-02" else 700, None, None) for d in days],
            "USDEUR=X": [(d, 0.9 if d < "2024-09-02" else 0.92, None, None) for d in days]}
    download = lambda s, start: [r for r in hist[s] if r[0] >= start]            # noqa: E731
    divs = {"AAPL": [("2024-05-10", 0.25), ("2024-08-12", 0.25)], "ASML.AS": []}
    info = {"AAPL": dict(symbol="AAPL", name="Apple", currency="USD"), "ASML.AS": dict(symbol="ASML.AS", name="ASML", currency="EUR")}
    real_status = trading212.status
    trading212.status = lambda: dict(connected=False)
    try:
        own.add(conn, "2024-01-02", None, "buy", 10, 100, 1, info=info["AAPL"], download=download)
        own.add(conn, "2024-07-01", None, "sell", 4, 60, None, info=info["AAPL"], download=download)
        own.add(conn, "2024-03-01", None, "buy", 2, 600, None, info=info["ASML.AS"], download=download)
        r = own.rebuild(conn, download=download, div_download=lambda s: divs[s])
        assert r["trades"] == 3 and r["positions"] == 2 and r["dividends"] == 2, r
        assert not any("far from" in w for w in r["warnings"]), r["warnings"]
        typo = own.add(conn, "2024-03-01", None, "buy", 1, 1100, None, info=info["AAPL"], download=download)   # 110 meant
        assert any("far from" in w for w in own.rebuild(conn, refresh=False)["warnings"]), "a price 10x the close"
        own.delete(conn, typo)
        own.rebuild(conn, refresh=False)
        pos = {p[0]: p for p in conn.execute("SELECT * FROM pf_positions")}
        a, e = pos["AAPL_US_EQ"], pos["ASML.AS"]
        assert abs(a[4] - 16) < 1e-9 and abs(a[8] - 1120) < 0.01 and abs(a[9] - 800.8) < 0.01, f"split / average cost: {a[:12]}"
        assert abs(e[8] - 1400 / 0.92) < 0.01 and abs(e[9] - 1200 / 0.9) < 0.01, f"euro share: {e[:12]}"
        realised = conn.execute("SELECT realised_pl FROM pf_trades WHERE side='SELL'").fetchone()[0]
        assert abs(realised - 39.8) < 0.01, f"realised {realised}"
        try:                                    # selling more than you have booked the whole sale as profit
            own.add(conn, "2024-08-12", None, "sell", 100, 65, None, info=info["AAPL"], download=download)
            raise AssertionError("a sale of more shares than held was accepted")
        except own.OwnError as e:
            assert "you held" in str(e).lower(), e
        sid = conn.execute("SELECT id FROM pf_own_trades WHERE side='SELL'").fetchone()[0]
        try:                                    # a change that is refused leaves the trade as it was
            own.update(conn, sid, "2024-07-01", "AAPL", "sell", 50, 60, None, download=download)
            raise AssertionError("an edit to an oversell was accepted")
        except own.OwnError:
            pass
        assert own.update(conn, sid, "2024-07-01", "AAPL", "sell", 4, 60, None, "taken profit", download=download) == sid
        assert conn.execute("SELECT quantity, note FROM pf_own_trades WHERE id=?", (sid,)).fetchone() == (4, "taken profit")
        assert [round(x, 2) for x, in conn.execute("SELECT amount FROM pf_dividends ORDER BY paid_on")] == [5.0, 4.0], "dividends"
        assert trading212.meta(conn)["source"] == "own" and conn.execute("SELECT yahoo FROM pf_symbols WHERE t212_ticker='ASML.AS'").fetchone()
        # the box 3 page on these trades: in euros (the portfolio is in dollars), no cash, Yahoo's gross dividends
        t = tax.build(conn)
        Y = t["years"][2024]
        assert t["source"] == "own" and t["account_currency"] == "EUR" and not t["withheld_known"], t
        assert abs(Y["realised_total"] - 39.8 * 0.9) < 0.01 and abs(Y["dividends"]["gross"] - 9 * 0.9) < 0.01, Y
        assert Y["cash_start"] == 0 and Y["interest"] == 0 and Y["dividends"]["unknown_gross"] == 0, Y
        assert [r["country"] for r in Y["dividends_by_country"]] == ["United States"], Y["dividends_by_country"]
        for fmt in ("csv", "pdf"):
            name, raw = tax.export(2024, fmt, {}, conn)
            assert "own trades" in name and raw and (fmt == "pdf" or "Trading 212" not in raw.decode("utf-8")), name
        rows, skipped, order = own.parse_csv("Datum;Ticker;Actie;Aantal;Koers;Valuta;Kosten\n"
                                             "15/03/2024;AAPL;Koop;3;1.234,50;USD;0,50\n02/04/2024;AAPL;Dividend;;;USD;\n"
                                             "20/04/2024;AAPL;Verkoop;1;180;USD;\n")
        assert order == "dmy" and [(x["date"], x["side"], x["quantity"], x["price"], x["fees"]) for x in rows] == \
            [("2024-03-15", "BUY", 3, 1234.5, 0.5), ("2024-04-20", "SELL", 1, 180, None)] and len(skipped) == 1, (rows, skipped)
        assert own.parse_csv("Date,Ticker,Side,Quantity,Price\n2024-03-15,AAPL,buy,3,100\n")[2] == "ymd"
        assert own._looks_like_name("APPLE INC") and not own._looks_like_name("AAPL")
        # offline: the app's own (split-adjusted) closes become the prices as traded, with the split on its day
        conn.executemany("INSERT INTO prices (ticker, date, close, adj_close) VALUES (?,?,?,?)",
                         [("ZZZ", "2024-06-07", 12.0, 12.0), ("ZZZ", "2024-06-10", 12.5, 12.5)])
        conn.execute("INSERT INTO splits VALUES ('ZZZ', '2024-06-08', 10)")
        own._stored_prices(conn, ["ZZZ"], "2024-06-07")
        got = conn.execute("SELECT date, close, split FROM pf_prices WHERE symbol='ZZZ' ORDER BY date").fetchall()
        assert got == [("2024-06-07", 120.0, None), ("2024-06-10", 12.5, 10.0)], got
        res = own.import_csv(conn, own.EXAMPLE_CSV, download=download,
                             quotes=lambda syms: {s: (dict(regularMarketPrice=1, currency=info[s]["currency"], longName=s) if s in info else None) for s in syms})
        again = own.import_csv(conn, own.EXAMPLE_CSV, download=download,
                               quotes=lambda syms: {s: (dict(regularMarketPrice=1, currency=info[s]["currency"], longName=s) if s in info else None) for s in syms})
        assert res["added"] == 3 and again["added"] == 0, (res, again)
        for i, in conn.execute("SELECT id FROM pf_own_trades").fetchall():
            own.delete(conn, i)
        own.rebuild(conn, refresh=False)
        assert not conn.execute("SELECT 1 FROM pf_positions").fetchone() and "source" not in trading212.meta(conn), "empty again"
    finally:
        trading212.status = real_status
    return "split, average cost, euro share, dividends, box 3 in euros, CSV import (twice), offline prices, empty again ok"


def news_items():
    """News items in both shapes Yahoo has used are read, and items without a title or a safe link are left out (offline)."""
    from . import news
    new = {"id": "a", "content": {"title": "Results beat", "provider": {"displayName": "Reuters"}, "pubDate": "2026-11-20T21:05:00Z",
                                  "canonicalUrl": {"url": "https://finance.yahoo.com/a"}, "clickThroughUrl": {"url": "https://reuters.com/a"},
                                  "thumbnail": {"resolutions": [{"url": "https://i/1200.jpg", "width": 1200}, {"url": "https://i/170.jpg", "width": 170}]}}}
    old = {"uuid": "b", "title": "Old shape", "publisher": "Fool", "link": "https://fool.com/b", "providerPublishTime": 1763700000}
    a, b = news.item(new), news.item(old)
    assert (a["url"], a["source"], a["published"], a["thumb"]) == ("https://reuters.com/a", "Reuters", "2026-11-20T21:05:00Z", "https://i/170.jpg"), a
    assert b["title"] == "Old shape" and b["published"].startswith("2025-11-21"), b
    assert news.item({"title": "x", "link": "javascript:alert(1)"}) is None and news.item({"content": {"title": "no link"}}) is None, "unsafe links"
    return "both Yahoo shapes read, unsafe links left out"


FORM4 = b"""<?xml version="1.0"?>
<ownershipDocument><schemaVersion>X0508</schemaVersion><documentType>4</documentType>
<periodOfReport>2026-11-18</periodOfReport><aff10b5One>0</aff10b5One>
<issuer><issuerCik>0000320193</issuerCik><issuerName>Apple Inc.</issuerName><issuerTradingSymbol>AAPL</issuerTradingSymbol></issuer>
<reportingOwner><reportingOwnerId><rptOwnerCik>0001214156</rptOwnerCik><rptOwnerName>COOK TIMOTHY D</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship><isDirector>1</isDirector><isOfficer>1</isOfficer><officerTitle>Chief Executive Officer</officerTitle></reportingOwnerRelationship></reportingOwner>
<nonDerivativeTable>
<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>2026-11-18</value></transactionDate>
<transactionCoding><transactionFormType>4</transactionFormType><transactionCode>P</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>150.00</value></transactionPricePerShare>
<transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
<postTransactionAmounts><sharesOwnedFollowingTransaction><value>5000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>2026-11-18</value></transactionDate>
<transactionCoding><transactionCode>P</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>1000</value></transactionShares><transactionPricePerShare><value>152.00</value></transactionPricePerShare>
<transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>
<postTransactionAmounts><sharesOwnedFollowingTransaction><value>6000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>2026-11-19</value></transactionDate>
<transactionCoding><transactionCode>F</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>300</value></transactionShares><transactionPricePerShare><value>151</value></transactionPricePerShare>
<transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
<postTransactionAmounts><sharesOwnedFollowingTransaction><value>5700</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction>
</nonDerivativeTable>
<footnotes><footnote id="F1">Weighted average price.</footnote></footnotes></ownershipDocument>"""

INFOTABLE = b"""<?xml version="1.0"?><informationTable xmlns="http://www.sec.gov/edgar/document/thirteenf/informationtable">
<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>60000000000</value>
<shrsOrPrnAmt><sshPrnamt>300000000</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt><investmentDiscretion>DFND</investmentDiscretion></infoTable>
<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>037833100</cusip><value>2000000000</value>
<shrsOrPrnAmt><sshPrnamt>10000000</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt><investmentDiscretion>DFND</investmentDiscretion></infoTable>
<infoTable><nameOfIssuer>APPLE INC</nameOfIssuer><titleOfClass>CALL</titleOfClass><cusip>037833100</cusip><value>5</value>
<shrsOrPrnAmt><sshPrnamt>1</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt><putCall>Call</putCall></infoTable>
<infoTable><nameOfIssuer>BANK AMER CORP</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>060505104</cusip><value>38000000000</value>
<shrsOrPrnAmt><sshPrnamt>700000000</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable>
</informationTable>"""


def ownership():
    """Insider trades and big investors (in memory, no internet): a Form 4 is read (a buy in two parts is one buy at the
    average price, the CEO's name and role), the insider-buy alert, a 13F table (classes added up, options left out,
    values in dollars), CUSIP check digits and the match of a famous investor's holding to the stock."""
    import datetime as dt
    import sqlite3
    from . import alerts as al, db as dbm, insiders, investors
    conn = sqlite3.connect(":memory:")
    conn.executescript(dbm.SCHEMA)
    dbm._migrate(conn)
    got = insiders.parse(FORM4)
    assert (got["owner"], got["role"], got["issuer_cik"], len(got["trades"])) == ("Timothy D Cook", "CEO, Director", 320193, 3), got
    assert insiders.raw_doc("xslF345X05/wk-form4_1.xml") == "wk-form4_1.xml" and insiders.raw_doc("x.txt") is None
    insiders.store(conn, 320193, "0001-26-000001", "2026-11-20", got)
    s = insiders.summary(conn, 320193, today=dt.date(2026, 11, 24))
    buy = [g for g in s["trades"] if g["code"] == "P"]
    assert len(buy) == 1 and buy[0]["shares"] == 2000 and abs(buy[0]["price"] - 151) < 1e-9 and buy[0]["value"] == 302000, buy
    assert abs(buy[0]["change"] - 0.5) < 1e-9 and s["buys_12m"]["value"] == 302000 and s["sells_12m"]["n"] == 0, s["buys_12m"]
    assert s["months"][-1]["buy"] == 302000 and len(s["months"]) == 25, s["months"][-2:]
    new = []
    add = al._adder(conn, {}, dt.datetime(2026, 11, 24, 7, 0), new)
    t = dict(t212_ticker="AAPL_US_EQ", sid="AAPL", ticker="AAPL", name="Apple", origin="portfolio", etf=False)
    rules = dict(al.DEFAULTS)
    al.insider_alerts(conn, t, 320193, rules, "2026-11-24", add)
    al.insider_alerts(conn, t, 320193, rules, "2026-11-24", add)
    assert len(new) == 1 and new[0]["title"] == "Apple: Timothy D Cook bought $302K" and "+50% on what they had" in new[0]["body"], new
    al.insider_alerts(conn, t, 320193, dict(rules, ins_min=500000), "2026-11-25", add)
    al.insider_alerts(conn, t, 320193, rules, "2026-12-10", add)
    assert len(new) == 1, "a small or old buy alerted"
    assert investors.cusip_ok("037833100") and investors.cusip_ok("02079K305") and not investors.cusip_ok("037833101")
    assert investors.cusips_in(b"<issuerCusip>037833100</issuerCusip>") == ["037833100"]
    assert investors.cusips_in(b"CUSIP No. 037833 10 0 ...") == ["037833100"], investors.cusips_in(b"CUSIP No. 037833 10 0 ...")
    assert investors.norm("Bank of America Corp") == investors.norm("BANK AMER CORP") == "BANK AMERICA"
    rows = investors.parse_13f(INFOTABLE, "2026-11-14")
    assert rows["037833100"]["shares"] == 310_000_000 and rows["037833100"]["value"] == 62e9 and len(rows) == 2, rows
    assert investors.parse_13f(INFOTABLE, "2022-11-14")["060505104"]["value"] == 38e12, "values in thousands before 2023"
    for accn, period, aapl in (("q3", "2026-09-30", 310e6), ("q2", "2026-06-30", 400e6)):
        conn.execute("INSERT INTO inv_filings VALUES (?,?,?,?,?,?)", (accn, 1067983, period, "2026-11-14", 100e9, 2))
        conn.execute("INSERT INTO inv_holdings VALUES (?,?,?,?,?,?)", (accn, "037833100", "APPLE INC", "COM", aapl, aapl * 200))
    conn.execute("INSERT INTO issuer_cusips VALUES (320193, '[\"037833100\"]', ?)", (dt.date.today().isoformat(),))
    f = investors.famous_for(conn, 320193, ["Apple Inc."])["holders"]
    assert len(f) == 1 and f[0]["investor"] == "Warren Buffett" and abs(f[0]["change"] + 0.225) < 1e-9 and abs(f[0]["weight"] - 0.62) < 1e-9, f
    return "Form 4 read and grouped, insider-buy alert once, 13F table, CUSIPs, famous investor matched"


def logos():
    """Logo names are checked, ETF fund companies map to a website, and white logos get a version for a light
    background while white enclosed by colour stays white (offline, nothing saved)."""
    from . import logos as lg
    assert lg.clean("brk.b") == "BRK.B" and lg.clean("../x") is None and lg.clean("") is None, "logo names"
    assert lg.family_domain("iShares") == "ishares.com" and lg.family_domain("Unknown Funds") is None, "fund companies"
    try:
        from PIL import Image
    except ImportError:
        return "names ok; Pillow not installed: logos are kept as they come"
    im = Image.new("RGBA", (40, 20), (0, 0, 0, 0))
    for x in range(2, 10):                          # a white letter on nothing
        for y in range(4, 16):
            im.putpixel((x, y), (255, 255, 255, 255))
    for x in range(20, 38):                         # a blue square with a white middle
        for y in range(2, 18):
            im.putpixel((x, y), (255, 255, 255, 255) if 25 <= x < 33 and 7 <= y < 13 else (0, 80, 200, 255))
    white = lambda r, g, b: min(r, g, b) > 205   # noqa: E731
    assert lg._recolour(im, white, (28, 28, 32)) is None, "a logo that is mostly colour was recoloured (Broadcom)"
    out = lg._recolour(im, white, (28, 28, 32), share=0)
    assert out and out.getpixel((5, 8))[:3] == (28, 28, 32), "white letter not recoloured"
    assert out.getpixel((28, 10))[:3] == (255, 255, 255), "enclosed white was recoloured"
    return "names, fund companies and light-background version ok"


def data_rules():
    """Small rules that once went wrong (bug hunt 2026-11-18), checked without data."""
    from . import sec
    # earlier registrant: 2 equal numbers in another industry are a coincidence (SpaceX "was" Honda Finance)
    assert not sec._plausible(2, "7370", "6141"), "predecessor from another industry accepted"
    assert sec._plausible(2, "2810", "2810") and sec._plausible(4, "7370", "6141")
    assert not sec._plausible(3, "", "7370"), "predecessor accepted without industry code"
    import plistlib                                   # the Mac app's LaunchAgents (schedule.py) are valid plists
    from . import schedule
    for label, (module, when) in schedule.MAC_JOBS.items():
        pl = plistlib.loads(plistlib.dumps(schedule.mac_plist(label, module, when, "/tmp")))
        assert pl["Label"] == label and module in pl["ProgramArguments"] and ("StartInterval" in pl or pl["StartCalendarInterval"]["Hour"] == 7)
    from . import health, screener                    # impossible numbers: hidden in the Screener, listed in Data health
    r = dict(market_cap=191952.0, revenue=26e9, pe=0.0001, ps=1e-5, price=300, _bases={})
    screener._price_fields(r, 300)
    assert r["market_cap"] is None and r["pe"] is None and r.get("hidden"), "impossible market value shown in the Screener"
    assert {p["field"] for p in health.scan([dict(r, ticker="X", kind="")])[0]["problems"]} >= {"pe", "market_cap"}, \
        "Data health lost the hidden numbers"
    # ratios on a negative base mean nothing: blank, not -150% (negative equity, a loss, a pre-tax loss)
    import pandas as pd
    from . import metrics
    w = pd.DataFrame(dict(net_income=[-5.0, 10.0], total_equity=[-20.0, 40.0], total_debt=[50.0, 50.0],
                          dividends_paid=[3.0, 3.0], income_tax=[2.0, 2.0], pretax_income=[-3.0, 12.0],
                          end=pd.to_datetime(["2024-12-31", "2025-12-31"])))
    m = metrics.compute_for(w, "FY")
    for k in ("roe", "debt_to_equity", "payout_ratio", "effective_tax_rate"):
        assert pd.isna(m[k].iloc[0]) and pd.notna(m[k].iloc[1]), f"{k} not blank on a negative base"
    # search: BRK/B and "brk b" are BRK-B
    from .app import server
    if any(r["ticker"] == "BRK-B" for r in server._ticker_rows()):
        assert server._norm_ticker("brk/b") == "BRK-B" and server._norm_ticker("BRK B") == "BRK-B"
    assert not any("Not found" in r["name"] for r in server._search("google", 8)), "'google' offered as a ticker"
    rows = server._ticker_rows()
    if any(r["ticker"] == "GOOGL" for r in rows):
        assert server._search("google", 8)[0]["ticker"] == "GOOGL", "'google' finds Alphabet"
    if any(r["ticker"] == "AAPL" for r in rows):
        assert not any("ineapple" in r["name"] for r in server._search("apple", 8)), "'apple' in the middle of a word"
    # operating income from the stored lines (old starter pack without that line), not for a bank
    import sqlite3
    from . import db as dbm
    mem = sqlite3.connect(":memory:")
    mem.executescript(dbm.SCHEMA)
    mem.execute("INSERT INTO companies (cik, ticker, sic) VALUES (1, 'ZZA', '2834'), (2, 'ZZB', '6021')")
    for cik in (1, 2):
        for item, v in (("pretax_income", 100.0), ("interest_expense", 10.0), ("interest_income", 5.0), ("revenue", 400.0)):
            mem.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, start_date, end_date, value, unit) "
                        "VALUES (?,?,'FY',2024,'2024-01-01','2024-12-31',?,'USD')", (cik, item, v))
    mem.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value) VALUES (2, 'net_interest_income', 'FY', 2024, '2024-12-31', 50)")
    assert metrics.fill_operating_income(mem, 1) == 1 and metrics.fill_operating_income(mem, 2) == 0, "operating income filled"
    assert mem.execute("SELECT value FROM financials WHERE cik=1 AND item='operating_income'").fetchone()[0] == 105.0
    w2 = pd.DataFrame({"revenue": [10.0, 100.0], "operating_income": [500.0, 30.0], "gross_profit": [20.0, 60.0],
                       "end": pd.to_datetime(["2023-12-31", "2024-12-31"])})
    m2 = metrics.compute_for(w2, "FY")
    assert pd.isna(m2["operating_margin"].iloc[0]) and pd.isna(m2["gross_margin"].iloc[0]) and abs(m2["operating_margin"].iloc[1] - 0.3) < 1e-9, "margins above 100%"
    from .db import readable_name as rn
    assert rn("COCA-COLA EUROPACIFIC PARTNERS plc") == "Coca-Cola Europacific Partners plc" and rn("NVIDIA Corp") == "NVIDIA Corp" \
        and rn("BANK OF AMERICA CORP /DE/") == "Bank of America Corp" and rn("JPMORGAN CHASE & CO") == "JPMorgan Chase & Co", "names"
    # dividends: a switch from yearly to quarterly payments is no special dividend and no cut; a payment Yahoo
    # divided by a split twice is put back; a payment a week after a regular one stays a double entry
    import datetime as dt
    from . import dividends as dv
    D = dt.date
    yearly = [(D(y, 11, 10), a) for y, a in ((2004, 0.55), (2005, 0.67), (2006, 1.0), (2007, 1.5))]
    quarterly = [(D(2008, m, 28), 0.375) for m in (2, 5, 8)] + [(D(2008, 11, 26), 0.5)]
    assert not any(s for _, _, s in dv.mark_special(yearly + quarterly)), "frequency switch taken for a special"
    assert dv._rate_at(yearly + quarterly, D(2007, 12, 31)) == 1.5 and dv._rate_at(yearly + quarterly, D(2008, 12, 31)) == 1.625
    semi = [(D(1999, 5, 27), 0.05), (D(1999, 11, 29), 0.05), (D(2000, 11, 13), 0.215), (D(2001, 11, 13), 0.225)]
    assert dv._rate_at(semi, D(2000, 12, 31)) == 0.215, "switch to yearly payments counted as two payments"
    pg = [(D(1982, m, 18), 0.0328) for m in (4, 7, 10)] + [(D(1983, 1, 17), 0.01875)] + [(D(1983, m, 18), 0.0375) for m in (4, 7, 10)]
    fixed = dv.fix_split_slips(pg, [(D(1983, 2, 22), 2.0)])
    assert fixed[3][1] == 0.0375 and fixed[2][1] == 0.0328, "payment halved by a split twice"
    ko = [(D(2001, 3, 13), 0.09), (D(2001, 6, 13), 0.09), (D(2001, 9, 10), 0.18), (D(2001, 9, 17), 0.09), (D(2001, 11, 28), 0.09), (D(2002, 3, 13), 0.1)]
    assert [d for d, _, s in dv.clean_rows(ko)] == [d for d, _ in ko if d != D(2001, 9, 10)], "double entry kept"
    return "predecessor, negative bases, search, names, operating income from stored lines, margins above 100%, dividend streaks"


def segment_rules():
    """Segments: two-axis numbers, partial splits, one-member splits (Netflix, 2026-12-05), made-up facts."""
    import pandas as pd
    from . import segments as sg
    from .standardize import Rec
    row = lambda bd, m, v, nd: dict(cik=1, accn="a1", form="10-K", filed="2026-01-30", concept="us-gaap:Revenues",  # noqa: E731
                                    breakdown=bd, member=m, member_label=m.replace("Member", ""), ndims=nd, value=v,
                                    unit="USD", start_date="2025-01-01", end_date="2025-12-31")
    regions = [row("product|geography", f"StreamingMember|{r}Member", v, 2)
               for r, v in [("UCAN", 20), ("EMEA", 14.5), ("LATAM", 5.4), ("APAC", 5.3)]]
    sf = pd.DataFrame(regions + [row("geography", "US", 18.5, 1), row("product", "StreamingMember", 45.2, 1)])
    out = sg.collapse_two_axes(sf)
    geo = out[out.breakdown == "geography"]
    assert set(geo.member) == {"US", "UCANMember", "EMEAMember", "LATAMMember", "APACMember"}, "regions on two axes not read"
    both = pd.DataFrame([row("product|geography", f"{p}|{r}", 1, 2) for p in ("AMember", "BMember") for r in ("XMember", "YMember")])
    assert sg.collapse_two_axes(both).empty, "a real product-by-region table was read as one split"
    # what is drawn for one period
    assert sg._drawable({"US"}, {"US": 18.5}, 45.2) == {"US"}, "a partial split was dropped"
    assert sg._drawable({"S"}, {"S": 45.2}, 45.2) == set(), "a one-member 'split' equal to the total was drawn"
    assert sg._drawable({"DVD"}, {"DVD": 0.3}, 20.2) == set(), "a small piece was drawn as a split"
    assert sg._drawable({"a", "b"}, {"a": 30, "b": 30}, 45) == set(), "overlapping cuts drawn"
    # the rest of a partial split gets its own line, named after the one region
    rec = lambda v: Rec(v, v, "2026-01-30", "2026-01-30", "a1", "Revenues", "reported")  # noqa: E731
    pk = ("FY", 2025, 0)
    out_ = {("geography", "g1"): dict(label="United States", key="unitedstates", values={"revenue": {pk: rec(18.5)}})}
    part = {(("geography", "g1"), pk): 1}
    sg._add_remainders(out_, part, {pk: 45.2})
    r = out_[("geography", sg.REMAINDER_KEY)]
    assert r["label"] == "Outside United States" and abs(r["values"]["revenue"][pk].value - 26.7) < 1e-9, "no remainder line"
    return "Netflix regions, product-by-region table kept apart, partial / one-member / overlapping splits, remainder line"


def share_units():
    """Made-up company that files its share counts in millions in every filing (like McDonald's): every
    count, the derived Q4 and the TTM come out in shares, and EPS stays dollars."""
    import sqlite3
    from . import db as dbm, standardize
    c = sqlite3.connect(":memory:")
    c.executescript(dbm.SCHEMA)
    c.execute("INSERT INTO companies (cik, ticker, name, sic) VALUES (1, 'ZZMC', 'Made Up Burgers', '5812')")
    rows = []
    for y in (2023, 2024, 2025):
        per = [(f"{y}-01-01", f"{y}-03-31", "Q1", "10-Q", f"{y}-05-05", 1),
               (f"{y}-04-01", f"{y}-06-30", "Q2", "10-Q", f"{y}-08-05", 1),
               (f"{y}-07-01", f"{y}-09-30", "Q3", "10-Q", f"{y}-11-05", 1),
               (f"{y}-01-01", f"{y}-12-31", "FY", "10-K", f"{y + 1}-02-20", 4)]
        for i, (s, e, fp, form, filed, n) in enumerate(per):
            acc = f"0000000001-{y - 2000}-00000{i}"
            for tag, unit, v in (("Revenues", "USD", 6500e6), ("OperatingIncomeLoss", "USD", 3000e6),
                                 ("CostOfRevenue", "USD", 3000e6), ("NetIncomeLoss", "USD", 2000e6),
                                 ("EarningsPerShareDiluted", "USD/shares", 2.79 if n == 1 else 11.17),
                                 ("WeightedAverageNumberOfDilutedSharesOutstanding", "shares", 716.0)):
                rows.append(("us-gaap", tag, unit, v * n if unit == "USD" else v, s, e, y, fp, form, filed, acc))
            rows.append(("us-gaap", "CommonStockSharesOutstanding", "shares", 712.0, "", e, y, fp, form, filed, acc))
    c.executemany("INSERT INTO xbrl_facts (cik, taxonomy, tag, label, unit, value, start_date, end_date, fy, fp, "
                  "form, filed, accn) VALUES (1,?,?,'',?,?,?,?,?,?,?,?,?)", rows)
    standardize.standardize_company(c, 1, "ZZMC")
    got = {(i, p): v for i, p, v in c.execute("SELECT item, period_type, value FROM financials WHERE cik=1 AND "
                                               "end_date='2025-12-31'")}
    for k in (("shares_diluted", "Q"), ("shares_diluted", "TTM"), ("shares_diluted", "FY"), ("shares_outstanding", "Q")):
        assert 7e8 < got.get(k, 0) < 7.3e8, f"{k} = {got.get(k)} (should be about 716 million)"
    assert 2.7 < got[("eps_diluted", "Q")] < 2.9 and 11 < got[("eps_diluted", "TTM")] < 11.3, "EPS in millions"
    # the same slip in stored lines (a starter pack without the raw SEC data): repaired by metrics
    from . import metrics
    c.execute("DELETE FROM financials")
    ins = "INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value) VALUES (1,?,?,?,?,?)"
    for y in (2018, 2019):         # earlier years were right
        for item, v in (("shares_diluted", 780e6), ("eps_diluted", 7.7), ("net_income", 6000e6)):
            c.execute(ins, (item, "FY", y, f"{y}-12-31", v))
    for y in (2023, 2024, 2025):
        for item, v in (("shares_diluted", 716.0), ("shares_outstanding", 712.0), ("eps_diluted", 11.17), ("net_income", 8000e6)):
            c.execute(ins, (item, "FY", y, f"{y}-12-31", v))
        for item, v in (("shares_diluted", 716.0), ("eps_diluted", 2000e6 / 716), ("net_income", 2000e6)):
            c.execute(ins, (item, "Q", y, f"{y}-12-31", v))
        for item, v in (("shares_diluted", 716.0), ("eps_diluted", 8.4 + 2000e6 / 716), ("net_income", 8000e6)):
            c.execute(ins, (item, "TTM", y, f"{y}-12-31", v))
    assert metrics.fix_share_units(c, 1) > 0
    got = {(i, p, e[:4]): v for i, p, e, v in c.execute("SELECT item, period_type, end_date, value FROM financials")}
    assert got[("shares_diluted", "FY", "2018")] == 780e6 and got[("shares_outstanding", "FY", "2025")] == 712e6
    assert abs(got[("eps_diluted", "Q", "2025")] - 2.79) < 0.01 and abs(got[("eps_diluted", "TTM", "2025")] - 11.17) < 0.01
    assert metrics.fix_share_units(c, 1) == 0, "repaired twice"
    # a Q4 count made by older code from a year in millions and quarters in units: 4 x 716 - 3 x 716 million
    c.execute("DELETE FROM financials")
    ins = ("INSERT INTO financials (cik, item, period_type, fiscal_year, fiscal_quarter, end_date, value, method) "
           "VALUES (1,?,?,?,?,?,?,?)")
    c.execute(ins, ("shares_diluted", "FY", 2021, None, "2021-12-31", 716e6, "scale_fixed"))
    for q, end in ((1, "2021-03-31"), (2, "2021-06-30"), (3, "2021-09-30"), (4, "2021-12-31"), (1, "2022-03-31")):
        y = 2022 if end.startswith("2022") else 2021
        derived = q == 4
        c.execute(ins, ("shares_diluted", "Q", y, q, end, 4 * 716 - 3 * 716e6 if derived else 716e6,
                        "fy_avg_minus_q" if derived else "reported"))
        c.execute(ins, ("net_income", "Q", y, q, end, 2000e6, "reported"))
        c.execute(ins, ("eps_diluted", "Q", y, q, end, 2000e6 / (4 * 716 - 3 * 716e6) if derived else 2000e6 / 716e6,
                        "derived" if derived else "reported"))
    c.execute(ins, ("shares_diluted", "TTM", 2022, 1, "2022-03-31", (4 * 716 - 3 * 716e6 + 3 * 716e6) / 4, "ttm"))
    c.execute(ins, ("eps_diluted", "TTM", 2022, 1, "2022-03-31", 3 * 2000e6 / 716e6 + 2000e6 / (4 * 716 - 3 * 716e6), "ttm"))
    assert metrics.fix_derived_counts(c, 1) > 0
    got = {(i, p, y, q): v for i, p, y, q, v in c.execute(
        "SELECT item, period_type, fiscal_year, fiscal_quarter, value FROM financials")}
    assert got[("shares_diluted", "Q", 2021, 4)] == 716e6 and got[("shares_diluted", "TTM", 2022, 1)] == 716e6, got
    assert abs(got[("eps_diluted", "TTM", 2022, 1)] - 4 * 2000 / 716) < 1e-6, got
    assert metrics.fix_derived_counts(c, 1) == 0, "repaired twice"
    # quarters filed in millions under a year in units (a Q4 made from that mix): the quarters are scaled and
    # Q4 worked out again, never brought down to the quarters' wrong unit
    c.execute("DELETE FROM financials")
    for item, v in (("shares_diluted", 4324e6), ("net_income", 1248e6), ("eps_diluted", 0.29)):
        c.execute(ins, (item, "FY", 2017, None, "2017-12-31", v, "reported"))
    for q, end, sh, ni in ((1, "2017-03-31", 4334, 1182e6), (2, "2017-06-30", 4327, 1371e6),
                           (3, "2017-09-30", 4320, 1447e6), (4, "2017-12-31", 4 * 4324e6 - 12981, -2752e6)):
        c.execute(ins, ("shares_diluted", "Q", 2017, q, end, sh, "fy_avg_minus_q" if q == 4 else "reported"))
        c.execute(ins, ("net_income", "Q", 2017, q, end, ni, "reported"))
        c.execute(ins, ("eps_diluted", "Q", 2017, q, end, ni / sh if q == 4 else round(ni / sh / 1e6, 2),
                        "derived" if q == 4 else "reported"))
    c.execute(ins, ("shares_diluted", "TTM", 2017, 4, "2017-12-31", (12981 + 4 * 4324e6 - 12981) / 4, "ttm"))
    assert metrics.fix_derived_counts(c, 1) > 0
    got = {(i, p, q): v for i, p, q, v in c.execute(
        "SELECT item, period_type, fiscal_quarter, value FROM financials WHERE fiscal_year = 2017")}
    assert got[("shares_diluted", "Q", 1)] == 4334e6 and got[("shares_diluted", "Q", 4)] == 4315e6, got
    assert abs(got[("eps_diluted", "Q", 4)] + 0.638) < 0.001 and got[("shares_diluted", "TTM", 4)] == 4324e6, got
    assert metrics.fix_derived_counts(c, 1) == 0, "repaired twice"
    # a merger quarter: Q4 twice Q1-Q3 and confirmed by its filed EPS stays as it is
    c.execute("DELETE FROM financials")
    c.execute(ins, ("shares_diluted", "FY", 2012, None, "2012-12-31", 125e6, "reported"))
    for q, sh in ((1, 100e6), (2, 100e6), (3, 100e6), (4, 200e6)):
        c.execute(ins, ("shares_diluted", "Q", 2012, q, f"2012-{3 * q:02d}-28", sh, "fy_avg_minus_q" if q == 4 else "reported"))
        c.execute(ins, ("net_income", "Q", 2012, q, f"2012-{3 * q:02d}-28", 100e6, "reported"))
        c.execute(ins, ("eps_diluted", "Q", 2012, q, f"2012-{3 * q:02d}-28", 100e6 / sh, "reported"))
    assert metrics.fix_derived_counts(c, 1) == 0, "merger quarter changed"
    return "share counts filed in millions (raw facts and stored lines), derived Q4 and TTM, quarters in other units"


_DATA_SWAP = r"""
import json, sqlite3, sys
from pathlib import Path
from stockterminal import datasetup, db
other = Path(sys.argv[1])
c = sqlite3.connect(other / "terminal.db")
c.execute("CREATE TABLE companies (cik INTEGER, ticker TEXT, name TEXT)")
c.execute("INSERT INTO companies VALUES (1, 'AAA', 'A Co')")
c.commit(); c.close()
(other / "settings.json").write_text(json.dumps({"sec_email": "you@example.com"}))
c = db.connect(); c.execute("INSERT INTO pf_meta(key, value) VALUES ('k', 'v')"); c.commit(); c.close()
datasetup.start("path", str(other))
import time
while datasetup._job.get("state") == "running":
    time.sleep(0.05)
assert datasetup._job["state"] == "ready", datasetup._job
assert "1 companies" in (datasetup.apply_incoming() or ""), "not swapped in"
c = db.connect()
assert c.execute("SELECT ticker FROM companies").fetchall() == [("AAA",)]
assert not c.execute("SELECT 1 FROM pf_meta").fetchone(), "another copy's data replaces your portfolio too"
assert (datasetup.BACKUP / "terminal-before-import.db").exists() and not datasetup.INCOMING.exists()
print("ok")
"""


def data_swap():
    """Settings > Data: another copy's data is prepared next to the database and swapped in at the next start
    (in a throw-away data folder, never this PC's)."""
    import os
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "other").mkdir()
        env = {**os.environ, "STOCKTERMINAL_DATA": str(Path(tmp) / "mine")}
        r = subprocess.run([sys.executable, "-c", _DATA_SWAP, str(Path(tmp) / "other")], cwd=ROOT, env=env,
                           capture_output=True, text=True, timeout=120)
        if r.returncode != 0 or "ok" not in r.stdout:
            raise RuntimeError((r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else "failed")
    return "prepared, swapped in, old data kept as backup"


def earnings_calendar():
    """The Earnings page with made-up Yahoo data (in memory, no internet): next date and its estimate, a date expected
    from the company's rhythm, surprises newest first, the beat count and the price reaction."""
    import datetime as dt
    import json
    import sqlite3
    import time
    from . import db as dbm, earnings_cal, events
    conn = sqlite3.connect(":memory:")
    conn.executescript(dbm.SCHEMA)
    dbm._migrate(conn)
    today = dt.date(2026, 11, 23)
    d = lambda n: (today + dt.timedelta(days=n)).isoformat()  # noqa: E731
    res = [dict(date=d(-30 - 91 * k), eps_est=1.0, eps_act=1.1 if k % 2 == 0 else 0.9) for k in range(6)]
    conn.executemany("INSERT INTO pf_events VALUES (?,?,?)", [
        ("AAA", json.dumps(dict(version=events.VERSION, earnings=[d(5)], eps_avg=1.2, results=res)), time.time()),
        ("BBB", json.dumps(dict(version=events.VERSION, earnings=[], results=res)), time.time())])
    conn.executemany("INSERT INTO prices (ticker, date, close) VALUES (?,?,?)", [("AAA", d(-31), 100.0), ("AAA", d(-29), 110.0)])
    out = earnings_cal.build(conn, ["AAA", "BBB", "CCC"], today=today)
    a, b = out["companies"]["AAA"], out["companies"]["BBB"]
    assert a["next"]["date"] == d(5) and a["next"]["eps_avg"] == 1.2 and not a["next"]["expected"], a["next"]
    assert b["next"]["expected"] and b["next"]["date"] == d(-30 - 91 * 3 + 364) and b["next"]["eps_avg"] is None, b["next"]
    assert [r["date"] for r in a["results"]] == sorted((r["date"] for r in res), reverse=True), "newest first"
    assert (a["beats"], a["counted"]) == (2, 4) and abs(a["results"][0]["surprise"] - 0.1) < 1e-9, a
    assert abs(a["results"][0]["reaction"] - 0.1) < 1e-9 and out["missing"] == ["CCC"], out["missing"]
    return "next date, expected date, surprises, beat count, price reaction"


def earnings_history():
    """The stock page's Earnings tab with made-up results (no internet): Yahoo's calendar read with the time of day,
    the quarter of each results day, EPS and revenue beat / miss (revenue estimate from a saved snapshot), the price
    move, the next results and when Yahoo is asked again."""
    import datetime as dt
    import sqlite3
    import time
    import pandas as pd
    from . import db as dbm, earnings_hist as eh
    idx = pd.DatetimeIndex(["2026-10-25 16:05", "2026-07-25 08:00", "2027-01-26 16:05"]).tz_localize("America/New_York")
    rows = eh.parse(pd.DataFrame({"EPS Estimate": [1.8, 1.7, 2.0], "Reported EPS": [1.85, 1.6, float("nan")]}, index=idx))
    assert rows[0][:2] == ("2026-07-25", "before") and rows[1][1] == "after" and rows[2][3] is None, rows
    conn = sqlite3.connect(":memory:")
    conn.executescript(dbm.SCHEMA)
    dbm._migrate(conn)
    ends = ["2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"]
    revs = [120e6, 130e6, 112e6, 123e6, 135e6]
    for e, r in zip(ends, revs):
        f = (dt.date.fromisoformat(e) + dt.timedelta(days=28)).isoformat()
        conn.execute("INSERT INTO financials (cik,item,period_type,fiscal_year,fiscal_quarter,end_date,value,original_value,unit,"
                     "filed,original_filed) VALUES (1,'revenue','Q',?,?,?,?,?,'USD',?,?)", (int(e[:4]), int(e[5:7]) // 3, e, r, r, f, f))
    conn.executemany("INSERT INTO earnings_history VALUES ('AAA',?,?,?,?,'x')", [(*r[:4],) for r in rows])
    conn.execute("INSERT INTO earnings_history_meta VALUES ('AAA',?,NULL,'ok')", (time.time(),))
    conn.executemany("INSERT INTO analyst_estimates VALUES ('AAA','2026-10-15','revenue_estimate','0q',?,?,NULL)",
                     [("avg", 130e6), ("yearAgoRevenue", 120e6)])
    conn.executemany("INSERT INTO prices (ticker,date,close) VALUES ('AAA',?,?)", [("2026-10-23", 100.0), ("2026-10-26", 108.0)])
    out = eh.build(conn, "AAA", dict(cik=1, fiscal_year_end="1231"), today=dt.date(2026, 12, 2))
    a, b = out["results"]
    assert (a["label"], a["eps_word"], b["label"], b["eps_word"]) == ("Q3 FY26", "beat", "Q2 FY26", "miss"), out["results"]
    assert a["revenue_est"] == 130e6 and a["revenue_word"] == "beat" and b["revenue_est"] is None, a
    assert abs(a["move"] - 0.08) < 1e-9 and out["next"]["label"] == "Q4 FY26", (a["move"], out["next"])
    assert (out["eps"]["beats"], out["eps"]["counted"]) == (1, 2) and not eh.due(conn, "AAA", today=dt.date(2026, 12, 2))
    assert eh.due(conn, "AAA", now=time.time() + 8 * 86400), "a week old: ask again"
    return "calendar times, quarters, EPS and revenue beat / miss, price move, next results, refresh rule"


# Numbers that Compare's saved charts, links and Home blocks may name (keys of /api/fields): renaming one would
# leave those charts empty, so the self-test makes sure they stay
COMPARE_KEYS = ["item:revenue", "item:gross_profit", "item:operating_income", "item:net_income", "item:eps_diluted",
                "item:fcf", "item:dps", "item:shares_diluted", "metric:revenue_yoy", "metric:eps_diluted_yoy",
                "metric:gross_margin", "metric:operating_margin", "metric:net_margin", "metric:roic", "metric:roe",
                "metric:revenue_cagr_5y", "val:pe_ttm", "val:ps_ttm", "val:ev_ebitda_ttm", "val:dividend_yield",
                "val:market_cap", "est:forward_pe"]


def compare_checks():
    """Compare with made-up numbers: growth after a loss is left out (not +140%), Add peers picks the biggest
    companies of the same industry, then the sector, and never one already in the chart."""
    import pandas as pd
    from . import metrics, sectors
    w = pd.DataFrame({"end": pd.to_datetime(["2022-12-31", "2023-12-31", "2024-12-31"]),
                      "net_income": [-50.0, 20.0, 30.0], "revenue": [100.0, 110.0, 121.0]})
    out = metrics.compute_for(w, "FY")
    ni, rev = list(out["net_income_yoy"]), list(out["revenue_yoy"])
    assert pd.isna(ni[1]) and abs(ni[2] - 0.5) < 1e-9, f"net income growth after a loss: {ni}"
    assert abs(rev[1] - 0.1) < 1e-9 and abs(rev[2] - 0.1) < 1e-9, rev
    rows = [dict(ticker="A", sector="Tech", industry="Chips", market_cap=300),
            dict(ticker="B", sector="Tech", industry="Chips", market_cap=500),
            dict(ticker="C", sector="Tech", industry="Chips", market_cap=100),
            dict(ticker="D", sector="Tech", industry="Software", market_cap=900),
            dict(ticker="E", sector="Health", industry="Drugs", market_cap=999)]
    p = [x["ticker"] for x in sectors.peers(rows, ["a"], 5)]
    assert p == ["B", "C", "D"], p
    assert [x["ticker"] for x in sectors.peers(rows, ["A", "B"], 1)] == ["C"]
    assert sectors.peers(rows, ["SPY"], 5) == []
    return "growth after a loss, Add peers"


def sector_pages():
    """Sector and industry pages with made-up companies: medians, ranks (a loss has no P/E rank), groups."""
    from . import sectors
    rows = [dict(ticker="A", sector="Tech", industry="Chips", market_cap=300, pe=30, operating_margin=0.4),
            dict(ticker="B", sector="Tech", industry="Chips", market_cap=200, pe=-5, operating_margin=0.1),
            dict(ticker="C", sector="Tech", industry="Chips", market_cap=100, pe=10, operating_margin=0.2),
            dict(ticker="D", sector="Tech", industry="Software", market_cap=50, pe=20, operating_margin=0.3),
            dict(ticker="E", sector=None, industry=None, market_cap=10, pe=None, operating_margin=None)]
    ov = sectors.overview(rows)
    assert [s["name"] for s in ov["sectors"]] == ["Tech", "Other"], ov["sectors"]
    tech = ov["sectors"][0]
    assert tech["count"] == 4 and tech["industries"] == 2 and tech["market_cap"] == 650, tech
    assert tech["med"]["pe"] == 20 and abs(tech["med"]["operating_margin"] - 0.25) < 1e-9, tech["med"]
    g = sectors.group(rows, "Tech", "Chips")
    rk = {c["ticker"]: c["ranks"] for c in g["companies"]}
    assert rk["C"]["pe"] == [1, 2] and rk["A"]["pe"] == [2, 2] and "pe" not in rk["B"], rk
    assert rk["A"]["operating_margin"] == [1, 3] and g["siblings"] == ["Chips", "Software"], g
    assert sectors.group(rows, "Tech")["industries"][0]["name"] == "Chips"
    assert sectors.group(rows, "Nope") is None
    p = sectors.position(rows, "d")
    item = next(x for x in p["items"] if x["key"] == "pe")
    assert p["industry_n"] == 1 and item["sec_rank"] == [2, 3] and item["ind_rank"] is None, p
    return "medians, ranks, losses left out, sectors and industries"


def update_check():
    """Update check with made-up GitHub answers: a lagging or failing release list, a release whose installer is not
    uploaded yet, offline (nothing is downloaded)."""
    import io
    import json as js
    from . import appupdate as A
    from . import settings as st

    def rel(tag, id, assets=True, pre=False):
        return dict(id=id, tag_name=tag, prerelease=pre, draft=False, html_url="https://example.com/r", body="## Highlights\n- New\n",
                    assets=[dict(name=f"Stock-Terminal-Setup-{tag[1:]}.exe", browser_download_url="https://example.com/s.exe"),
                            dict(name=f"Stock-Terminal-{tag[1:]}-mac.zip", browser_download_url="https://example.com/m.zip")] if assets else [])
    saved = (A.urllib.request.urlopen, A.__version__, A.mode, A._cache.copy())

    def run(lst, latest, platform="win32"):
        def fake(req, timeout=None):
            ans = latest if req.full_url.endswith("/latest") else lst
            if isinstance(ans, Exception):
                raise ans
            return io.BytesIO(js.dumps(ans).encode())
        A.urllib.request.urlopen, A.__version__, A.mode = fake, "1.4.1", (lambda: "installed")
        A._cache.clear()
        old = A.sys.platform
        A.sys.platform = platform
        try:
            return A.check(refresh=True)
        finally:
            A.sys.platform = old
    try:
        new, cur = rel("v1.4.2", 3), rel("v1.4.1", 2)
        assert run([cur], new)["latest"] == "1.4.2", "the newest release missing from GitHub's list was not found"
        assert run(OSError("HTTP Error 403: rate limit exceeded"), new)["available"], "a failing list hid the newest release"
        r = run([rel("v1.4.2", 3, assets=False), cur], rel("v1.4.2", 3, assets=False))
        assert not r["available"], "a release without its installer was offered"
        r = run(OSError("getaddrinfo failed"), OSError("getaddrinfo failed"))
        assert r.get("error") and "internet" in r["error"], f"offline error not in plain words: {r.get('error')}"
    finally:
        A.urllib.request.urlopen, A.__version__, A.mode = saved[0], saved[1], saved[2]
        A._cache.clear()
        A._cache.update(saved[3])
    # view choices from two windows: each sends only what it changed, so neither undoes the other
    p = {"ui2": {"home_layout": "[1]", "a": 1}, "charts": {"x": "t=AAPL"}}
    p = st._apply_pref_changes(p, [{"group": "ui2", "key": "a", "value": 2}])
    p = st._apply_pref_changes(p, [{"group": "charts", "value": {"y": "t=MSFT"}}, {"group": 5}])
    assert p == {"ui2": {"home_layout": "[1]", "a": 2}, "charts": {"y": "t=MSFT"}}, f"view choices merged wrongly: {p}"
    return "lagging or failing release list, installer not uploaded yet, offline, view choices of two windows"


def cloud_mode():
    """Cloud server URL validation and the online SQLite backup helper (offline, temp folder only)."""
    import importlib.util
    import sqlite3
    import tarfile
    import tempfile
    from . import settings as st
    for ok_url in ("", "https://stock-terminal.example.ts.net", "http://127.0.0.1:8765"):
        assert st.valid_server_url(ok_url), f"valid server_url rejected: {ok_url!r}"
    for bad_url in ("ftp://host", "https://user:pass@example.com", "https://host.example?a=1", "not a url", "https://host.example/a b"):
        assert not st.valid_server_url(bad_url), f"invalid server_url accepted: {bad_url!r}"
    backup_script = ROOT / "deploy" / "backup_to_gdrive.py"
    spec = importlib.util.spec_from_file_location("_st_backup", backup_script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp) / "data"
        d.mkdir()
        c = sqlite3.connect(d / "terminal.db")
        c.execute("CREATE TABLE companies (cik INTEGER PRIMARY KEY, ticker TEXT)")
        c.execute("CREATE TABLE xbrl_facts (cik INTEGER, val REAL)")
        c.execute("CREATE TABLE pf_watchlists (id INTEGER PRIMARY KEY, name TEXT)")
        c.execute("INSERT INTO companies VALUES (1, 'AAA')")
        c.execute("INSERT INTO xbrl_facts VALUES (1, 99.0)")
        c.execute("INSERT INTO pf_watchlists VALUES (1, 'Main')")
        c.commit()
        c.close()
        (d / "settings.json").write_text('{"theme": "dark"}', encoding="utf-8")
        for mode, db_name in (("full", "terminal.db"), ("slim", "terminal.db"), ("personal", "personal.db")):
            out = mod.snapshot(d, Path(tmp) / f"{mode}.tar.gz", mode=mode)
            with tarfile.open(out, "r:gz") as tar:
                names = set(tar.getnames())
                assert {db_name, "settings.json"} <= names, (mode, names)
                ex_dir = Path(tmp) / f"ex_{mode}"
                ex_dir.mkdir()
                tar.extract(db_name, ex_dir, filter="data")
            chk = sqlite3.connect(ex_dir / db_name)
            try:
                assert chk.execute("SELECT name FROM pf_watchlists").fetchall() == [("Main",)], f"{mode} lost pf_watchlists"
                if mode == "slim":
                    assert chk.execute("SELECT COUNT(*) FROM xbrl_facts").fetchone()[0] == 0, "slim kept raw xbrl_facts"
                    assert chk.execute("SELECT ticker FROM companies").fetchall() == [("AAA",)], "slim lost companies"
                elif mode == "personal":
                    tbls = {r[0] for r in chk.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                    assert tbls == {"pf_watchlists"}, f"personal included non-pf tables: {tbls}"
            finally:
                chk.close()
    # Cloud mode lockdown: STOCKTERMINAL_MODE=cloud + STOCKTERMINAL_AI_KEY (pure ASGI, zero extra deps)
    import asyncio
    from . import ai, config
    from .app import server as srv

    def _asgi(method: str, path: str, body: dict | None = None):
        raw_body = json.dumps(body).encode("utf-8") if body is not None else b""
        hdrs = [(b"host", b"127.0.0.1:8765")]
        if body is not None:
            hdrs.append((b"content-type", b"application/json"))
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
                 "scheme": "http", "path": path, "raw_path": path.encode("ascii"), "query_string": b"",
                 "headers": hdrs, "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8765)}
        sent = {"done": False}
        out = {"status": 0, "headers": {}, "body": bytearray()}

        async def receive():
            if not sent["done"]:
                sent["done"] = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(msg):
            if msg["type"] == "http.response.start":
                out["status"] = msg["status"]
                out["headers"] = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in msg.get("headers", [])}
            elif msg["type"] == "http.response.body":
                out["body"].extend(msg.get("body", b""))

        asyncio.run(srv.app(scope, receive, send))
        return out["status"], out["headers"], bytes(out["body"])

    old_mode = os.environ.get("STOCKTERMINAL_MODE")
    old_ai_key = os.environ.get("STOCKTERMINAL_AI_KEY")
    try:
        os.environ["STOCKTERMINAL_MODE"] = "cloud"
        os.environ["STOCKTERMINAL_AI_KEY"] = "AIzaSyCloudManagedEnvKey1234"
        assert config.app_mode() == "cloud" and config.is_cloud()
        ai_st = ai.status()
        assert ai_st["connected"] and ai_st["managed"] and ai_st["key_last4"] == "" and ai_st["model"] == "auto"

        st_code, hdrs, raw = _asgi("GET", "/api/about")
        assert st_code == 200
        assert hdrs.get("x-content-type-options") == "nosniff"
        assert hdrs.get("x-frame-options") == "DENY"
        ab = json.loads(raw.decode("utf-8"))
        assert ab["mode"] == "cloud" and ab["kind"] == "cloud server" and ab["data_dir"] == ""

        # Local-only endpoints are disabled in cloud mode
        for method, path, body in (
            ("POST", "/api/data/open-folder", None),
            ("POST", "/api/reveal", {"path": "x"}),
            ("GET", "/api/app/update", None),
            ("POST", "/api/app/update", None),
            ("GET", "/api/data/setup", None),
            ("POST", "/api/load-index/popular", None),
            ("GET", "/api/report", None),
            ("PUT", "/api/ai/connect", {"api_key": "x"}),
            ("PUT", "/api/ai/model", {"model": "gemini-4-hydrogen"}),
        ):
            code, _, _ = _asgi(method, path, body)
            assert code == 404, f"expected 404 in cloud mode for {method} {path}, got {code}"

        # Cloud export streams a direct browser download instead of writing to server disk
        code, hdrs, raw = _asgi("POST", "/api/export", {"kind": "csv", "name": "Test Export", "data": "a,b\n1,2"})
        assert code == 200
        assert "attachment" in (hdrs.get("content-disposition") or "")
        assert b"a,b" in raw

        # Unauthenticated guests cannot mutate server settings in cloud mode (401)
        before_sec = st.read()["sec_email"]
        code, _, _ = _asgi("PUT", "/api/settings", {"sec_email": "attacker@example.com"})
        assert code == 401 and st.read()["sec_email"] == before_sec
    finally:
        if old_mode is None:
            os.environ.pop("STOCKTERMINAL_MODE", None)
        else:
            os.environ["STOCKTERMINAL_MODE"] = old_mode
        if old_ai_key is None:
            os.environ.pop("STOCKTERMINAL_AI_KEY", None)
        else:
            os.environ["STOCKTERMINAL_AI_KEY"] = old_ai_key

    return "server_url validation, cloud-mode lockdown/exports/env AI key, and online SQLite backups ok"


def fast_read_snapshots():
    """Offline check of Step A read layer: pooled read_conn, data_version invalidation, bulk screener
    build & persisted screener_snapshot, company_snapshot + live overlay, and batched Compare endpoints."""
    import datetime as dt
    import sqlite3
    import tempfile
    from . import db, dividends, screener
    from .app import estimates, server

    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "test.db"
        conn = sqlite3.connect(p)
        conn.executescript(db.SCHEMA)
        db._migrate(conn)
        today = dt.date.today()
        d1 = (today - dt.timedelta(days=10)).isoformat()
        d2 = (today - dt.timedelta(days=2)).isoformat()
        d_prev = (today - dt.timedelta(days=400)).isoformat()
        d_q1 = "2025-03-31"
        d_q2 = "2025-06-30"
        conn.execute("INSERT INTO companies (cik, ticker, name, sector, industry, fiscal_year_end) VALUES (1, 'AAA', 'Alpha Inc', 'Technology', 'Software', '1231')")
        conn.execute("INSERT INTO companies (cik, ticker, name, sector, industry, fiscal_year_end) VALUES (2, 'BBB', 'Beta Corp', 'Technology', 'Software', '1231')")
        conn.execute("INSERT INTO tickers (ticker, cik, name) VALUES ('AAA', 1, 'ALPHA INC')")
        conn.execute("INSERT INTO tickers (ticker, cik, name) VALUES ('BBB', 2, 'BETA CORP')")
        for cik, rev, eps in ((1, 1000.0, 5.0), (2, 2000.0, 10.0)):
            conn.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, calendar_quarter, start_date, end_date, value, unit) VALUES (?,?,?,?,?,?,?,?,?)",
                         (cik, "revenue", "FY", 2025, "2025Q4", "2025-01-01", "2025-12-31", rev, "USD"))
            conn.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, calendar_quarter, start_date, end_date, value, unit) VALUES (?,?,?,?,?,?,?,?,?)",
                         (cik, "eps_diluted", "FY", 2025, "2025Q4", "2025-01-01", "2025-12-31", eps, "USD"))
            conn.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, calendar_quarter, start_date, end_date, value, unit) VALUES (?,?,?,?,?,?,?,?,?)",
                         (cik, "revenue", "TTM", 2025, "2025Q4", "2025-01-01", "2025-12-31", rev, "USD"))
            conn.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, calendar_quarter, start_date, end_date, value, unit) VALUES (?,?,?,?,?,?,?,?,?)",
                         (cik, "eps_diluted", "TTM", 2025, "2025Q4", "2025-01-01", "2025-12-31", eps, "USD"))
            conn.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, calendar_quarter, start_date, end_date, value, unit) VALUES (?,?,?,?,?,?,?,?,?)",
                         (cik, "net_income", "TTM", 2025, "2025Q4", "2025-01-01", "2025-12-31", rev * 0.2, "USD"))
            conn.execute("INSERT INTO metrics (cik, metric, period_type, fiscal_year, calendar_quarter, end_date, value) VALUES (?,?,?,?,?,?,?)",
                         (cik, "roe", "TTM", 2025, "2025Q4", "2025-12-31", 0.25))
        for t, px1, px2, mcap in (("AAA", 90.0, 100.0, 10e9), ("BBB", 180.0, 200.0, 20e9)):
            conn.execute("INSERT INTO prices (ticker, date, close) VALUES (?,?,?)", (t, d_prev, px1 * 0.9))
            conn.execute("INSERT INTO prices (ticker, date, close) VALUES (?,?,?)", (t, d1, px1))
            conn.execute("INSERT INTO prices (ticker, date, close) VALUES (?,?,?)", (t, d2, px2))
            conn.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap, pe_ttm, dividend_yield) VALUES (?,?,?,?,?,?)",
                         (t, d_q1, px1, mcap * 0.9, 18.0, 0.02))
            conn.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap, pe_ttm, dividend_yield) VALUES (?,?,?,?,?,?)",
                         (t, d_q2, px1 * 1.05, mcap * 0.95, 19.0, 0.02))
            conn.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap, pe_ttm, dividend_yield) VALUES (?,?,?,?,?,?)",
                         (t, d2, px2, mcap, 20.0, 0.02))
            # Quarterly dividends for AAA so payout_bulk == current_payout is verified
            if t == "AAA":
                for qd in (today - dt.timedelta(days=280), today - dt.timedelta(days=190),
                           today - dt.timedelta(days=100), today - dt.timedelta(days=10)):
                    conn.execute("INSERT INTO dividends (ticker, date, amount) VALUES (?,?,?)", (t, qd.isoformat(), 0.5))
        conn.execute("INSERT INTO analyst_estimates (ticker, snapshot_date, section, period, field, value, text) VALUES ('AAA', ?, 'summary', '', 'forwardPE', 17.5, NULL)", (d2,))
        conn.execute("INSERT INTO analyst_estimates (ticker, snapshot_date, section, period, field, value, text) VALUES ('AAA', ?, 'price_target', '', 'mean', 120.0, NULL)", (d2,))
        conn.commit()

        # 1. Verify read_conn reuse + close_read_conns + data_version bump
        old_db_path, old_srv_path, old_est_path = db.DB_PATH, server.DB_PATH, estimates.DB_PATH
        try:
            db.DB_PATH = server.DB_PATH = estimates.DB_PATH = p
            db.close_read_conns()
            server._snap_mem.clear()
            server._meta_cache.clear()
            server._tickers.update(stamp=None, rows=[])
            screener.invalidate()

            with db.read_conn(p) as c1:
                id1 = id(c1)
            with db.read_conn(p) as c2:
                id2 = id(c2)
            assert id1 == id2, "read_conn did not reuse pooled connection"
            assert db.data_version(conn) == 0 and db.screener_version(conn) == 0

            # 2. Verify bulk screener.build matches single-company dividends.current_payout & estimates.brief
            rows = screener.build(conn)
            by_t = {r["ticker"]: r for r in rows}
            assert set(by_t) == {"AAA", "BBB"}, by_t.keys()
            exp_payout = dividends.current_payout(conn, "AAA", 1)
            assert by_t["AAA"]["payout_ratio"] == exp_payout, (by_t["AAA"]["payout_ratio"], exp_payout)
            exp_brief = estimates.brief("AAA", {"cik": 1, "fiscal_year_end": "1231"}, 100.0)
            assert by_t["AAA"]["fwd_pe"] == exp_brief["forward_pe"] == 17.5
            assert abs(by_t["AAA"]["target_upside"] - 0.2) < 1e-9

            # 3. Persisted screener_snapshot survives RAM cache clear
            screener.save_snapshot(conn, rows, version=0)
            screener.invalidate()
            loaded, ver = screener.load_snapshot()
            assert ver == 0 and [r["ticker"] for r in loaded] == ["BBB", "AAA"]

            # 4. Company snapshots + batched Compare + live overlay parity
            tbl = server.compare_table("AAA,BBB", live=0)
            assert set(tbl) == {"AAA", "BBB"} and tbl["AAA"]["price"] == 100.0 and tbl["BBB"]["price"] == 200.0
            assert conn.execute("SELECT COUNT(*) FROM company_snapshot").fetchone()[0] == 2
            # Live overlay adjusts price, valuation, 52W high, and target upside
            qt = {"regular": {"price": 125.0, "time": int(dt.datetime.now(dt.timezone.utc).timestamp()), "change_pct": 0.25},
                  "market_state": "REGULAR"}
            live_info = server._apply_live_company_info(tbl["AAA"], qt)
            assert live_info["price"] == 125.0 and abs(live_info["valuation"]["pe_ttm"] - 25.0) < 1e-6
            assert abs(live_info["valuation"]["dividend_yield"] - tbl["AAA"]["valuation"]["dividend_yield"] / 1.25) < 1e-9
            assert live_info["range_52w"]["high"] == 125.0
            assert abs(live_info["analyst"]["target_upside"] - (120.0 / 125.0 - 1)) < 1e-9

            # 5. Batched /api/fields, /api/estimates_annual, /api/series (item, metric, val) & /api/find
            flds = server.fields("AAA,BBB")
            keys = {f["key"] for g in flds for f in g["fields"]}
            assert {"item:revenue", "metric:roe", "val:pe_ttm", "est:forward_pe"} <= keys
            s_val = server.series("AAA,BBB", "val:pe_ttm", "TTM")
            assert len(s_val["AAA"]) >= 2 and s_val["AAA"][0][0] == "2025-03-31" and s_val["AAA"][0][1] == 18.0
            s_rev = server.series("AAA,BBB", "item:revenue", "FY")
            assert s_rev["AAA"][0][1] == 1000.0 and s_rev["BBB"][0][1] == 2000.0
            server._tickers.update(stamp=None, rows=[])
            hits = server.find("Alpha")
            assert any(h["ticker"] == "AAA" and h["loaded"] for h in hits), f"find missed AAA: {hits}"
            # flags_for persists inside company_snapshot and survives RAM cache clear
            server._flag_cache.clear()
            f1 = server.flags_for(1, "AAA")
            raw_snap = json.loads(conn.execute("SELECT payload FROM company_snapshot WHERE ticker='AAA'").fetchone()[0])
            assert "flags" in raw_snap, "flags_for was not persisted into company_snapshot"
            server._flag_cache.clear()
            server._snap_mem.clear()
            assert server.flags_for(1, "AAA") == f1, "persisted flags did not round-trip"

            # 6. Targeted version bump drops ONLY the updated ticker's company_snapshot
            #    and does NOT bump screener_version (so browsing never triggers a 556-company scan)
            v1 = db.bump_data_version(conn, ["AAA"])
            assert v1 == 1 and db.data_version(conn) == 1 and db.screener_version(conn) == 0
            left = [r[0] for r in conn.execute("SELECT ticker FROM company_snapshot")]
            assert left == ["BBB"], f"expected only BBB snapshot left, got {left}"
        finally:
            db.close_read_conns()
            conn.close()
            db.DB_PATH, server.DB_PATH, estimates.DB_PATH = old_db_path, old_srv_path, old_est_path
            server._snap_mem.clear()
            server._meta_cache.clear()
            server._tickers.update(stamp=None, rows=[])
            screener.invalidate()
    return "read pool, screener/company snapshots, live overlay, batched Compare and data_version ok"


def split_raw_db():
    """Offline check of Option B two-file layout: fresh split DB, legacy single-file fallback,
    splitdb migration with converted_from backfill + row-count verification, web server isolation,
    and full/slim backup handling."""
    import importlib.util
    import sqlite3
    import tarfile
    import tempfile
    from . import db, splitdb
    from .app import server

    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp) / "data"
        d.mkdir()
        main_p = d / "terminal.db"
        raw_p = d / "raw_facts.db"

        old_db, old_raw, old_data, old_srv = db.DB_PATH, db.RAW_DB_PATH, db.DATA_DIR, server.DB_PATH
        try:
            db.DB_PATH, db.RAW_DB_PATH, db.DATA_DIR, server.DB_PATH = main_p, raw_p, d, main_p
            db.close_read_conns()
            server._meta_cache.clear()

            # 1. Fresh install creates split layout automatically (raw tables in raw_facts.db, not main)
            c = db.connect()
            try:
                assert not db.has_raw_in_main(c), "fresh DB should not put xbrl_facts in terminal.db"
                assert raw_p.exists(), "fresh DB did not create raw_facts.db"
                c.execute("INSERT INTO companies (cik, ticker, name) VALUES (10, 'TST', 'Test Co')")
                c.execute("INSERT INTO xbrl_facts (cik, taxonomy, tag, unit, value, start_date, end_date, accn) "
                          "VALUES (10, 'us-gaap', 'Assets', 'USD', 100.0, '', '2025-12-31', '0001')")
                c.commit()
                assert c.execute("SELECT COUNT(*) FROM xbrl_facts").fetchone()[0] == 1
            finally:
                c.close()

            # 2. Legacy single-file DB: keep working without creating raw_facts.db, then migrate with splitdb
            d2 = Path(tmp) / "legacy"
            d2.mkdir()
            leg_main = d2 / "terminal.db"
            leg_raw = d2 / "raw_facts.db"
            db.DB_PATH, db.RAW_DB_PATH, db.DATA_DIR, server.DB_PATH = leg_main, leg_raw, d2, leg_main
            db.close_read_conns()
            server._meta_cache.clear()

            lc = sqlite3.connect(leg_main)
            lc.executescript(db.SCHEMA)
            db._migrate(lc)
            lc.execute("INSERT INTO companies (cik, ticker, name) VALUES (1, 'ASML', 'ASML Holding')")
            lc.execute("INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value, unit) "
                       "VALUES (1, 'revenue', 'FY', 2025, '2025-12-31', 30e9, 'USD')")
            lc.execute("INSERT INTO xbrl_facts (cik, taxonomy, tag, unit, value, start_date, end_date, accn) "
                       "VALUES (1, 'us-gaap', 'Assets', 'EUR', 50e9, '', '2025-12-31', 'a1')")
            lc.execute("INSERT INTO segment_facts (cik, accn, concept, breakdown, member, value, start_date, end_date) "
                       "VALUES (1, 'a1', 'Rev', 'geography', 'EU', 10e9, '2025-01-01', '2025-12-31')")
            lc.execute("INSERT INTO parsed_filings (cik, accn, parser_version) VALUES (1, 'a1', 5)")
            lc.execute("INSERT INTO pf_watchlists (id, name) VALUES (1, 'Core')")
            lc.commit()
            lc.close()

            # Legacy DB stays single-file on db.connect() until explicitly split
            c_leg = db.connect()
            try:
                assert db.has_raw_in_main(c_leg) and not leg_raw.exists()
                assert c_leg.execute("SELECT COUNT(*) FROM xbrl_facts").fetchone()[0] == 1
            finally:
                c_leg.close()

            # Run splitdb migration
            res = splitdb.split_database(leg_main, leg_raw, say=lambda *_: None)
            assert not res["already_split"] and leg_raw.exists()
            res2 = splitdb.split_database(leg_main, leg_raw, say=lambda *_: None)
            assert res2["already_split"]

            # Web server read path never opens raw_facts.db and still knows converted_from == 'EUR'
            with db.read_conn(leg_main) as ro:
                assert not db.has_raw_in_main(ro), "split terminal.db still has xbrl_facts"
            assert server.converted_from(1) == "EUR", f"expected EUR, got {server.converted_from(1)!r}"

            # CLI/ingest connect() attaches raw_facts.db seamlessly
            c_split = db.connect()
            try:
                assert c_split.execute("SELECT COUNT(*) FROM xbrl_facts").fetchone()[0] == 1
                assert c_split.execute("SELECT COUNT(*) FROM segment_facts").fetchone()[0] == 1
                assert c_split.execute("SELECT COUNT(*) FROM parsed_filings").fetchone()[0] == 1
                assert c_split.execute("SELECT name FROM pf_watchlists").fetchall() == [("Core",)]
            finally:
                c_split.close()

            # Backup script archives both files in full mode and only terminal.db in slim mode
            backup_script = ROOT / "deploy" / "backup_to_gdrive.py"
            spec = importlib.util.spec_from_file_location("_st_backup_split", backup_script)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            full_tar = mod.snapshot(d2, Path(tmp) / "split_full.tar.gz", mode="full")
            slim_tar = mod.snapshot(d2, Path(tmp) / "split_slim.tar.gz", mode="slim")
            with tarfile.open(full_tar, "r:gz") as tar:
                assert {"terminal.db", "raw_facts.db"} <= set(tar.getnames())
            with tarfile.open(slim_tar, "r:gz") as tar:
                names = set(tar.getnames())
                assert "terminal.db" in names and "raw_facts.db" not in names
        finally:
            db.close_read_conns()
            db.DB_PATH, db.RAW_DB_PATH, db.DATA_DIR, server.DB_PATH = old_db, old_raw, old_data, old_srv
            server._meta_cache.clear()
    return "fresh two-file DB, legacy single-file fallback, splitdb migration, server isolation and backups ok"


def ai_overview_checks():
    """AI overview context builder, Google AI Studio client, secret masking, caching and report scrubbing (offline)."""
    import sqlite3
    import tempfile
    from unittest.mock import patch
    from stockterminal import ai, ai_context, db, report

    # 1. Structured + think-tag + fallback parsing
    parsed = ai.parse_overview('<think>checking numbers</think>\n```json\n{"headline":"Solid compounder","snapshot":"Growing 15%.","valuation":"22x PE.","strengths":["High ROIC"],"risks":["Customer concentration"],"catalysts":["New product launch"]}\n```')
    assert not parsed["raw"] and parsed["headline"] == "Solid compounder" and parsed["strengths"] == ["High ROIC"]
    fallback = ai.parse_overview("Plain prose summary without JSON.")
    assert fallback["raw"] and "Plain prose summary" in fallback["snapshot"]

    # 2. Context builder + ai_cache + Google AI Studio direct routing & secret masking
    conn = sqlite3.connect(":memory:")
    conn.executescript(db.SCHEMA)
    conn.execute(
        "INSERT INTO companies (cik, ticker, name, exchange, sector, industry, employees, description) "
        "VALUES (101, 'ACME', 'Acme Corp', 'NASDAQ', 'Technology', 'Software', 5000, 'Cloud analytics platform.')"
    )
    conn.executemany(
        "INSERT INTO prices (ticker, date, close) VALUES ('ACME', ?, ?)",
        [("2025-12-01", 80.0), ("2026-11-30", 118.0), ("2026-12-01", 120.0)],
    )
    conn.execute(
        "INSERT INTO valuation_daily (ticker, date, close, market_cap, pe_ttm, ev_ebitda_ttm, pfcf_ttm) "
        "VALUES ('ACME', '2026-12-01', 120.0, 24e9, 24.0, 18.5, 22.0)"
    )
    conn.executemany(
        "INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value, unit) VALUES (101, ?, ?, ?, ?, ?, 'USD')",
        [
            ("revenue", "TTM", 2026, "2026-09-30", 5e9),
            ("net_income", "TTM", 2026, "2026-09-30", 1e9),
            ("fcf", "TTM", 2026, "2026-09-30", 1.1e9),
            ("cash_and_sti", "Q", 2026, "2026-09-30", 3e9),
            ("total_debt", "Q", 2026, "2026-09-30", 1e9),
            ("revenue", "FY", 2025, "2025-12-31", 4.5e9),
        ],
    )
    conn.execute(
        "INSERT INTO metrics (cik, metric, period_type, fiscal_year, end_date, value) "
        "VALUES (101, 'revenue_yoy', 'TTM', 2026, '2026-09-30', 0.16)"
    )
    conn.execute(
        "INSERT INTO segment_financials (cik, breakdown, member_key, member_label, in_partition, item, period_type, fiscal_year, end_date, value) "
        "VALUES (101, 'product', 'cloud', 'Cloud', 1, 'revenue', 'FY', 2025, '2025-12-31', 3.5e9)"
    )
    conn.execute(
        "INSERT INTO news_cache (symbol, data, fetched) VALUES ('ACME', ?, 1700000000)",
        (json.dumps([{"title": "Acme launches AI suite", "published": "2026-11-28T12:00:00Z", "source": "Reuters"}]),),
    )
    conn.commit()

    ctx1 = ai_context.build(conn, "ACME")
    assert ctx1["has_data"] and ctx1["packet"]["valuation"]["pe_ttm"] == "24.0x"
    assert any("Acme launches AI suite" in h for h in ctx1["packet"]["recent_news"])

    class _Resp:
        def __init__(self, status_code, data):
            self.status_code = status_code
            self._data = data
            self.text = json.dumps(data) if isinstance(data, dict) else str(data)
        def json(self):
            if not isinstance(self._data, dict):
                raise ValueError("not json")
            return self._data

    old_path = ai.PATH
    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            ai.PATH = Path(tmp) / "ai.json"
            assert not ai.status()["connected"]

            calls = {"models": [], "mode": "cascade"}
            def _fake_get(url, headers=None, timeout=None):
                assert url == ai.GEMINI_STUDIO_MODELS_URL
                assert headers.get("Authorization") == "Bearer AIzaSyFakeFreeKey9999"
                # Includes noisy image/audio/robotics/legacy models to verify strict filtering to the curated 6
                return _Resp(200, {"data": [
                    {"id": "models/gemini-2.5-flash-preview-tts"},
                    {"id": "models/gemini-3-pro-image"},
                    {"id": "models/gemini-robotics-er-2-preview"},
                    {"id": "models/lyria-3.5"},
                    {"id": "models/gemini-4-hydrogen"},
                    {"id": "models/gemini-3.6-flash"},
                    {"id": "models/gemini-3.5-flash"},
                    {"id": "models/gemini-3.5-flash-lite"},
                    {"id": "models/gemma-4-31b-it"},
                    {"id": "models/gemma-4-26b-a4b-it"},
                ]})

            def _fake_post(url, headers=None, json=None, timeout=None):
                body = json or {}
                m = body.get("model") or ""
                calls["models"].append(m)
                assert url == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
                assert "/v1/chat/completions" not in url
                assert headers.get("Authorization") == "Bearer AIzaSyFakeFreeKey9999"
                assert body.get("max_tokens", 0) >= 8192
                if calls["mode"] == "cascade":
                    if m == "gemini-3.5-flash-lite":
                        return _Resp(429, {"error": {"message": "Quota exceeded"}})
                    if m == "gemma-4-31b-it":
                        return _Resp(503, {"error": {"message": "Model overloaded"}})
                    if m == "gemma-4-26b-a4b-it":
                        raise ai.requests.Timeout("stalled")
                    if m == "gemini-3.5-flash":
                        return _Resp(200, {"model": m, "choices": [{"message": {"content": ""}}]})
                if calls["mode"] == "auth_fail":
                    return _Resp(401, {"error": {"message": "Invalid key"}})
                if calls["mode"] == "hydrogen_retry" and m == "gemini-4-hydrogen" and "reasoning_effort" in body:
                    assert body["reasoning_effort"] == "low"
                    return _Resp(400, {"error": {"message": "reasoning_effort unsupported"}})
                return _Resp(200, {
                    "model": m,
                    "choices": [{
                        "message": {
                            "content": '{"headline":"Strong cloud growth at 24x P/E.","snapshot":"Revenue reached $5.00B (+16.0% YoY).","valuation":"Trades at 24.0x P/E and 18.5x EV/EBITDA.","strengths":["$2.00B net cash balance sheet"],"risks":["Single-product concentration"],"catalysts":["Acme launches AI suite"]}'
                        }
                    }],
                })

            with patch.object(ai.requests, "get", side_effect=_fake_get), patch.object(ai.requests, "post", side_effect=_fake_post):
                st = ai.connect(api_key="AIzaSyFakeFreeKey9999")
                assert st["connected"] and st["model"] == "auto"
                assert st["models"] == ai.GEMINI_STUDIO_MODELS  # exact ranked list, zero audio/image/robotics junk
                assert st["routes"]["overview"]["model"] == "gemini-3.5-flash-lite"
                assert st["key_last4"] == "9999" and "AIzaSyFakeFreeKey9999" not in json.dumps(st)

                # Uncached overview reports the routed primary model (not 'auto')
                before = ai.get_overview("ACME", conn=conn)
                assert before["connected"] and not before["cached"] and before["model"] == "gemini-3.5-flash-lite"

                # Full cascade: 429 -> 503 -> timeout -> empty reply -> succeeds on gemini-3.6-flash
                gen = ai.generate_overview("ACME", conn=conn)
                assert gen["cached"] and gen["model"] == "gemini-3.6-flash"
                assert calls["models"] == [
                    "gemini-3.5-flash-lite",
                    "gemma-4-31b-it",
                    "gemma-4-26b-a4b-it",
                    "gemini-3.5-flash",
                    "gemini-3.6-flash",
                ]
                assert gen["overview"]["headline"] == "Strong cloud growth at 24x P/E."

                # Cooldown skips the 4 failed models immediately on the next call (hits gemini-3.6-flash directly)
                calls["models"].clear()
                gen_cool = ai.generate_overview("ACME", conn=conn)
                assert gen_cool["model"] == "gemini-3.6-flash" and calls["models"] == ["gemini-3.6-flash"]

                # 401 auth error fails fast without walking the fallback chain
                ai.clear_cooldowns()
                calls["models"].clear()
                calls["mode"] = "auth_fail"
                try:
                    ai.generate_overview("ACME", conn=conn)
                    raise AssertionError("expected AIError on 401")
                except ai.AIError:
                    assert calls["models"] == ["gemini-3.5-flash-lite"]

                # Manual override to gemini-4-hydrogen + reasoning_effort retry + refresh keeps override
                st_sw = ai.set_model("gemini-4-hydrogen")
                assert st_sw["model"] == "gemini-4-hydrogen" and st_sw["routes"]["overview"]["model"] == "gemini-4-hydrogen"
                st_ref = ai.refresh_models()
                assert st_ref["model"] == "gemini-4-hydrogen" and st_ref["models"] == ai.GEMINI_STUDIO_MODELS
                calls["models"].clear()
                calls["mode"] = "hydrogen_retry"
                gen2 = ai.generate_overview("ACME", conn=conn)
                assert gen2["model"] == "gemini-4-hydrogen" and calls["models"] == ["gemini-4-hydrogen", "gemini-4-hydrogen"]

                # Switching back to auto restores task-based routing
                st_auto = ai.set_model("auto")
                assert st_auto["model"] == "auto" and st_auto["routes"]["overview"]["model"] == "gemini-3.5-flash-lite"

                cached = ai.get_overview("ACME", conn=conn)
                assert cached["cached"] and not cached["data_changed"]

                # Changing stored revenue flips data_changed to True
                conn.execute("UPDATE financials SET value = 6e9 WHERE cik=101 AND item='revenue' AND period_type='TTM'")
                conn.commit()
                stale = ai.get_overview("ACME", conn=conn)
                assert stale["cached"] and stale["data_changed"]

                disc = ai.disconnect()
                assert not disc["connected"]
    finally:
        ai.clear_cooldowns()
        ai.PATH = old_path
        conn.close()

    # 3. Problem-report scrubber strips auth tokens and secrets
    scrubbed = report.scrub('Authorization: Bearer secret12345678 ya29.a0AfH6SMabcdef12345 1//0gRefreshTokenSecretValue12345 "api_key": "AIzaSyTopSecret9999"')
    for leak in ("secret12345678", "ya29.a0AfH6SM", "1//0gRefreshToken", "AIzaSyTopSecret9999"):
        assert leak not in scrubbed, f"report.scrub leaked {leak!r}: {scrubbed}"

    return "context packet, task routing, 429/503/timeout/empty fallback + cooldowns, auth fail-fast, ai_cache staleness and scrubbing ok"


def cloud_auth_isolation():
    """Offline check of Cloud-first Phase 2: Google OAuth (PKCE + RS256 JWKS), invite-only allowlist & admin
    roles, opaque SHA-256 session cookies, strict CSRF checks, per-user DB/settings/AES-GCM T212 isolation,
    per-user AI daily quotas, all-DB earnings calendar with watchlist badges, and migrate_user."""
    import asyncio
    import base64
    import datetime as dt
    import sqlite3
    import tempfile
    import urllib.parse
    from unittest.mock import patch

    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding, rsa

    from . import ai, auth, config, db, migrate_user, settings as st, trading212
    from .app import server as srv

    # Ephemeral RSA keypair + JWK for real offline RS256 Google ID-token verification
    priv_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_nums = priv_key.public_key().public_numbers()

    def _b64u(b: bytes) -> str:
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")

    def _int_b64u(n: int) -> str:
        raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
        return _b64u(raw)

    jwks = {
        "test-kid-1": {
            "kty": "RSA",
            "kid": "test-kid-1",
            "alg": "RS256",
            "n": _int_b64u(pub_nums.n),
            "e": _int_b64u(pub_nums.e),
        }
    }

    def _sign_id_token(claims: dict, kid: str = "test-kid-1") -> str:
        h = _b64u(json.dumps({"alg": "RS256", "typ": "JWT", "kid": kid}, separators=(",", ":")).encode("utf-8"))
        p = _b64u(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
        sig = priv_key.sign(f"{h}.{p}".encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
        return f"{h}.{p}.{_b64u(sig)}"

    def _asgi(method: str, path: str, body=None, cookie: str | None = None, extra_headers=None):
        raw_body = json.dumps(body).encode("utf-8") if body is not None else b""
        p_part, _, qs_part = path.partition("?")
        hdrs = [(b"host", b"127.0.0.1")]
        if body is not None:
            hdrs.append((b"content-type", b"application/json"))
        if cookie:
            hdrs.append((b"cookie", f"{auth.SESSION_COOKIE}={cookie}".encode("ascii")))
        for k, v in (extra_headers or {}).items():
            hdrs.append((k.lower().encode("latin-1"), v.encode("latin-1")))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
            "scheme": "http", "path": p_part, "raw_path": p_part.encode("ascii"),
            "query_string": qs_part.encode("ascii"), "headers": hdrs,
            "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8765),
        }
        sent = {"done": False}
        out = {"status": 0, "headers": {}, "body": bytearray()}

        async def receive():
            if not sent["done"]:
                sent["done"] = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(msg):
            if msg["type"] == "http.response.start":
                out["status"] = msg["status"]
                out["headers"] = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in msg.get("headers", [])}
            elif msg["type"] == "http.response.body":
                out["body"].extend(msg.get("body", b""))

        asyncio.run(srv.app(scope, receive, send))
        return out["status"], out["headers"], bytes(out["body"])

    env_keys = (
        "STOCKTERMINAL_MODE", "STOCKTERMINAL_GOOGLE_CLIENT_ID", "STOCKTERMINAL_GOOGLE_CLIENT_SECRET",
        "STOCKTERMINAL_SECRET_KEY", "STOCKTERMINAL_INVITE_ONLY", "STOCKTERMINAL_ALLOWED_EMAILS",
        "STOCKTERMINAL_ADMIN_EMAILS", "STOCKTERMINAL_AI_DAILY_LIMIT", "STOCKTERMINAL_AI_KEY",
    )
    saved_env = {k: os.environ.get(k) for k in env_keys}
    old_users_db, old_users_dir = auth.USERS_DB_PATH, auth.USERS_DIR
    old_db_path, old_srv_db = db.DB_PATH, srv.DB_PATH
    old_t212_cache = dict(trading212._cache)

    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            tmp_p = Path(tmp)
            mkt_db = tmp_p / "terminal.db"
            c = sqlite3.connect(mkt_db)
            c.executescript(db.SERVING_SCHEMA)
            db._migrate(c)
            today = dt.date.today()
            d_next = (today + dt.timedelta(days=5)).isoformat()
            c.execute("INSERT INTO companies (cik, ticker, name, sector, industry) VALUES (1, 'AAPL', 'Apple Inc.', 'Technology', 'Consumer Electronics')")
            c.execute("INSERT INTO companies (cik, ticker, name, sector, industry) VALUES (2, 'MSFT', 'Microsoft Corp', 'Technology', 'Software')")
            c.execute("INSERT INTO tickers (ticker, cik, name) VALUES ('AAPL', 1, 'APPLE INC')")
            c.execute("INSERT INTO tickers (ticker, cik, name) VALUES ('MSFT', 2, 'MICROSOFT CORP')")
            c.execute("INSERT INTO prices (ticker, date, close) VALUES ('AAPL', ?, 200.0)", (today.isoformat(),))
            c.execute("INSERT INTO prices (ticker, date, close) VALUES ('MSFT', ?, 400.0)", (today.isoformat(),))
            c.execute("INSERT INTO pf_events VALUES ('AAPL', ?, ?)", (json.dumps({"version": 2, "earnings": [d_next], "results": []}), time.time()))
            c.execute("INSERT INTO pf_events VALUES ('MSFT', ?, ?)", (json.dumps({"version": 2, "earnings": [d_next], "results": []}), time.time()))
            c.execute("INSERT INTO ai_cache (ticker, kind, model, data_hash, content, created_at) VALUES ('AAPL', 'overview', 'gemini-3.5-flash-lite', 'h1', ?, ?)",
                      (json.dumps({"headline": "Cached Apple summary.", "snapshot": "Strong margins.", "valuation": "Fair.", "strengths": [], "risks": [], "catalysts": []}), time.time()))
            c.commit()
            c.close()

            db.close_read_conns()
            auth.USERS_DB_PATH = tmp_p / "users.db"
            auth.USERS_DIR = tmp_p / "users"
            db.DB_PATH = mkt_db
            srv.DB_PATH = mkt_db
            trading212._cache.clear()

            os.environ["STOCKTERMINAL_MODE"] = "cloud"
            os.environ["STOCKTERMINAL_GOOGLE_CLIENT_ID"] = "client-id-test.apps.googleusercontent.com"
            os.environ["STOCKTERMINAL_GOOGLE_CLIENT_SECRET"] = "client-secret-test"
            os.environ["STOCKTERMINAL_SECRET_KEY"] = "test-secret-key-for-aes-gcm-256-bit"
            os.environ["STOCKTERMINAL_INVITE_ONLY"] = "1"
            os.environ["STOCKTERMINAL_ALLOWED_EMAILS"] = "alice@example.com,bob@example.com"
            os.environ["STOCKTERMINAL_ADMIN_EMAILS"] = "admin@example.com"
            os.environ["STOCKTERMINAL_AI_DAILY_LIMIT"] = "1"
            os.environ["STOCKTERMINAL_AI_KEY"] = "AIzaSyCloudTestKey9999"

            # 1. Google OAuth PKCE + JWKS + invite-only + admin promotion + replay prevention
            def _do_google_login(email: str, sub: str, name: str, email_verified: bool = True, tamper_nonce: bool = False):
                auth_url = auth.start_google_oauth("http://127.0.0.1/api/auth/google/callback", next_path="/#/portfolio")
                qs = urllib.parse.parse_qs(urllib.parse.urlsplit(auth_url).query)
                state = qs["state"][0]
                nonce = qs["nonce"][0]
                assert qs["code_challenge_method"] == ["S256"] and qs["scope"] == ["openid email profile"]

                now_ts = int(time.time())
                id_tok = _sign_id_token({
                    "iss": "https://accounts.google.com",
                    "aud": "client-id-test.apps.googleusercontent.com",
                    "sub": sub,
                    "email": email,
                    "email_verified": email_verified,
                    "name": name,
                    "picture": "https://example.com/pic.png",
                    "nonce": "wrong-nonce" if tamper_nonce else nonce,
                    "iat": now_ts,
                    "exp": now_ts + 3600,
                })

                class _TokResp:
                    status_code = 200
                    def json(self):
                        return {"id_token": id_tok, "access_token": "ya29.fake"}

                seen_post = {}
                def _fake_post(url, data=None, timeout=None):
                    seen_post["url"] = url
                    seen_post["data"] = data
                    return _TokResp()

                with patch.object(auth.requests, "post", side_effect=_fake_post):
                    res = auth.complete_google_oauth(
                        code="auth-code-123",
                        state=state,
                        redirect_uri="http://127.0.0.1/api/auth/google/callback",
                        user_agent="selftest",
                        jwks=jwks,
                    )
                assert seen_post["url"] == auth.GOOGLE_TOKEN_URL and seen_post["data"]["code_verifier"]
                return res, state

            # Stranger rejected under invite-only (no user created)
            try:
                _do_google_login("stranger@example.com", "sub-stranger", "Stranger")
                raise AssertionError("stranger should be blocked by invite_only")
            except auth.AuthError as e:
                assert e.code == "invite_only" and e.status_code == 403

            # Bad nonce & unverified email rejected
            for kw, expected in (({"tamper_nonce": True}, "invalid_nonce"), ({"email_verified": False}, "email_unverified")):
                try:
                    _do_google_login("alice@example.com", "sub-alice", "Alice", **kw)
                    raise AssertionError(f"expected {expected}")
                except auth.AuthError as e:
                    assert e.code == expected, e.code

            # Alice, Bob, and Admin sign in cleanly
            (alice, alice_tok, alice_next), used_state = _do_google_login("alice@example.com", "sub-alice", "Alice")
            assert alice["role"] == "user" and alice_next == "/#/portfolio"
            # Replay of consumed state fails
            try:
                auth.complete_google_oauth("auth-code-123", used_state, "http://127.0.0.1/api/auth/google/callback", jwks=jwks)
                raise AssertionError("replayed OAuth state accepted")
            except auth.AuthError as e:
                assert e.code == "invalid_state"

            (bob, bob_tok, _), _ = _do_google_login("bob@example.com", "sub-bob", "Bob")
            (admin, admin_tok, _), _ = _do_google_login("admin@example.com", "sub-admin", "Admin")
            assert bob["role"] == "user" and admin["role"] == "admin"

            # Raw session tokens are never stored in users.db (SHA-256 hash only)
            uconn = auth.connect()
            try:
                stored_hashes = [r["token_hash"] for r in uconn.execute("SELECT token_hash FROM sessions")]
                assert alice_tok not in stored_hashes and len(stored_hashes) == 3
            finally:
                uconn.close()

            # 2. Guest vs signed-in routes, CSRF checks, and admin lockdown
            code, _, raw = _asgi("GET", "/api/auth/me")
            assert code == 200 and json.loads(raw)["user"] is None
            code, _, raw = _asgi("GET", "/api/auth/me", cookie=alice_tok)
            me = json.loads(raw)
            assert code == 200 and me["user"]["email"] == "alice@example.com" and me["ai_quota"]["limit"] == 1

            # Guest blocked on personal routes (401), allowed on public cached AI & earnings calendar
            for m, p, b in (
                ("GET", "/api/watchlists", None),
                ("GET", "/api/portfolio", None),
                ("GET", "/api/alerts", None),
                ("GET", "/api/tax", None),
                ("PUT", "/api/settings", {"theme": "dark"}),
                ("POST", "/api/ai/overview/AAPL", None),
            ):
                code, _, _ = _asgi(m, p, b)
                assert code == 401, f"expected 401 for guest {m} {p}, got {code}"

            # Cached AI overview is publicly readable by guests
            code, _, raw = _asgi("GET", "/api/ai/overview/AAPL")
            assert code == 200 and json.loads(raw)["overview"]["headline"] == "Cached Apple summary."

            # Strict CSRF checks on state-changing requests
            for bad_hdrs in (
                {"Sec-Fetch-Site": "cross-site"},
                {"Origin": "null"},
                {"Referer": "https://evil.example/attack"},
            ):
                code, _, _ = _asgi("PUT", "/api/settings", {"theme": "dark"}, cookie=alice_tok, extra_headers=bad_hdrs)
                assert code == 403, f"expected 403 CSRF block for {bad_hdrs}, got {code}"

            # Admin-only endpoints reject regular user (403)
            assert _asgi("POST", "/api/load/AAPL", cookie=alice_tok)[0] == 403
            assert _asgi("POST", "/api/update/AAPL?force=1", cookie=alice_tok)[0] == 403

            # 3. Two-user isolation: watchlists, settings, and AES-GCM encrypted Trading 212
            code, _, raw = _asgi("POST", "/api/watchlists", {"name": "Alice Picks", "ticker": "AAPL"}, cookie=alice_tok)
            assert code == 200 and json.loads(raw)["lists"][0]["tickers"] == ["AAPL"]

            # Bob sees ZERO watchlists from Alice
            code, _, raw = _asgi("GET", "/api/watchlists", cookie=bob_tok)
            assert code == 200 and json.loads(raw)["lists"] == []

            # Alice updates theme (and cannot overwrite sec_email); Bob still sees light theme
            code, _, raw = _asgi("PUT", "/api/settings", {"theme": "dark", "sec_email": "bad@example.com"}, cookie=alice_tok)
            assert code == 200 and json.loads(raw)["theme"] == "dark" and json.loads(raw)["sec_email"] == ""
            code, _, raw = _asgi("GET", "/api/settings", cookie=bob_tok)
            assert code == 200 and json.loads(raw)["theme"] == "light"

            # Encrypted Trading 212 credentials bound to user_id via AAD
            with patch.object(trading212, "_summary", return_value={"id": 999, "currency": "EUR", "totalValue": 1000}):
                with auth.as_user(alice["id"]):
                    trading212.connect("alice-api-key-1234", "alice-secret-xyz")
                    assert trading212.status()["connected"] and trading212.status()["key_hint"] == "1234"
                enc_file = auth.user_dir(alice["id"]) / "trading212.enc.json"
                raw_disk = enc_file.read_text(encoding="utf-8")
                assert "alice-api-key-1234" not in raw_disk and "alice-secret-xyz" not in raw_disk
                # Bob cannot see Alice's T212, nor decrypt Alice's ciphertext with Bob's AAD
                with auth.as_user(bob["id"]):
                    assert not trading212.status()["connected"]
                try:
                    auth.decrypt_json(json.loads(raw_disk), aad=f"t212:{bob['id']}", purpose="t212")
                    raise AssertionError("cross-user AAD decrypt succeeded")
                except auth.CryptoError:
                    pass

            # 4. All-database earnings calendar (public for guests + subtle watchlist flag for Alice)
            code, _, raw = _asgi("GET", "/api/earnings-calendar")
            cal_guest = json.loads(raw)
            assert code == 200 and {x["ticker"] for x in cal_guest["companies"]} == {"AAPL", "MSFT"}
            assert all(not x["watched"] for x in cal_guest["companies"])
            code, _, raw = _asgi("GET", "/api/earnings-calendar", cookie=alice_tok)
            cal_alice = {x["ticker"]: x for x in json.loads(raw)["companies"]}
            assert code == 200 and cal_alice["AAPL"]["watched"] is True and cal_alice["MSFT"]["watched"] is False

            # 5. Per-user daily AI quota (limit=1 -> 1st succeeds, 2nd returns 429)
            fake_ov = {"ticker": "AAPL", "connected": True, "cached": True, "model": "gemini-3.5-flash-lite",
                       "overview": {"headline": "Fresh.", "snapshot": "S", "valuation": "V", "strengths": [], "risks": [], "catalysts": []},
                       "created_at": time.time(), "data_changed": False}
            with patch.object(ai, "generate_overview", return_value=fake_ov):
                c1, _, r1 = _asgi("POST", "/api/ai/overview/AAPL", cookie=alice_tok)
                assert c1 == 200 and json.loads(r1)["quota"]["remaining"] == 0
                c2, _, _ = _asgi("POST", "/api/ai/overview/AAPL", cookie=alice_tok)
                assert c2 == 429

            # 6. Logout revokes session
            assert _asgi("POST", "/api/auth/logout", cookie=alice_tok)[0] == 200
            assert json.loads(_asgi("GET", "/api/auth/me", cookie=alice_tok)[2])["user"] is None

            # 7. migrate_user copies personal tables, settings (minus sec_email), and encrypts T212, then links on Google sign-in
            src_db = tmp_p / "legacy.db"
            lc = sqlite3.connect(src_db)
            lc.executescript(db.SERVING_SCHEMA)
            db._migrate(lc)
            lc.execute("INSERT INTO pf_watchlists (id, name, position, created) VALUES (1, 'Legacy List', 0, '2026-01-01')")
            lc.execute("INSERT INTO pf_watch (list_id, ticker, position, added) VALUES (1, 'MSFT', 0, '2026-01-01')")
            lc.commit()
            lc.close()
            src_set = tmp_p / "legacy_settings.json"
            src_set.write_text(json.dumps({"theme": "dark", "sec_email": "private@example.com"}), encoding="utf-8")
            src_t212 = tmp_p / "legacy_t212.json"
            src_t212.write_text(json.dumps({"key": "mig-key-8888", "secret": "mig-sec", "account_id": 42, "currency": "EUR"}), encoding="utf-8")

            mig = migrate_user.migrate(
                email="admin@example.com",
                admin=True,
                source_db=src_db,
                source_settings=src_set,
                source_t212=src_t212,
                users_db=auth.USERS_DB_PATH,
                users_dir=auth.USERS_DIR,
                overwrite=True,
            )
            assert mig["user"]["id"] == admin["id"] and mig["tables"]["pf_watch"] == 1 and mig["settings_copied"] and mig["t212_migrated"]
            with auth.as_user(admin["id"]):
                assert st.read()["theme"] == "dark" and st.read()["sec_email"] == ""
                assert trading212.status()["connected"] and trading212.status()["key_hint"] == "8888"
                ac = db.personal_conn()
                try:
                    assert ac.execute("SELECT ticker FROM pf_watch").fetchall() == [("MSFT",)]
                finally:
                    ac.close()
            db.close_read_conns()
    finally:
        db.close_read_conns()
        auth.USERS_DB_PATH = old_users_db
        auth.USERS_DIR = old_users_dir
        db.DB_PATH = old_db_path
        srv.DB_PATH = old_srv_db
        trading212._cache.clear()
        trading212._cache.update(old_t212_cache)
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    return "OAuth PKCE/JWKS, invite-only, SHA-256 sessions, CSRF, 2-user isolation, AES-GCM T212, AI quotas, earnings & migration ok"


def cloud_phase3_hardening():
    """Offline check of Cloud-first Phase 3: ntfy_server SSRF lock, Cache-Control / Vary headers,
    /api/health, loopback-only trusted proxy IP & rate limiting, single-flight quote coalescing,
    and chunked AES-256-GCM multi-user backups (scrubbing sessions/oauth_states)."""
    import asyncio
    import importlib.util
    import sqlite3
    import tarfile
    import tempfile
    from unittest.mock import patch

    from . import alerts, auth, db, quote
    from .app import server as srv

    def _asgi(method: str, path: str, body=None, cookie: str | None = None, extra_headers=None, client_ip="127.0.0.1"):
        raw_body = json.dumps(body).encode("utf-8") if body is not None else b""
        p_part, _, qs_part = path.partition("?")
        hdrs = [(b"host", b"127.0.0.1")]
        if body is not None:
            hdrs.append((b"content-type", b"application/json"))
        if cookie:
            hdrs.append((b"cookie", f"{auth.SESSION_COOKIE}={cookie}".encode("ascii")))
        for k, v in (extra_headers or {}).items():
            hdrs.append((k.lower().encode("latin-1"), v.encode("latin-1")))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
            "scheme": "http", "path": p_part, "raw_path": p_part.encode("ascii"),
            "query_string": qs_part.encode("ascii"), "headers": hdrs,
            "client": (client_ip, 12345), "server": ("127.0.0.1", 8765),
        }
        sent = {"done": False}
        out = {"status": 0, "headers": {}, "body": bytearray()}

        async def receive():
            if not sent["done"]:
                sent["done"] = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(msg):
            if msg["type"] == "http.response.start":
                out["status"] = msg["status"]
                out["headers"] = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in msg.get("headers", [])}
            elif msg["type"] == "http.response.body":
                out["body"].extend(msg.get("body", b""))

        asyncio.run(srv.app(scope, receive, send))
        return out["status"], out["headers"], bytes(out["body"])

    old_mode = os.environ.get("STOCKTERMINAL_MODE")
    old_users_db, old_users_dir = auth.USERS_DB_PATH, auth.USERS_DIR
    old_quote_cache = dict(quote._cache)
    old_health = dict(quote._health)
    old_rate_hits = dict(srv._RATE_HITS)

    try:
        os.environ["STOCKTERMINAL_MODE"] = "cloud"
        srv._RATE_HITS.clear()

        # 1. ntfy_server SSRF lockdown in cloud mode
        assert alerts.validate_ntfy_server("https://ntfy.sh") == "https://ntfy.sh"
        assert alerts.validate_ntfy_server("") == "https://ntfy.sh"
        for bad_url in ("http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:8765/api/health", "https://evil.example"):
            try:
                alerts.validate_ntfy_server(bad_url)
                raise AssertionError(f"SSRF url allowed: {bad_url}")
            except ValueError:
                pass
        try:
            alerts.push({"ntfy_topic": "t", "ntfy_server": "http://169.254.169.254/"}, "hi", "body")
            raise AssertionError("alerts.push accepted non-ntfy.sh URL in cloud mode")
        except ValueError:
            pass

        # 2. /api/health, private/no-store + Vary: Cookie defaults, and immutable static asset headers
        code, hdrs, raw = _asgi("GET", "/api/health")
        assert code == 200 and json.loads(raw)["ok"] is True and json.loads(raw)["mode"] == "cloud"
        assert "private" in (hdrs.get("cache-control") or "") and "no-store" in (hdrs.get("cache-control") or "")
        assert "cookie" in (hdrs.get("vary") or "").lower()

        assets = sorted((NEW_UI / "assets").glob("*.js"))
        assert assets, "no built JS asset found"
        code, hdrs, _ = _asgi("GET", f"/static/new/assets/{assets[0].name}")
        assert code == 200 and "immutable" in (hdrs.get("cache-control") or "") and "public" in (hdrs.get("cache-control") or "")

        # 3. Trusted proxy IP spoofing protection + client-error rate limit (10/min)
        # Non-loopback peer trying to spoof CF-Connecting-IP still hits the real peer's rate bucket
        for i in range(10):
            c, _, _ = _asgi("POST", "/api/client-error", {"page": "/test", "message": "m"},
                            extra_headers={"CF-Connecting-IP": f"203.0.113.{i}"}, client_ip="198.51.100.7")
            assert c == 200, f"expected 200 on attempt {i}, got {c}"
        c11, _, _ = _asgi("POST", "/api/client-error", {"page": "/test", "message": "m"},
                          extra_headers={"CF-Connecting-IP": "203.0.113.99"}, client_ip="198.51.100.7")
        assert c11 == 429, f"expected 429 after 10 client-error calls despite spoofed CF header, got {c11}"

        # 4. Settings rejects custom ntfy_server in cloud mode (400)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            tmp_p = Path(tmp)
            auth.USERS_DB_PATH = tmp_p / "users.db"
            auth.USERS_DIR = tmp_p / "users"
            u = auth.ensure_user("phase3@example.com", name="Phase3")
            tok = auth.create_session(u["id"])
            code, _, _ = _asgi("PUT", "/api/settings",
                               {"prefs_changes": [{"group": "alerts", "key": "ntfy_server", "value": "http://169.254.169.254"}]},
                               cookie=tok)
            assert code == 400, f"expected 400 rejecting custom ntfy_server, got {code}"

            # 5. Encrypted multi-user backup (scrubs sessions & oauth_states, encrypts archive with AES-256-GCM)
            data_dir = tmp_p / "data"
            data_dir.mkdir()
            tdb = sqlite3.connect(data_dir / "terminal.db")
            tdb.executescript(db.SERVING_SCHEMA)
            db._migrate(tdb)
            tdb.execute("INSERT INTO companies (cik, ticker, name) VALUES (1, 'TEST', 'Test Co')")
            tdb.commit()
            tdb.close()

            # Copy users.db + create an active session & oauth_state + per-user folder
            auth.USERS_DB_PATH = data_dir / "users.db"
            auth.USERS_DIR = data_dir / "users"
            u2 = auth.ensure_user("backup@example.com", name="Backup User")
            auth.create_session(u2["id"])
            uc = auth.connect()
            uc.execute("INSERT INTO oauth_states VALUES ('sh', 'cv', 'nn', '/', 1.0, 9999999999.0)")
            uc.commit()
            uc.close()
            pconn = db.user_conn(u2["id"], users_dir=data_dir / "users", market_path=data_dir / "terminal.db")
            pconn.execute("INSERT INTO pf_watchlists (id, name, position, created) VALUES (1, 'Saved', 0, '2026-01-01')")
            pconn.commit()
            pconn.close()
            (data_dir / "users" / u2["id"] / "settings.json").write_text('{"theme":"dark"}', encoding="utf-8")
            (data_dir / "users" / u2["id"] / "trading212.enc.json").write_text('{"v":1,"ct":"cipher"}', encoding="utf-8")

            spec = importlib.util.spec_from_file_location("backup_to_gdrive", ROOT / "deploy" / "backup_to_gdrive.py")
            bkp = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(bkp)

            enc_arc = tmp_p / "personal.tar.gz.enc"
            bkp.snapshot(data_dir, enc_arc, mode="personal", encrypt_key="backup-secret-key-xyz")
            raw_enc = enc_arc.read_bytes()
            assert raw_enc.startswith(b"STBK1") and b"backup@example.com" not in raw_enc

            # Wrong key fails decryption
            try:
                bkp.decrypt_file(enc_arc, tmp_p / "wrong.tar.gz", "wrong-key")
                raise AssertionError("wrong backup key decrypted archive")
            except Exception:
                pass

            # Right key decrypts cleanly and contains user DB without sessions/oauth_states
            dec_arc = bkp.decrypt_file(enc_arc, tmp_p / "restored.tar.gz", "backup-secret-key-xyz")
            with tarfile.open(dec_arc, "r:gz") as tf:
                names = set(tf.getnames())
                assert {"personal.db", "users.db", f"users/{u2['id']}/personal.db",
                        f"users/{u2['id']}/settings.json", f"users/{u2['id']}/trading212.enc.json"} <= names, names
                tf.extract("users.db", tmp_p / "check_u", filter="data")
            chk = sqlite3.connect(tmp_p / "check_u" / "users.db")
            try:
                assert chk.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1
                assert chk.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
                assert chk.execute("SELECT COUNT(*) FROM oauth_states").fetchone()[0] == 0
            finally:
                chk.close()

        # 6. Single-flight quote coalescing & 60s cloud TTL
        assert quote._ttl() == quote.CLOUD_TTL == 60
        quote._cache.clear()
        quote._health.update(ok=time.time(), fail=0.0)
        fetch_calls = {"n": 0}
        fetch_lock = threading.Lock()

        def _fake_fetch_ex(syms, overnight, chunk=100):
            with fetch_lock:
                fetch_calls["n"] += 1
            time.sleep(0.08)
            return ({s: {"symbol": s, "marketState": "REGULAR", "regularMarketPrice": 123.45,
                         "regularMarketChange": 1.0, "regularMarketChangePercent": 0.8,
                         "regularMarketTime": int(time.time())} for s in syms}, True)

        results_q = []
        with patch.object(quote, "_fetch_many_ex", side_effect=_fake_fetch_ex):
            threads = [threading.Thread(target=lambda: results_q.append(quote.get_quote("COAL"))) for _ in range(5)]
            for th in threads:
                th.start()
            for th in threads:
                th.join(timeout=5)
        assert fetch_calls["n"] == 1, f"expected 1 coalesced Yahoo call, got {fetch_calls['n']}"
        assert len(results_q) == 5 and all(r and r["regular"]["price"] == 123.45 for r in results_q)
    finally:
        quote._cache.clear()
        quote._cache.update(old_quote_cache)
        quote._health.clear()
        quote._health.update(old_health)
        srv._RATE_HITS.clear()
        srv._RATE_HITS.update(old_rate_hits)
        auth.USERS_DB_PATH = old_users_db
        auth.USERS_DIR = old_users_dir
        if old_mode is None:
            os.environ.pop("STOCKTERMINAL_MODE", None)
        else:
            os.environ["STOCKTERMINAL_MODE"] = old_mode

    return "ntfy SSRF lock, Cache-Control/Vary, /api/health, trusted proxy rate limits, encrypted user backups & quote coalescing ok"


def cloud_phase4_web_polish():
    """Phase 4 offline checks: clean SPA path routes, server-rendered OpenGraph metadata + HTML escaping,
    unknown /api/* still returning 404, robots.txt invite-only toggle, and cloud Cache-Control on SPA routes."""
    import asyncio
    import sqlite3
    import tempfile
    from stockterminal import db
    from stockterminal.app import server as srv

    old_mode = os.environ.get("STOCKTERMINAL_MODE")
    old_invite = os.environ.get("STOCKTERMINAL_INVITE_ONLY")
    old_req_login = os.environ.get("STOCKTERMINAL_REQUIRE_LOGIN")
    old_origin = os.environ.get("STOCKTERMINAL_PUBLIC_ORIGIN")
    old_hosts = os.environ.get("STOCKTERMINAL_ALLOWED_HOSTS")
    old_db_path = srv.DB_PATH
    from stockterminal import auth
    old_users_db, old_users_dir = auth.USERS_DB_PATH, auth.USERS_DIR

    def _get(path, host="127.0.0.1", query="", cookie=None):
        sent = {}
        body_parts = []
        hdrs = [(b"host", host.encode())]
        if cookie:
            hdrs.append((b"cookie", f"{auth.SESSION_COOKIE}={cookie}".encode()))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(),
            "query_string": query.encode(), "headers": hdrs,
            "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8765),
        }

        async def _recv():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def _send(msg):
            if msg["type"] == "http.response.start":
                sent["status"] = msg["status"]
                sent["headers"] = {k.decode().lower(): v.decode() for k, v in msg.get("headers", [])}
            elif msg["type"] == "http.response.body":
                body_parts.append(msg.get("body", b""))

        asyncio.run(srv.app(scope, _recv, _send))
        return sent.get("status", 0), sent.get("headers", {}), b"".join(body_parts).decode("utf-8", errors="replace")

    try:
        os.environ["STOCKTERMINAL_MODE"] = "cloud"
        os.environ["STOCKTERMINAL_PUBLIC_ORIGIN"] = "https://terminal.example.com"
        os.environ["STOCKTERMINAL_ALLOWED_HOSTS"] = "terminal.example.com,www.terminal.example.com"
        os.environ["STOCKTERMINAL_REQUIRE_LOGIN"] = "0"
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            tmp_p = Path(tmp)
            tdb_path = tmp_p / "terminal.db"
            conn = sqlite3.connect(tdb_path)
            conn.executescript(db.SERVING_SCHEMA)
            db._migrate(conn)
            conn.execute("INSERT INTO companies (cik, ticker, name, sector) VALUES (99, 'ACME', 'Acme <Corp> & \"Co\"', 'Technology')")
            conn.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap) VALUES ('ACME', '2026-12-09', 125.5, 2400000000000)")
            conn.execute("INSERT INTO etfs (ticker, name, category, expense_ratio) VALUES ('VOO', 'Vanguard S&P 500 ETF', 'Large Blend', 0.0003)")
            conn.commit()
            conn.close()

            srv.DB_PATH = tdb_path
            auth.USERS_DB_PATH = tmp_p / "users.db"
            auth.USERS_DIR = tmp_p / "users"
            db.close_read_conns()
            try:
                # 1. Clean stock URL with dynamic OpenGraph + HTML escaping + cloud privacy headers
                code, hdrs, html = _get("/stock/ACME")
                assert code == 200, f"/stock/ACME returned {code}"
                assert 'property="og:title"' in html and "ACME" in html
                assert "$125.50" in html and "$2.40T market cap" in html
                assert "&lt;Corp&gt;" in html and "<Corp>" not in html
                assert 'property="og:url" content="https://terminal.example.com/stock/ACME"' in html
                assert hdrs.get("cache-control") == "private, no-store"
                assert "cookie" in hdrs.get("vary", "").lower()

                # 2. Sub-tab title & ETF metadata
                code_f, _, html_f = _get("/stock/ACME/financials")
                assert code_f == 200 and "Financials" in html_f
                code_e, _, html_e = _get("/etf/VOO")
                assert code_e == 200 and "Vanguard S&amp;P 500 ETF" in html_e and "0.03% expense ratio" in html_e

                # 3. Screener SPA route works, unknown /api/* stays 404 (not HTML)
                code_s, _, html_s = _get("/screener")
                assert code_s == 200 and "Stock Screener" in html_s
                code_404, hdrs_404, _ = _get("/api/nonexistent-phase4-route")
                assert code_404 == 404 and "json" in hdrs_404.get("content-type", "")

                # 4. robots.txt respects invite-only toggle + favicon redirect
                os.environ["STOCKTERMINAL_INVITE_ONLY"] = "1"
                code_r1, hdrs_r1, txt_r1 = _get("/robots.txt")
                assert code_r1 == 200 and "Disallow: /" in txt_r1 and "public" in hdrs_r1.get("cache-control", "")
                os.environ["STOCKTERMINAL_INVITE_ONLY"] = "0"
                code_r2, _, txt_r2 = _get("/robots.txt")
                assert code_r2 == 200 and "Allow: /" in txt_r2

                code_fav, hdrs_fav, _ = _get("/favicon.ico")
                assert code_fav in (302, 307) and hdrs_fav.get("location") == "/static/logo.svg"

                # 5. Canonical www -> apex 301 redirect (preserving path + query)
                code_www, hdrs_www, _ = _get("/stock/ACME", host="www.terminal.example.com", query="tab=1")
                assert code_www == 301 and hdrs_www.get("location") == "https://terminal.example.com/stock/ACME?tab=1", (code_www, hdrs_www)

                # 6. Private preview gate (STOCKTERMINAL_REQUIRE_LOGIN=1)
                os.environ["STOCKTERMINAL_REQUIRE_LOGIN"] = "1"
                code_co, _, _ = _get("/api/companies")
                assert code_co == 401, f"expected 401 when require_login=1, got {code_co}"
                code_h, _, _ = _get("/api/health")
                assert code_h == 200
                code_me, _, body_me = _get("/api/auth/me")
                assert code_me == 200 and '"require_login":true' in body_me.replace(" ", "")
                code_priv, _, html_priv = _get("/stock/ACME")
                assert code_priv == 200 and "Private Preview" in html_priv and "$125.50" not in html_priv
                code_r3, _, txt_r3 = _get("/robots.txt")
                assert code_r3 == 200 and "Disallow: /" in txt_r3
                u = auth.ensure_user("priv@example.com", name="Priv")
                tok = auth.create_session(u["id"])
                code_ok, _, _ = _get("/api/companies", cookie=tok)
                assert code_ok == 200, f"expected 200 for signed-in user, got {code_ok}"
            finally:
                db.close_read_conns()
    finally:
        srv.DB_PATH = old_db_path
        auth.USERS_DB_PATH, auth.USERS_DIR = old_users_db, old_users_dir
        db.close_read_conns()
        for k, v in (("STOCKTERMINAL_MODE", old_mode), ("STOCKTERMINAL_INVITE_ONLY", old_invite),
                     ("STOCKTERMINAL_REQUIRE_LOGIN", old_req_login),
                     ("STOCKTERMINAL_PUBLIC_ORIGIN", old_origin), ("STOCKTERMINAL_ALLOWED_HOSTS", old_hosts)):
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    return "clean SPA routes, OpenGraph meta + escaping, 404 API guard, www redirect & private gate ok"


def pocf_ratio():
    """Offline check for P/OCF (pocf_ttm): migration, high-capex and negative-FCF calculation, negative OCF and
    bank/insurer exclusion, live repricing, Screener, Sectors, and AI context."""
    import sqlite3
    from stockterminal import ai_context, db, metrics, screener, sectors
    from stockterminal.app import server as srv

    # 1. Migration adds pocf_ttm to an older valuation_daily table
    leg = sqlite3.connect(":memory:")
    leg.executescript(db.SERVING_SCHEMA)
    leg.execute("DROP TABLE valuation_daily")
    leg.execute("CREATE TABLE valuation_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL, "
                "market_cap REAL, pfcf_ttm REAL, PRIMARY KEY (ticker, date))")
    db._migrate(leg)
    cols = {r[1] for r in leg.execute("PRAGMA table_info(valuation_daily)")}
    assert "pocf_ttm" in cols, "migration did not add pocf_ttm"
    leg.close()

    # 2. Compute valuation for high-capex, negative-FCF, negative-OCF, bank and insurer companies
    conn = sqlite3.connect(":memory:")
    conn.executescript(db.SERVING_SCHEMA)
    db._migrate(conn)
    cos = [
        (1001, "CAPX", "Capex Giant", "Technology", "Internet"),
        (1002, "NEGF", "Heavy Builder", "Technology", "Internet"),
        (1003, "BURN", "Cash Burner", "Technology", "Internet"),
        (1004, "BNKX", "Sample Bank", "Financial Services", "Banks"),
        (1005, "INSX", "Sample Insurer", "Financial Services", "Insurance"),
    ]
    conn.executemany("INSERT INTO companies (cik, ticker, name, sector, industry) VALUES (?,?,?,?,?)", cos)
    for _, t, _, _, _ in cos:
        conn.execute("INSERT INTO prices (ticker, date, close) VALUES (?, '2026-12-01', 100.0)", (t,))

    def add_fin(cik, item, val, ptype="TTM"):
        conn.execute(
            "INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value, unit, filed, original_filed) "
            "VALUES (?,?,?,2026,'2026-09-30',?,'USD','2026-10-30','2026-10-30')",
            (cik, item, ptype, val),
        )

    for cik in (1001, 1002, 1003, 1004, 1005):
        add_fin(cik, "shares_outstanding", 2e9, "Q")
        add_fin(cik, "revenue", 50e9)
    # CAPX: market cap 200B, OCF 20B -> P/OCF 10x; FCF 1B -> P/FCF 200x
    add_fin(1001, "operating_cf", 20e9)
    add_fin(1001, "fcf", 1e9)
    # NEGF: market cap 200B, OCF 10B -> P/OCF 20x; FCF -5B -> P/FCF None
    add_fin(1002, "operating_cf", 10e9)
    add_fin(1002, "fcf", -5e9)
    # BURN: OCF -4B -> P/OCF None
    add_fin(1003, "operating_cf", -4e9)
    add_fin(1003, "fcf", -6e9)
    # BNKX (bank) & INSX (insurer): cash flow multiples must stay blank
    add_fin(1004, "deposits", 500e9, "Q")
    add_fin(1004, "operating_cf", 20e9)
    add_fin(1005, "premiums_earned", 40e9)
    add_fin(1005, "operating_cf", 15e9)
    conn.commit()

    for cik, t, _, _, _ in cos:
        metrics.compute_valuation(conn, cik, t)

    got = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT ticker, pfcf_ttm, pocf_ttm FROM valuation_daily")}
    assert abs(got["CAPX"][0] - 200.0) < 1e-6 and abs(got["CAPX"][1] - 10.0) < 1e-6, got["CAPX"]
    assert got["NEGF"][0] is None and abs(got["NEGF"][1] - 20.0) < 1e-6, got["NEGF"]
    assert got["BURN"] == (None, None), got["BURN"]
    assert got["BNKX"] == (None, None), got["BNKX"]
    assert got["INSX"] == (None, None), got["INSX"]

    # 3. Live repricing scales pocf_ttm / pocf linearly with price
    lv = srv.live_valuation({"close": 100.0, "market_cap": 200e9, "pfcf_ttm": 200.0, "pocf_ttm": 10.0}, 120.0)
    assert abs(lv["pocf_ttm"] - 12.0) < 1e-6 and abs(lv["pfcf_ttm"] - 240.0) < 1e-6

    # 4. Screener, Sectors, and AI context expose P/OCF
    srows = screener.build(conn)
    by_t = {r["ticker"]: r for r in srows}
    assert abs(by_t["CAPX"]["pocf"] - 10.0) < 1e-6
    assert abs(by_t["NEGF"]["pocf"] - 20.0) < 1e-6 and by_t["NEGF"]["pfcf"] is None
    assert by_t["BNKX"]["pocf"] is None and by_t["INSX"]["pocf"] is None
    rp = screener.reprice(by_t["CAPX"], 120.0)
    assert abs(rp["pocf"] - 12.0) < 1e-6
    med = sectors.medians(srows)
    assert abs(med["pocf"] - 15.0) < 1e-6, med

    ctx = ai_context.build(conn, "CAPX")
    assert ctx["packet"]["valuation"]["pocf_ttm"] == "10.0x", ctx["packet"]["valuation"]
    assert ctx["packet"]["ttm"]["operating_cf"] == "$20.00B", ctx["packet"]["ttm"]
    conn.close()
    return "migration, high-capex/negative-FCF, bank/insurer exclusion, live scaling, Screener, Sectors & AI ok"


def wave1_api_fixes():
    """Offline regression checks for dotted NYSE ticker aliases (BRK.B -> BRK-B), negative Forward P/E exclusion
    in Screener/estimates, and AI enabled / quota reporting on /api/auth/me and /api/ai/status."""
    import asyncio
    import sqlite3
    import tempfile
    from stockterminal import ai, auth, db, screener
    from stockterminal.app import estimates, server as srv

    old_db_path = srv.DB_PATH
    old_db_mod = db.DB_PATH
    old_est_db = estimates.DB_PATH
    old_ai_path = ai.PATH
    old_env = {k: os.environ.get(k) for k in (
        "STOCKTERMINAL_MODE", "STOCKTERMINAL_PUBLIC_ORIGIN", "STOCKTERMINAL_AI_KEY",
        "STOCKTERMINAL_AI_DAILY_LIMIT",
    )}
    old_users_db = auth.USERS_DB_PATH
    old_users_dir = auth.USERS_DIR

    def _asgi(path, cookie=None):
        sent = {}
        body_parts = []
        headers = [(b"host", b"127.0.0.1")]
        if cookie:
            headers.append((b"cookie", f"{auth.SESSION_COOKIE}={cookie}".encode()))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(),
            "query_string": b"", "headers": headers,
            "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8765),
        }

        async def _recv():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def _send(msg):
            if msg["type"] == "http.response.start":
                sent["status"] = msg["status"]
            elif msg["type"] == "http.response.body":
                body_parts.append(msg.get("body", b""))

        asyncio.run(srv.app(scope, _recv, _send))
        return sent.get("status", 0), b"".join(body_parts).decode("utf-8", errors="replace")

    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            tmp_p = Path(tmp)
            tdb = tmp_p / "terminal.db"
            conn = sqlite3.connect(tdb)
            conn.executescript(db.SERVING_SCHEMA)
            db._migrate(conn)

            # 1. Seed BRK-B, BF-B, and a loss-making company LOSS + profitable PROF for Screener fwd_pe test
            conn.executemany(
                "INSERT INTO companies (cik, ticker, name, sector, industry) VALUES (?,?,?,?,?)",
                [
                    (1067983, "BRK-B", "Berkshire Hathaway Inc.", "Financial Services", "Insurance—Diversified"),
                    (14693, "BF-B", "Brown-Forman Corporation", "Consumer Defensive", "Beverages—Wineries & Distilleries"),
                    (9001, "LOSS", "Loss Maker Corp", "Technology", "Software"),
                    (9002, "PROF", "Profitable Co", "Technology", "Software"),
                ],
            )
            for t, px, mc in (("BRK-B", 450.0, 980e9), ("BF-B", 42.0, 20e9), ("LOSS", 50.0, 10e9), ("PROF", 100.0, 25e9)):
                conn.execute("INSERT INTO prices (ticker, date, close) VALUES (?, '2026-12-09', ?)", (t, px))
                conn.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap, pe_ttm) VALUES (?, '2026-12-09', ?, ?, ?)",
                             (t, px, mc, 20.0 if t != "LOSS" else None))
            for cik, rev in ((1067983, 360e9), (14693, 4.2e9), (9001, 2e9), (9002, 5e9)):
                conn.execute(
                    "INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value, unit, filed, original_filed) "
                    "VALUES (?, 'revenue', 'FY', 2025, '2025-12-31', ?, 'USD', '2026-02-20', '2026-02-20')",
                    (cik, rev),
                )
                conn.execute(
                    "INSERT INTO financials (cik, item, period_type, fiscal_year, end_date, value, unit, filed, original_filed) "
                    "VALUES (?, 'revenue', 'TTM', 2026, '2026-09-30', ?, 'USD', '2026-10-30', '2026-10-30')",
                    (cik, rev),
                )
            conn.execute("INSERT INTO dividends (ticker, date, amount) VALUES ('BF-B', '2026-10-01', 0.22)")
            conn.execute(
                "INSERT INTO ai_cache (ticker, kind, model, data_hash, content, created_at) "
                "VALUES ('BRK-B', 'overview', 'gemini-3.5-flash-lite', 'h1', ?, ?)",
                (json.dumps({"headline": "Berkshire summary.", "snapshot": "S", "valuation": "V",
                             "strengths": [], "risks": [], "catalysts": []}), time.time()),
            )
            # Analyst snapshots: LOSS has negative forwardPE (-61.8), PROF has positive forwardPE (18.5), BRK-B has 0.0
            conn.executemany(
                "INSERT INTO analyst_estimates (ticker, snapshot_date, section, period, field, value, text) VALUES (?,?,?,?,?,?,?)",
                [
                    ("LOSS", "2026-12-09", "summary", "", "forwardPE", -61.8, None),
                    ("LOSS", "2026-12-09", "summary", "", "forwardEps", -0.81, None),
                    ("PROF", "2026-12-09", "summary", "", "forwardPE", 18.5, None),
                    ("PROF", "2026-12-09", "summary", "", "forwardEps", 5.4, None),
                    ("BRK-B", "2026-12-09", "summary", "", "forwardPE", 0.0, None),
                ],
            )
            conn.commit()

            # Check Screener & estimates negative Forward P/E exclusion
            srows = screener.build(conn)
            by_t = {r["ticker"]: r for r in srows}
            assert by_t["LOSS"]["fwd_pe"] is None, f"expected None for negative fwd_pe, got {by_t['LOSS']['fwd_pe']}"
            assert by_t["BRK-B"]["fwd_pe"] is None, f"expected None for zero fwd_pe, got {by_t['BRK-B']['fwd_pe']}"
            assert abs(by_t["PROF"]["fwd_pe"] - 18.5) < 1e-6, by_t["PROF"]["fwd_pe"]
            b_neg = estimates.brief_from({"summary": {"forwardPE": -35.0}}, {"rows": {"year": {"eps": {}, "revenue": {}}}}, {})
            assert b_neg["forward_pe"] is None, b_neg
            conn.close()

            # Point server & helpers to temp DB
            srv.DB_PATH = tdb
            db.DB_PATH = tdb
            estimates.DB_PATH = tdb
            ai.PATH = tmp_p / "ai.json"
            auth.USERS_DB_PATH = tmp_p / "users.db"
            auth.USERS_DIR = tmp_p / "users"
            db.close_read_conns()
            with srv._snap_lock:
                srv._snap_mem.clear()

            # 2. Dotted ticker alias resolution across API + SSR routes
            assert srv._resolve_ticker("BRK.B") == "BRK-B"
            assert srv._resolve_ticker("brk.b") == "BRK-B"
            assert srv._resolve_ticker("BF.B") == "BF-B"
            assert srv._resolve_ticker("FOO.BAR") == "FOO.BAR"

            code, raw = _asgi("/api/company/BRK.B")
            assert code == 200 and json.loads(raw)["company"]["ticker"] == "BRK-B" and json.loads(raw)["has_financials"]
            code, raw = _asgi("/api/prices/BRK.B")
            assert code == 200 and json.loads(raw)["close"] == [450.0]
            code, raw = _asgi("/api/statements/BRK.B")
            assert code == 200 and len(json.loads(raw)["rows"]) >= 1
            code, raw = _asgi("/api/valuation/BRK.B")
            assert code == 200 and json.loads(raw)["dates"] == ["2026-12-09"]
            code, raw = _asgi("/api/dividends/BF.B")
            assert code == 200 and json.loads(raw)["has_dividends"]
            code, raw = _asgi("/api/ai/overview/BRK.B")
            assert code == 200 and json.loads(raw)["overview"]["headline"] == "Berkshire summary."

            os.environ["STOCKTERMINAL_MODE"] = "cloud"
            os.environ["STOCKTERMINAL_PUBLIC_ORIGIN"] = "https://terminal.example.com"
            code, html = _asgi("/stock/BRK.B")
            assert code == 200 and "Berkshire Hathaway" in html and "BRK-B" in html
            assert 'property="og:url" content="https://terminal.example.com/stock/BRK-B"' in html

            # 3. AI enabled state & quota gating on /api/auth/me and /api/ai/status
            os.environ.pop("STOCKTERMINAL_AI_KEY", None)
            os.environ["STOCKTERMINAL_AI_DAILY_LIMIT"] = "5"
            import uuid
            uid = uuid.uuid4().hex
            uconn = auth.connect()
            try:
                now = db.now_iso()
                uconn.execute(
                    "INSERT INTO users (id, google_sub, email, name, role, created_at, last_login) "
                    "VALUES (?, 'sub1', 'u1@example.com', 'User One', 'user', ?, ?)",
                    (uid, now, now),
                )
                uconn.commit()
            finally:
                uconn.close()
            tok = auth.create_session(uid, "selftest")

            code, raw = _asgi("/api/auth/me", cookie=tok)
            me_off = json.loads(raw)
            assert code == 200 and me_off["ai_enabled"] is False and me_off["ai_quota"] is None, me_off
            code, raw = _asgi("/api/ai/status", cookie=tok)
            st_off = json.loads(raw)
            assert code == 200 and st_off["connected"] is False and st_off["quota"] is None, st_off

            os.environ["STOCKTERMINAL_AI_KEY"] = "AIzaSyTestKey1234"
            code, raw = _asgi("/api/auth/me", cookie=tok)
            me_on = json.loads(raw)
            assert code == 200 and me_on["ai_enabled"] is True and me_on["ai_quota"]["limit"] == 5, me_on
            code, raw = _asgi("/api/ai/status", cookie=tok)
            st_on = json.loads(raw)
            assert code == 200 and st_on["connected"] is True and st_on["quota"]["limit"] == 5, st_on
            db.close_read_conns()
    finally:
        srv.DB_PATH = old_db_path
        db.DB_PATH = old_db_mod
        estimates.DB_PATH = old_est_db
        ai.PATH = old_ai_path
        auth.USERS_DB_PATH = old_users_db
        auth.USERS_DIR = old_users_dir
        db.close_read_conns()
        with srv._snap_lock:
            srv._snap_mem.clear()
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    return "dotted aliases (BRK.B/BF.B + SSR), negative fwd_pe exclusion, and AI enabled/quota gating ok"


def wave3_data_and_perf():
    """Offline checks for Wave 3: bank loans_gross >= loans, REIT net_debt_ebitda + P/FFO,
    broker-dealer FCF suppression, and /api/prices + /api/etfs caching/invalidation."""
    import asyncio
    import json
    import sqlite3
    import tempfile
    from . import db, health, metrics, screener, standardize
    from .app import estimates, server as srv

    # 1. Bank Loans (net) <= Loans (gross) rule (standardize_company on in-memory DB)
    conn = sqlite3.connect(":memory:")
    conn.executescript(db.SCHEMA)
    conn.execute("INSERT INTO companies (cik, ticker, name, sic) VALUES (19617, 'BANK1', 'Test Bank', '6021')")
    # FY2024: only HFI-only gross tag (1280B < 1320B net) + balance-sheet net (1320B) + allowance (24B) -> derive 1344B
    # FY2025: both GrossCarryingAmount (1350B) and HFI-only (1290B) + net (1326B) + allowance (24B) -> pick 1350B
    facts = [
        (19617, "us-gaap", "Revenues", "USD", "2024-01-01", "2024-12-31", 170e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "NetIncomeLoss", "USD", "2024-01-01", "2024-12-31", 50e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "InterestIncomeExpenseNet", "USD", "2024-01-01", "2024-12-31", 90e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "NoninterestIncome", "USD", "2024-01-01", "2024-12-31", 80e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "NoninterestExpense", "USD", "2024-01-01", "2024-12-31", 90e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "Deposits", "USD", "", "2024-12-31", 2400e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "LoansAndLeasesReceivableNetReportedAmount", "USD", "", "2024-12-31", 1320e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "FinancingReceivableAllowanceForCreditLossExcludingAccruedInterest", "USD", "", "2024-12-31", 24e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "FinancingReceivableExcludingAccruedInterestBeforeAllowanceForCreditLoss", "USD", "", "2024-12-31", 1280e9, "10-K", 2024, "FY", "2025-02-15", "a1", None),
        (19617, "us-gaap", "Revenues", "USD", "2025-01-01", "2025-12-31", 180e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "NetIncomeLoss", "USD", "2025-01-01", "2025-12-31", 55e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "InterestIncomeExpenseNet", "USD", "2025-01-01", "2025-12-31", 95e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "NoninterestIncome", "USD", "2025-01-01", "2025-12-31", 85e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "NoninterestExpense", "USD", "2025-01-01", "2025-12-31", 95e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "Deposits", "USD", "", "2025-12-31", 2500e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "LoansAndLeasesReceivableNetReportedAmount", "USD", "", "2025-12-31", 1326e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "FinancingReceivableAllowanceForCreditLossExcludingAccruedInterest", "USD", "", "2025-12-31", 24e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "FinancingReceivableExcludingAccruedInterestBeforeAllowanceForCreditLoss", "USD", "", "2025-12-31", 1290e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
        (19617, "us-gaap", "LoansAndLeasesReceivableGrossCarryingAmount", "USD", "", "2025-12-31", 1350e9, "10-K", 2025, "FY", "2026-02-15", "a2", None),
    ]
    conn.executemany(
        "INSERT INTO xbrl_facts (cik, taxonomy, tag, unit, start_date, end_date, value, form, fy, fp, filed, accn, frame) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        facts,
    )
    conn.commit()
    standardize.standardize_company(conn, 19617, "BANK1")
    by_fy = {}
    for fy, item, val in conn.execute(
        "SELECT fiscal_year, item, value FROM financials WHERE cik=19617 AND period_type='FY' "
        "AND item IN ('loans_gross','loan_loss_allowance','loans')"
    ):
        by_fy.setdefault(fy, {})[item] = val
    assert by_fy[2024]["loans"] == 1320e9 and by_fy[2024]["loans_gross"] == 1344e9, by_fy[2024]
    assert by_fy[2025]["loans"] == 1326e9 and by_fy[2025]["loans_gross"] == 1350e9, by_fy[2025]
    for fy, d in by_fy.items():
        assert d["loans"] <= d["loans_gross"], f"FY{fy}: loans > loans_gross ({d})"
    conn.close()

    # 2, 3, 4. REIT net_debt_ebitda + P/FFO, broker-dealer FCF suppression, and /api/prices + /api/etfs caching
    old_db_path, old_db_mod, old_est_db = srv.DB_PATH, db.DB_PATH, estimates.DB_PATH

    def _asgi(path: str):
        async def _run():
            status, body = [0], []
            qs = b""
            p = path
            if "?" in path:
                p, q_str = path.split("?", 1)
                qs = q_str.encode()
            scope = {
                "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                "method": "GET", "scheme": "http", "path": p, "raw_path": p.encode(),
                "query_string": qs, "headers": [(b"host", b"127.0.0.1")],
                "client": ("127.0.0.1", 12345), "server": ("127.0.0.1", 8765),
            }
            async def recv():
                return {"type": "http.request", "body": b"", "more_body": False}
            async def send(msg):
                if msg["type"] == "http.response.start":
                    status[0] = msg["status"]
                elif msg["type"] == "http.response.body":
                    body.append(msg.get("body", b""))
            await srv.app(scope, recv, send)
            return status[0], b"".join(body).decode("utf-8", "replace")
        return asyncio.run(_run())

    try:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            tdb = Path(tmp) / "terminal.db"
            srv.DB_PATH = db.DB_PATH = estimates.DB_PATH = tdb
            c = db.connect(with_raw=False)
            # Companies: REIT (O-like), Broker-dealer (IBKR-like, SIC 6211), Asset Manager (BLK-like, SIC 6282)
            c.executemany(
                "INSERT INTO companies (cik, ticker, name, sic, sector, industry) VALUES (?,?,?,?,?,?)",
                [
                    (726728, "REIT1", "Test Realty Corp", "6798", "Real Estate", "REIT - Retail"),
                    (1381197, "BRKR1", "Test Brokers Inc", "6211", "Financial Services", "Capital Markets"),
                    (1364742, "ASMG1", "Test Asset Mgmt", "6282", "Financial Services", "Asset Management"),
                ],
            )
            fin_rows = [
                # REIT1 TTM + Q
                (726728, "revenue", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 5e9, 5e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "ebitda", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 4e9, 4e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "net_income", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 1e9, 1e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "ffo", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 3.6e9, 3.6e9, "USD", "t", "ttm", 1, "2026-02-20", "2026-02-20", "a"),
                (726728, "ffo_per_share", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 4.0, 4.0, "USD/shares", "t", "ttm", 1, "2026-02-20", "2026-02-20", "a"),
                (726728, "shares_diluted", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 900e6, 900e6, "shares", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "total_debt", "TTM", 2025, None, None, None, "2025-12-31", 25e9, 25e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "cash_and_sti", "TTM", 2025, None, None, None, "2025-12-31", 1e9, 1e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "total_debt", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 25e9, 25e9, "USD", "t", "reported", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "cash_and_sti", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 1e9, 1e9, "USD", "t", "reported", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "total_equity", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 35e9, 35e9, "USD", "t", "reported", 0, "2026-02-20", "2026-02-20", "a"),
                (726728, "shares_outstanding", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 900e6, 900e6, "shares", "t", "reported", 0, "2026-02-20", "2026-02-20", "a"),
                # BRKR1 (SIC 6211): extreme customer-cash-flow FCF (300% of revenue)
                (1381197, "revenue", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 5e9, 5e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "net_income", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 2e9, 2e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "operating_cf", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 15e9, 15e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "fcf", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 15e9, 15e9, "USD", "t", "ttm", 1, "2026-02-20", "2026-02-20", "b"),
                (1381197, "shares_diluted", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 100e6, 100e6, "shares", "t", "ttm", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "eps_diluted", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 20.0, 20.0, "USD/shares", "t", "ttm", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "total_equity", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 15e9, 15e9, "USD", "t", "reported", 0, "2026-02-20", "2026-02-20", "b"),
                (1381197, "shares_outstanding", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 100e6, 100e6, "shares", "t", "reported", 0, "2026-02-20", "2026-02-20", "b"),
                # ASMG1 (SIC 6282): normal asset manager keeps FCF
                (1364742, "revenue", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 20e9, 20e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "net_income", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 6e9, 6e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "operating_cf", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 6e9, 6e9, "USD", "t", "ttm", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "fcf", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 5e9, 5e9, "USD", "t", "ttm", 1, "2026-02-20", "2026-02-20", "c"),
                (1364742, "shares_diluted", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 150e6, 150e6, "shares", "t", "ttm", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "eps_diluted", "TTM", 2025, None, None, "2025-01-01", "2025-12-31", 40.0, 40.0, "USD/shares", "t", "ttm", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "total_equity", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 40e9, 40e9, "USD", "t", "reported", 0, "2026-02-20", "2026-02-20", "c"),
                (1364742, "shares_outstanding", "Q", 2025, 4, "2025Q4", None, "2025-12-31", 150e6, 150e6, "shares", "t", "reported", 0, "2026-02-20", "2026-02-20", "c"),
            ]
            c.executemany(
                "INSERT INTO financials (cik, item, period_type, fiscal_year, fiscal_quarter, calendar_quarter, "
                "start_date, end_date, value, original_value, unit, source, method, is_derived, filed, original_filed, accn) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                fin_rows,
            )
            c.executemany(
                "INSERT INTO prices (ticker, date, open, high, low, close, adj_close, volume) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("REIT1", "2026-03-01", 59.0, 61.0, 58.0, 60.0, 60.0, 1000000),
                    ("REIT1", "2026-03-02", 60.0, 62.0, 59.5, 60.0, 60.0, 1100000),
                    ("BRKR1", "2026-03-02", 198.0, 202.0, 197.0, 200.0, 200.0, 500000),
                    ("ASMG1", "2026-03-02", 790.0, 810.0, 785.0, 800.0, 800.0, 400000),
                    ("ETF1", "2026-03-01", 100.0, 101.0, 99.0, 100.0, 100.0, 2000000),
                    ("ETF1", "2026-03-02", 101.0, 103.0, 100.5, 102.0, 102.0, 2100000),
                ],
            )
            c.execute(
                "INSERT INTO etfs (ticker, name, family, category, expense_ratio, total_assets, yield_) "
                "VALUES ('ETF1', 'Test ETF', 'Test', 'Large Blend', 0.0003, 100e9, 0.015)"
            )
            c.commit()
            for cik, t in ((726728, "REIT1"), (1381197, "BRKR1"), (1364742, "ASMG1")):
                metrics.compute_metrics(c, cik)
                metrics.compute_valuation(c, cik, t)

            # Screener & Data Health assertions
            srows = {r["ticker"]: r for r in screener.build(c)}
            assert srows["REIT1"]["kind"] == "reit"
            assert abs(srows["REIT1"]["net_debt_ebitda"] - 6.0) < 1e-6, srows["REIT1"]
            assert abs(srows["REIT1"]["p_ffo"] - 15.0) < 1e-6, srows["REIT1"]

            assert srows["BRKR1"]["kind"] == "broker"
            for k in ("fcf", "fcf_margin", "pfcf", "pocf", "fcf_yield", "net_debt_ebitda"):
                assert srows["BRKR1"].get(k) is None, f"BRKR1 should suppress {k}: {srows['BRKR1'].get(k)}"
            assert srows["ASMG1"]["kind"] == "" and abs(srows["ASMG1"]["fcf_margin"] - 0.25) < 1e-6
            assert srows["ASMG1"]["pfcf"] is not None and srows["ASMG1"]["pocf"] is not None

            flagged = {item["ticker"]: item["problems"] for item in health.scan(list(srows.values()))}
            assert "BRKR1" not in flagged, f"Broker-dealer should not be flagged by Data Health: {flagged.get('BRKR1')}"

            c.close()

            # API assertions: /api/company/{reit|broker}, /api/prices cache + slice + invalidation, /api/etfs cache
            srv.DB_PATH = db.DB_PATH = estimates.DB_PATH = tdb
            db.close_read_conns()
            with srv._snap_lock:
                srv._snap_mem.clear()
            with srv._prices_lock:
                srv._prices_cache.clear()
            with srv._etf_lock:
                srv._etf_list_cache.clear()

            code, raw = _asgi("/api/company/REIT1")
            reit_info = json.loads(raw)
            assert code == 200 and reit_info["is_reit"] is True, reit_info
            assert abs(reit_info["ttm"]["ffo_per_share"] - 4.0) < 1e-6, reit_info["ttm"]
            assert abs(reit_info["valuation"]["p_ffo_ttm"] - 15.0) < 1e-6, reit_info["valuation"]
            assert abs(reit_info["valuation"]["p_ffo"] - 15.0) < 1e-6, reit_info["valuation"]
            assert abs(reit_info["metrics"]["net_debt_ebitda"] - 6.0) < 1e-6, reit_info["metrics"]
            lv = srv.live_valuation(reit_info["valuation"], 72.0)
            assert abs(lv["p_ffo"] - 18.0) < 1e-6 and abs(lv["p_ffo_ttm"] - 18.0) < 1e-6

            code, raw = _asgi("/api/company/BRKR1")
            brkr_info = json.loads(raw)
            assert code == 200 and brkr_info["is_broker"] is True, brkr_info
            assert "fcf_margin" not in brkr_info["metrics"]
            assert brkr_info["valuation"]["pfcf_ttm"] is None and brkr_info["valuation"]["pocf_ttm"] is None

            # /api/prices caching, since-slicing from warm full cache, and data_version invalidation
            code, raw = _asgi("/api/prices/REIT1")
            p1 = json.loads(raw)
            assert code == 200 and p1["dates"] == ["2026-03-01", "2026-03-02"]
            code, raw = _asgi("/api/prices/REIT1?since=2026-03-02")
            p_sub = json.loads(raw)
            assert code == 200 and p_sub["dates"] == ["2026-03-02"] and p_sub["close"] == [60.0]

            # /api/etfs caching and data_version invalidation
            code, raw = _asgi("/api/etfs")
            e1 = json.loads(raw)
            assert code == 200 and len(e1) == 1 and e1[0]["ticker"] == "ETF1" and abs(e1[0]["close"] - 102.0) < 1e-6

            # Update DB + bump data_version -> both /api/prices and /api/etfs must immediately reflect new price
            c2 = sqlite3.connect(tdb)
            c2.execute("INSERT INTO prices (ticker, date, open, high, low, close, adj_close, volume) "
                       "VALUES ('REIT1', '2026-03-03', 61.0, 63.0, 60.0, 62.5, 62.5, 1200000)")
            c2.execute("INSERT INTO prices (ticker, date, open, high, low, close, adj_close, volume) "
                       "VALUES ('ETF1', '2026-03-03', 102.0, 105.0, 101.5, 104.0, 104.0, 2200000)")
            db.bump_data_version(c2)
            c2.close()

            code, raw = _asgi("/api/prices/REIT1")
            p2 = json.loads(raw)
            assert code == 200 and p2["dates"][-1] == "2026-03-03" and p2["close"][-1] == 62.5
            code, raw = _asgi("/api/etfs")
            e2 = json.loads(raw)
            assert code == 200 and abs(e2[0]["close"] - 104.0) < 1e-6

            db.close_read_conns()
    finally:
        srv.DB_PATH = old_db_path
        db.DB_PATH = old_db_mod
        estimates.DB_PATH = old_est_db
        db.close_read_conns()
        with srv._snap_lock:
            srv._snap_mem.clear()
        with srv._prices_lock:
            srv._prices_cache.clear()
        with srv._etf_lock:
            srv._etf_list_cache.clear()

    return "bank loans_gross >= loans, REIT net_debt_ebitda + P/FFO, broker-dealer FCF suppression, and /api/prices + /api/etfs caching ok"


def cold_load_perf():
    """Offline checks for cold-load performance: regular_only quote skipping overnight pass, closed-market TTL,
    stored-first /api/market?live=0, /api/auth/me bundled settings (null for cloud guests), /api/data/status &
    /api/companies data_version caching."""
    import asyncio
    import json
    import sqlite3
    import tempfile
    import time
    from pathlib import Path
    from unittest.mock import patch
    from . import db, market, quote
    from .app import server as srv

    old_quote_cache = dict(quote._cache)
    old_health = dict(quote._health)
    old_mkt_cache = dict(market._cache)
    old_db_path = srv.DB_PATH
    old_db_mod = db.DB_PATH
    old_mode = os.environ.get("STOCKTERMINAL_MODE")

    def _asgi(path: str):
        async def _run():
            status = [500]
            body = bytearray()
            scope = {
                "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                "method": "GET", "scheme": "http", "path": path.split("?")[0],
                "query_string": (path.split("?", 1)[1] if "?" in path else "").encode("ascii"),
                "headers": [(b"host", b"127.0.0.1:8765")], "client": ("127.0.0.1", 12345),
                "server": ("127.0.0.1", 8765),
            }
            async def recv():
                return {"type": "http.request", "body": b"", "more_body": False}
            async def send(msg):
                if msg["type"] == "http.response.start":
                    status[0] = msg["status"]
                elif msg["type"] == "http.response.body":
                    body.extend(msg.get("body", b""))
            await srv.app(scope, recv, send)
            return status[0], bytes(body)
        return asyncio.run(_run())

    try:
        # 1. regular_only skips second overnight Yahoo pass, while regular_only=False still fetches it
        quote._cache.clear()
        quote._health.update(ok=time.time(), fail=0.0)
        calls = {"plain": 0, "night": 0}
        now_ts = int(time.time())

        def _fake_plain(syms, overnight, chunk=100):
            calls["plain"] += 1
            return ({s: {"symbol": s, "marketState": "CLOSED", "regularMarketPrice": 100.0,
                         "regularMarketChange": 1.0, "regularMarketChangePercent": 1.0,
                         "regularMarketTime": now_ts - 3600} for s in syms}, True)

        def _fake_night(syms, overnight, chunk=100):
            calls["night"] += 1
            return {s: {"symbol": s, "marketState": "OVERNIGHT", "regularMarketPrice": 100.0,
                        "regularMarketTime": now_ts - 3600, "overnightMarketPrice": 101.5,
                        "overnightMarketChange": 1.5, "overnightMarketChangePercent": 1.5,
                        "overnightMarketTime": now_ts} for s in syms}

        with patch.object(quote, "_fetch_many_ex", side_effect=_fake_plain), \
             patch.object(quote, "_fetch_many", side_effect=_fake_night), \
             patch.object(quote, "ny_session", return_value="overnight"):
            q1 = quote.get_quotes(["FAST"], regular_only=True)
            assert q1["FAST"]["regular"]["price"] == 100.0 and calls == {"plain": 1, "night": 0}, calls
            # Full quote request afterwards must upgrade with overnight price
            q2 = quote.get_quotes(["FAST"], regular_only=False)
            assert calls["night"] == 1 and q2["FAST"]["extended"]["price"] == 101.5, (calls, q2)
            # Subsequent regular_only hits the warm cache
            quote.get_quotes(["FAST"], regular_only=True)
            assert calls["plain"] == 2 and calls["night"] == 1, calls

        # 2. Closed-market TTL is extended to CLOSED_TTL
        with patch.object(quote, "ny_session", return_value="closed"):
            assert quote._effective_ttl() == quote.CLOSED_TTL == 900
        with patch.object(quote, "ny_session", return_value="regular"):
            assert quote._effective_ttl() == quote._ttl()

        # 3. Stored-first /api/market?live=0, /api/companies, /api/data/status & /api/auth/me settings
        with tempfile.TemporaryDirectory() as td:
            tdb = Path(td) / "terminal.db"
            c = sqlite3.connect(tdb)
            c.executescript(db.SCHEMA)
            db._migrate(c)
            c.execute("INSERT INTO companies (cik, ticker, name, sector) VALUES (1, 'TEST', 'Test Corp', 'Technology')")
            c.execute("INSERT INTO filings (cik, accn, form, filing_date) VALUES (1, '0001-26-000001', '10-K', '2026-02-20')")
            c.execute("INSERT INTO valuation_daily (ticker, date, close, market_cap) VALUES ('TEST', '2026-03-02', 55.0, 5e9)")
            c.executemany("INSERT INTO prices (ticker, date, close) VALUES (?,?,?)", [
                ("TEST", "2026-03-01", 50.0), ("TEST", "2026-03-02", 55.0),
                ("SPY", "2026-03-01", 500.0), ("SPY", "2026-03-02", 505.0),
            ])
            db.bump_data_version(c)
            c.close()

            srv.DB_PATH = tdb
            db.DB_PATH = tdb
            db.close_read_conns()
            market._cache.clear()
            quote._cache.clear()
            with srv._fresh_lock:
                srv._fresh.update(stamp=None, prices=None, filings=None)
            with srv._companies_lock:
                srv._companies_cache.update(stamp=None, rows=None)

            # /api/market?live=0 must never hit Yahoo and returns stored closes
            with patch.object(quote, "get_quotes", side_effect=AssertionError("live=0 must not call Yahoo")):
                code, raw = _asgi("/api/market?live=0")
                mkt = json.loads(raw)
                assert code == 200 and len(mkt["indexes"]) == 4
                spy = next(x for x in mkt["indexes"] if x["symbol"] == "SPY")
                assert spy["quote"]["stored"] is True and spy["quote"]["regular"]["price"] == 505.0

            # /api/companies returns stored change immediately and invalidates on data_version bump
            code, raw = _asgi("/api/companies")
            cos = json.loads(raw)
            assert code == 200 and len(cos) == 1 and abs(cos[0]["change"] - 0.1) < 1e-6, cos

            # /api/data/status reads filings.filing_date and caches per data_version
            code, raw = _asgi("/api/data/status")
            st = json.loads(raw)
            assert code == 200 and st["prices_date"] == "2026-03-02" and st["filings_date"] == "2026-02-20", st

            # /api/auth/me includes settings in local mode, omits for cloud guests
            os.environ["STOCKTERMINAL_MODE"] = "local"
            code, raw = _asgi("/api/auth/me")
            me_local = json.loads(raw)
            assert code == 200 and isinstance(me_local.get("settings"), dict) and "theme" in me_local["settings"]

            os.environ["STOCKTERMINAL_MODE"] = "cloud"
            code, raw = _asgi("/api/auth/me")
            me_guest = json.loads(raw)
            assert code == 200 and me_guest.get("user") is None and me_guest.get("settings") is None
            assert me_guest.get("etf_count") == 0, me_guest

            # 4. screener.rows() reloads a newer persisted snapshot without calling screener.build()
            from . import auth, earnings_cal, heatmap, screener, watchlist
            c = sqlite3.connect(tdb)
            c.executescript(db.SCHEMA)
            row_v1 = {"ticker": "TEST", "name": "Test Corp", "sector": "Technology", "price": 55.0,
                      "market_cap": 5e9, "pe": 20.0, "as_of": "2026-03-02", "change": 0.1, "r_1w": 0.02,
                      "_bases": {"hi": 60.0, "lo": 40.0}}
            row_v2 = dict(row_v1, price=60.0, market_cap=5.5e9)
            with screener._lock:
                screener._cache.update(rows=[row_v1], at=time.time(), stamp=1)
            screener.save_snapshot(c, [row_v2], version=2)
            c.execute("INSERT OR REPLACE INTO data_meta (key, value) VALUES ('screener_version', '2')")
            c.commit()
            c.close()
            with patch.object(screener, "build", side_effect=AssertionError("must reload snapshot, not rebuild")):
                got_rows = screener.rows(stamp=2)
                assert len(got_rows) == 1 and got_rows[0]["price"] == 60.0, got_rows

            # 5. Bulk bump_data_version keeps company_snapshot; targeted bump deletes only named ticker
            c = sqlite3.connect(tdb)
            c.executemany(
                "INSERT OR REPLACE INTO company_snapshot (ticker, built_at, data_version, payload) VALUES (?,?,?,?)",
                [("AAA", "2026-03-02T00:00:00Z", 1, "{}"), ("BBB", "2026-03-02T00:00:00Z", 1, "{}")],
            )
            c.commit()
            db.bump_data_version(c)
            kept = sorted(r[0] for r in c.execute("SELECT ticker FROM company_snapshot"))
            assert kept == ["AAA", "BBB"], kept
            db.bump_data_version(c, ["AAA"])
            kept2 = sorted(r[0] for r in c.execute("SELECT ticker FROM company_snapshot"))
            assert kept2 == ["BBB"], kept2
            # Keep screener_version aligned with row_v2 snapshot so subsequent checks don't spawn a bg rebuild on td
            c.execute("INSERT OR REPLACE INTO data_meta (key, value) VALUES ('screener_version', '2')")
            c.commit()
            c.close()

            # 6. /api/earnings-calendar?scope=all&lite=1 skips _batch_prices
            import datetime as dt
            os.environ["STOCKTERMINAL_MODE"] = "local"
            c = sqlite3.connect(tdb)
            future_d = (dt.date.today() + dt.timedelta(days=5)).isoformat()
            c.execute(
                "INSERT OR REPLACE INTO pf_events (symbol, data, fetched) VALUES (?,?,?)",
                ("TEST", json.dumps({"version": 3, "earnings": [future_d], "results": []}), time.time()),
            )
            c.commit()
            c.close()
            with srv._ecal_lock:
                srv._ecal_cache.clear()
            with patch.object(earnings_cal, "_batch_prices", side_effect=AssertionError("lite mode must skip _batch_prices")):
                code, raw = _asgi("/api/earnings-calendar?scope=all&lite=1")
                ec = json.loads(raw)
                assert code == 200 and len(ec["companies"]) == 1 and ec["companies"][0]["next"]["date"] == future_d, ec

            # 7. /api/watchlists/{id}/rows?live=0 serves screener rows without calling _build_company_snapshot
            c = db.connect(with_raw=False)
            lid = watchlist.create(c, "Test List")
            watchlist.add(c, lid, "TEST", 50.0)
            c.close()
            with patch.object(srv, "_build_company_snapshot", side_effect=AssertionError("must use screener rows")):
                code, raw = _asgi(f"/api/watchlists/{lid}/rows?live=0")
                wlr = json.loads(raw)
                assert code == 200 and len(wlr["rows"]) == 1 and wlr["rows"][0]["ticker"] == "TEST", wlr
                assert wlr["rows"][0]["low_52w"] == 40.0 and wlr["rows"][0]["high_52w"] == 60.0, wlr["rows"][0]

            # 8. heatmap.members() caches per data_version
            with heatmap._mem_lock:
                heatmap._mem_cache.update(stamp=None, data=None)
            m1 = heatmap.members()
            with patch.object(db, "read_conn", side_effect=AssertionError("heatmap.members must hit cache")):
                m2 = heatmap.members()
                assert m1 == m2

            # 9. auth session RAM cache serves repeats and invalidates on delete_session
            old_udb = auth.USERS_DB_PATH
            try:
                auth.USERS_DB_PATH = Path(td) / "users.db"
                auth.clear_session_cache()
                u = auth.ensure_user("cache@example.com", name="Cache User", path=auth.USERS_DB_PATH)
                raw_tok = auth.create_session(u["id"], "selftest", path=auth.USERS_DB_PATH)
                u1 = auth.get_session_user(raw_tok, path=auth.USERS_DB_PATH)
                assert u1 and u1["email"] == "cache@example.com"
                hit, u2 = auth.get_session_user_cached(raw_tok, path=auth.USERS_DB_PATH)
                assert hit and u2 and u2["id"] == u["id"]
                with patch.object(auth, "connect", side_effect=AssertionError("session lookup must hit RAM cache")):
                    assert auth.get_session_user(raw_tok, path=auth.USERS_DB_PATH)["id"] == u["id"]
                auth.delete_session(raw_tok, path=auth.USERS_DB_PATH)
                hit_after, u_after = auth.get_session_user_cached(raw_tok, path=auth.USERS_DB_PATH)
                assert not hit_after and u_after is None
                assert auth.get_session_user(raw_tok, path=auth.USERS_DB_PATH) is None
            finally:
                auth.clear_session_cache()
                auth.USERS_DB_PATH = old_udb

            # 10. quote.get_quotes() deduplicates wait_events under a single deadline
            quote._cache.clear()
            quote._inflight.clear()
            quote._health.update(ok=time.time(), fail=0.0)
            import threading

            class _CountingEv:
                def __init__(self):
                    self.waits = []
                    self._ev = threading.Event()
                    self._ev.set()

                def wait(self, timeout=None):
                    self.waits.append(timeout)
                    return self._ev.wait(timeout=timeout)

            cev = _CountingEv()
            quote._inflight[("AAA", True)] = cev
            quote._inflight[("BBB", True)] = cev
            try:
                quote.get_quotes(["AAA", "BBB"], regular_only=False)
                assert len(cev.waits) == 1 and cev.waits[0] <= 15.0, cev.waits
            finally:
                quote._inflight.clear()

            # 11. events.fetch short-circuits delisted symbols and negative-caches them for 7 days
            import yfinance as yf
            from . import events
            with patch.object(quote, "_fetch", return_value={"YNDX": {"symbol": "YNDX", "quoteType": "NONE", "tradeable": False}}), \
                 patch.object(yf, "Ticker", side_effect=AssertionError("must not call yfinance for delisted symbol")):
                dl = events.fetch("YNDX")
                assert dl["delisted"] is True and dl["version"] == events.VERSION, dl
            now_wall = time.time()
            assert events.is_fresh(dl, now_wall - 48 * 3600, now=now_wall) is True
            assert events.is_fresh(dl, now_wall - 8 * 24 * 3600, now=now_wall) is False
            normal_ev = {"version": events.VERSION, "earnings": [], "results": []}
            assert events.is_fresh(normal_ev, now_wall - 48 * 3600, now=now_wall) is False

            db.close_read_conns()
    finally:
        quote._cache.clear()
        quote._cache.update(old_quote_cache)
        quote._health.clear()
        quote._health.update(old_health)
        market._cache.clear()
        market._cache.update(old_mkt_cache)
        with market._stored_lock:
            market._stored_cache.update(stamp=None, data={})
        srv.DB_PATH = old_db_path
        db.DB_PATH = old_db_mod
        if old_mode is None:
            os.environ.pop("STOCKTERMINAL_MODE", None)
        else:
            os.environ["STOCKTERMINAL_MODE"] = old_mode
        db.close_read_conns()
        screener.invalidate()
        with srv._fresh_lock:
            srv._fresh.update(stamp=None, prices=None, filings=None)
        with srv._companies_lock:
            srv._companies_cache.update(stamp=None, rows=None)
        with srv._ecal_lock:
            srv._ecal_cache.clear()

    return "snapshot reload, bulk bump SWR, lite ecal, fast watchlist, session cache, quote deadline & heatmap cache ok"


def v22_features():
    """Offline tests for v2.2.0: SEC filing links & /api/filings, heatmap metrics, pf_income, and div_cal."""
    import asyncio
    import datetime as dt
    import json
    import sqlite3
    import tempfile
    from unittest.mock import patch

    from . import db, div_cal, heatmap, pf_income, portfolio, screener
    from .app import server as srv

    old_db_path, old_db_mod = srv.DB_PATH, db.DB_PATH
    try:
        with tempfile.TemporaryDirectory() as td:
            tdb = Path(td) / "terminal.db"
            conn = sqlite3.connect(tdb)
            conn.executescript(db.SCHEMA)
            db._migrate(conn)
            conn.execute(
                "INSERT INTO companies (cik, ticker, name, display_name, sector, industry) VALUES (?,?,?,?,?,?)",
                (320193, "TEST", "TEST CORP", "Test Corp", "Technology", "Software"),
            )
            conn.execute(
                "INSERT INTO filings (cik, accn, form, filing_date, report_date, primary_doc) VALUES (?,?,?,?,?,?)",
                (320193, "0000320193-26-000010", "10-K", "2026-02-01", "2025-12-31", "test-20251231.htm"),
            )
            conn.execute(
                "INSERT INTO financials (cik, item, period_type, fiscal_year, fiscal_quarter, calendar_quarter, "
                "end_date, value, unit, source, method, is_derived, filed, accn) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (320193, "revenue", "FY", 2025, None, "2025Q4", "2025-12-31", 1_000_000_000.0, "USD",
                 "us-gaap:Revenues", "reported", 0, "2026-02-01", "0000320193-26-000010"),
            )
            today = dt.date.today()
            conn.executemany(
                "INSERT INTO dividends (ticker, date, amount) VALUES (?,?,?)",
                [
                    ("TEST", (today - dt.timedelta(days=280)).isoformat(), 0.25),
                    ("TEST", (today - dt.timedelta(days=190)).isoformat(), 0.25),
                    ("TEST", (today - dt.timedelta(days=100)).isoformat(), 0.25),
                    ("TEST", (today - dt.timedelta(days=10)).isoformat(), 0.25),
                ],
            )
            conn.execute(
                "INSERT INTO etfs (ticker, name, category, total_assets, yield_, nav) VALUES (?,?,?,?,?,?)",
                ("TETF", "Test Income ETF", "High Dividend", 2e9, 0.045, 50.0),
            )
            ex_d = (today + dt.timedelta(days=12)).isoformat()
            pay_d = (today + dt.timedelta(days=25)).isoformat()
            conn.execute(
                "INSERT INTO pf_events (symbol, data, fetched) VALUES (?,?,?)",
                ("TETF", json.dumps({"version": 3, "ex_dividend": ex_d, "dividend_date": pay_d,
                                     "last_dividend": 0.5, "dividends_per_year": 4}), 1e9),
            )
            conn.commit()

            # 1. /api/statements/{t} includes accn + filings EDGAR URL map; /api/filings/{t} lists filings
            srv.DB_PATH = db.DB_PATH = tdb
            db.close_read_conns()

            async def _call(path):
                route, _, qs = path.partition("?")
                status, body = 500, bytearray()
                scope = {"type": "http", "asgi": {"version": "3.0"}, "method": "GET", "path": route,
                         "raw_path": route.encode(), "query_string": qs.encode(), "headers": [],
                         "scheme": "http", "server": ("test", 80), "client": ("127.0.0.1", 12345)}

                async def receive():
                    return {"type": "http.request", "body": b"", "more_body": False}

                async def send(msg):
                    nonlocal status
                    if msg["type"] == "http.response.start":
                        status = msg["status"]
                    elif msg["type"] == "http.response.body":
                        body.extend(msg.get("body") or b"")

                await srv.app(scope, receive, send)
                return status, bytes(body)

            code, raw = asyncio.run(_call("/api/statements/TEST?period=FY"))
            stmt = json.loads(raw)
            assert code == 200 and stmt["rows"][0]["values"]["2025-12-31"]["accn"] == "0000320193-26-000010", stmt
            fref = stmt["filings"]["0000320193-26-000010"]
            assert fref["form"] == "10-K" and "320193/000032019326000010/test-20251231.htm" in fref["url"], fref

            code, raw = asyncio.run(_call("/api/filings/TEST"))
            fl = json.loads(raw)
            assert code == 200 and len(fl["filings"]) == 1 and fl["filings"][0]["form"] == "10-K", fl
            assert "CIK=0000320193" in fl["edgar_browse_url"], fl

            # 2. heatmap.build keeps all new colour-by metric keys
            sample_row = {
                "ticker": "TEST", "name": "Test Corp", "sector": "Technology", "industry": "Software",
                "market_cap": 10e9, "price": 100.0, "change": 0.01, "pe": 20.0, "fwd_pe": 18.0,
                "ev_ebitda": 14.0, "pfcf": 22.0, "fcf_yield": 0.045, "div_yield": 0.01,
                "revenue_yoy": 0.15, "gross_margin": 0.72, "operating_margin": 0.30, "roe": 0.25, "roic": 0.20,
            }
            hm = heatmap.build([sample_row], universe="all")
            got = hm["rows"][0]
            for k in ("fwd_pe", "ev_ebitda", "pfcf", "fcf_yield", "revenue_yoy", "gross_margin", "operating_margin", "roe", "roic"):
                assert got[k] == sample_row[k], (k, got)

            # 3. div_cal.build returns stock rhythm-projected ex-date + ETF announced ex/pay dates offline
            with patch.object(screener, "rows", return_value=[sample_row]):
                dc = div_cal.build(conn, ["TEST", "TETF"], etfs={"TETF"}, held={"TEST"},
                                   lists=[{"id": 1, "name": "Income", "tickers": ["TETF"]}], scope="all", today=today)
            assert any(e["ticker"] == "TEST" and e["kind"] == "ex" and e["expected"] and e["held"] for e in dc["events"]), dc["events"]
            assert any(e["ticker"] == "TETF" and e["kind"] == "ex" and e["date"] == ex_d and e["etf"] and e["watched"] and e["div_yield"] == 0.045 for e in dc["events"]), dc["events"]
            assert any(e["ticker"] == "TETF" and e["kind"] == "pay" and e["date"] == pay_d for e in dc["events"]), dc["events"]
            assert abs(pf_income._fx_to_account({}, "USD", "EUR", {"pair": "EUR/USD", "rate": 1.1}) - (1.0 / 1.1)) < 1e-9

            # 4. pf_income.build computes 12 monthly buckets, annual total, YoC, and GBX->GBP conversion
            fake_page = {
                "account_currency": "GBP",
                "other_currency": None,
                "fx": None,
                "positions": [
                    {
                        "t212_ticker": "TSTl_EQ", "ticker": "TST.L", "name": "UK Co", "currency": "GBX",
                        "quantity": 100.0, "current_price": 1000.0, "value": 1000.0, "cost": 800.0, "yahoo": "TST.L",
                    },
                    {
                        "t212_ticker": "TEST_US_EQ", "ticker": "TEST", "name": "Test Corp", "currency": "USD",
                        "quantity": 10.0, "current_price": 100.0, "value": 800.0, "cost": 500.0, "yahoo": "TEST",
                    },
                ],
            }
            conn.execute(
                "INSERT OR REPLACE INTO pf_events (symbol, data, fetched) VALUES (?,?,?)",
                ("TST.L", json.dumps({
                    "version": 3, "last_dividend": 25.0, "dividends_per_year": 2,
                    "last_dividend_date": (today - dt.timedelta(days=30)).isoformat(),
                    "dividend_history": [
                        [(today - dt.timedelta(days=210)).isoformat(), 25.0],
                        [(today - dt.timedelta(days=30)).isoformat(), 25.0],
                    ],
                }), 1e9),
            )
            conn.commit()
            conn.close()

            def _pconn():
                c = sqlite3.connect(tdb)
                return c

            with patch.object(portfolio, "build", return_value=fake_page), \
                 patch.object(portfolio, "hidden", return_value=set()), \
                 patch.object(db, "personal_conn", side_effect=_pconn):
                inc = pf_income.build(refresh=False)
            assert not inc["empty"] and len(inc["months"]) == 12, inc
            # UK Co: 25 GBX = 0.25 GBP * 2/yr * 100 = 50.00 GBP; Test Corp: $1.00 * 10 * (800/1000) = 8.00 GBP
            assert abs(inc["annual_total"] - 58.0) < 0.05, inc
            assert abs(inc["monthly_avg"] - (58.0 / 12)) < 0.05, inc
            assert abs(inc["yield_on_cost"] - (58.0 / 1300.0)) < 0.001, inc
            db.close_read_conns()
    finally:
        srv.DB_PATH = old_db_path
        db.DB_PATH = old_db_mod
        db.close_read_conns()

    return "SEC filing links, heatmap metrics, pf_income forecast & div_cal ok"


def audit_batch2():
    """Offline regressions for v2.2.2 Batch 2: month-end div_cal, earnings dedupe & beat tol,
    portfolio_calendar stored fallback, and _companies_base price backfill."""
    import datetime as dt
    import json
    import sqlite3
    import time
    from unittest.mock import patch
    from . import db, div_cal, earnings_cal, events
    from .app import server as srv

    # 1. Month-end dividend projection: Nov 30 (monthly) -> Dec 31 (not Dec 30)
    proj = div_cal._project_dates(dt.date(2026, 11, 30), 12, dt.date(2026, 12, 1), dt.date(2027, 2, 1), [])
    assert dt.date(2026, 12, 31) in proj, f"expected 2026-12-31 in {proj}"

    # 2. Earnings calendar deduplicates preliminary watch row within 10d and uses 0.5% beat tol
    conn = sqlite3.connect(":memory:")
    conn.executescript(db.SCHEMA)
    db._migrate(conn)
    today = dt.date(2026, 12, 20)
    ev = dict(version=events.VERSION, earnings=[], results=[
        dict(date="2026-12-17", eps_est=0.37, eps_act=0.37, quarter_end=False),
        dict(date="2026-09-17", eps_est=1.00, eps_act=1.004, quarter_end=False),  # +0.4% = in line
    ])
    watched = {"NKE": [dict(date="2026-12-12", eps_est=0.37, eps=0.37, revenue=None, revenue_est=None,
                            revenue_pct=None, press_url=None, official=True)]}
    out = earnings_cal.company(conn, "NKE", "NKE", ev, today, {}, watched)
    assert len(out["results"]) == 2, f"expected deduped 2 rows, got {out['results']}"
    assert out["beats"] == 0 and out["counted"] == 2, f"expected 0/2 beats with 0.5% tol, got {out}"

    # 3. _stored_fallback populates events from terminal.db dividends & earnings_surprises
    conn.execute("INSERT INTO dividends (ticker, date, amount) VALUES (?,?,?)", ("O", "2026-11-30", 0.27))
    conn.execute("INSERT INTO dividends (ticker, date, amount) VALUES (?,?,?)", ("O", "2026-10-30", 0.27))
    conn.execute("INSERT INTO earnings_surprises (ticker, quarter_end, eps_estimate, eps_actual, surprise_pct) VALUES (?,?,?,?,?)",
                 ("O", "2026-09-30", 1.0, 1.05, 0.05))
    fb = events._stored_fallback(conn, "O", today)
    assert fb and fb["last_dividend"] == 0.27 and len(fb["results"]) == 1, fb
    conn.close()

    # 4. /api/sectors/rank returns 200 (empty rank) for a price-only company in DB, 404 for unknown
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as td:
        tdb = Path(td) / "t.db"
        c = sqlite3.connect(tdb)
        c.executescript(db.SCHEMA)
        db._migrate(c)
        c.execute("INSERT INTO companies (cik, ticker, name) VALUES (999999, 'PRICEONLY', 'Price Only Co')")
        c.execute("INSERT INTO prices (ticker, date, close) VALUES ('PRICEONLY', '2026-12-18', 155.07)")
        c.execute("INSERT INTO prices (ticker, date, close) VALUES ('PRICEONLY', '2026-12-17', 137.50)")
        c.commit()
        c.close()
        old_srv, old_db = srv.DB_PATH, db.DB_PATH
        srv.DB_PATH = db.DB_PATH = tdb
        db.close_read_conns()
        try:
            with patch.object(srv.screener, "rows", return_value=[]):
                srv._companies_cache.update(stamp=None, rows=[])
                rows = srv._companies_base()
                po = next(r for r in rows if r["ticker"] == "PRICEONLY")
                assert po["close"] == 155.07 and po["date"] == "2026-12-18", po
                res = srv.sectors_rank("PRICEONLY")
                assert res["sector_n"] == 0 and res["ticker"] == "PRICEONLY", res
                try:
                    srv.sectors_rank("DEFINITELYUNKNOWN999")
                    raise AssertionError("expected 404 for unknown ticker")
                except srv.HTTPException as ex:
                    assert ex.status_code == 404, ex.status_code
        finally:
            srv.DB_PATH = old_srv
            db.DB_PATH = old_db
            db.close_read_conns()

    return "month-end div_cal, earnings dedupe/tol, stored fallback, ANT backfill/200 ok"


def audit_batch3():
    """Offline regressions for v2.2.3 data rules: REIT balance sheet properties, costs_and_expenses
    ordering, _with_transitions footnote guard, segment footnote cleanup & Compare dedupe, and
    segment partition consistency (geography leak + parent/child double-count)."""
    import sqlite3
    import pandas as pd
    from . import db as dbm, segments as sg, standardize
    from .app import server as srv

    # 1. REIT real estate properties balance sheet items (and dropped for non-REITs)
    c = sqlite3.connect(":memory:")
    c.executescript(dbm.SCHEMA)
    c.execute("INSERT INTO companies (cik, ticker, name, sic) VALUES (1, 'ZZRT', 'Test REIT', '6798'), (2, 'ZZNR', 'Test Chip', '3674')")
    rows = [
        # FY2024: direct RealEstateInvestmentPropertyNet
        (1, "us-gaap", "Revenues", "USD", 5000e6, "2024-01-01", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "NetIncomeLoss", "USD", 1000e6, "2024-01-01", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "OperatingIncomeLoss", "USD", 2000e6, "2024-01-01", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "CostsAndExpenses", "USD", 4000e6, "2024-01-01", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "IncomeTaxExpenseBenefit", "USD", 100e6, "2024-01-01", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "Assets", "USD", 70000e6, "", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        (1, "us-gaap", "RealEstateInvestmentPropertyNet", "USD", 53000e6, "", "2024-12-31", 2024, "FY", "10-K", "2025-02-20", "0000000001-25-000001"),
        # FY2025: derived from at_cost - accum_dep
        (1, "us-gaap", "Revenues", "USD", 5200e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "NetIncomeLoss", "USD", 1100e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "OperatingIncomeLoss", "USD", 2100e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "CostsAndExpenses", "USD", 4200e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "IncomeTaxExpenseBenefit", "USD", 100e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "Assets", "USD", 72000e6, "", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "RealEstateInvestmentPropertyAtCost", "USD", 62000e6, "", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        (1, "us-gaap", "RealEstateInvestmentPropertyAccumulatedDepreciation", "USD", 8000e6, "", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000001-26-000001"),
        # Non-REIT with same tag should drop real_estate_* lines
        (2, "us-gaap", "Revenues", "USD", 5000e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "NetIncomeLoss", "USD", 1000e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "OperatingIncomeLoss", "USD", 1500e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "CostsAndExpenses", "USD", 3500e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "IncomeTaxExpenseBenefit", "USD", 100e6, "2025-01-01", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "Assets", "USD", 10000e6, "", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
        (2, "us-gaap", "RealEstateInvestmentPropertyNet", "USD", 500e6, "", "2025-12-31", 2025, "FY", "10-K", "2026-02-20", "0000000002-26-000001"),
    ]
    c.executemany(
        "INSERT INTO xbrl_facts (cik, taxonomy, tag, label, unit, value, start_date, end_date, fy, fp, form, filed, accn) "
        "VALUES (?,?,?,'',?,?,?,?,?,?,?,?,?)",
        rows,
    )
    standardize.standardize_company(c, 1, "ZZRT")
    standardize.standardize_company(c, 2, "ZZNR")
    reit_net = {fy: v for fy, v in c.execute(
        "SELECT fiscal_year, value FROM financials WHERE cik=1 AND item='real_estate_properties_net' AND period_type='FY'")}
    assert reit_net.get(2024) == 53000e6 and reit_net.get(2025) == 54000e6, f"REIT net properties wrong: {reit_net}"
    nr_cnt = c.execute("SELECT COUNT(*) FROM financials WHERE cik=2 AND item LIKE 'real_estate_%'").fetchone()[0]
    assert nr_cnt == 0, "non-REIT kept real_estate_* lines"

    # 2. costs_and_expenses display ordering helper
    reit_vals = {
        "revenue": {"2025-12-31": {"v": 5749.0}},
        "costs_and_expenses": {"2025-12-31": {"v": 4786.0}},
        "operating_income": {"2025-12-31": {"v": 2112.0}},
    }
    op_vals = {
        "revenue": {"2025-12-31": {"v": 5807.0}},
        "costs_and_expenses": {"2025-12-31": {"v": 5187.0}},
        "operating_income": {"2025-12-31": {"v": 620.0}},
    }
    assert srv._costs_include_nonop(reit_vals) is True, "failed to detect costs including non-op items"
    assert srv._costs_include_nonop(op_vals) is False, "falsely flagged clean operating costs"

    # 3. _with_transitions() guard: footnote 1-month table ignored, real stub 10-Q kept
    base_years = [dict(start=pd.Timestamp("2025-01-01"), end=pd.Timestamp("2025-12-31"), n=100)]
    mk_q = lambda tag, s, e: dict(tag=tag, form="10-Q", start=pd.Timestamp(s), end=pd.Timestamp(e), days=(pd.Timestamp(e) - pd.Timestamp(s)).days)  # noqa: E731
    # 3 non-core monthly tags repeated across 3 filings = 9 rows, NOT a transition
    fake_rows = [mk_q(t, "2026-01-01", "2026-01-31") for t in ("CommonStockDividendsPerShareCashPaid", "PaymentsForRepurchaseOfCommonStock", "StockRepurchasedDuringPeriodShares") * 3]
    out_fake = standardize._with_transitions(pd.DataFrame(fake_rows), list(base_years))
    assert not any(y.get("transition") for y in out_fake), "monthly dividend/buyback note triggered transition"
    # Genuine 1-month transition 10-Q with >=5 distinct tags including Revenues & NetIncomeLoss
    real_rows = [mk_q(t, "2026-01-01", "2026-01-31") for t in ("Revenues", "NetIncomeLoss", "OperatingIncomeLoss", "IncomeTaxExpenseBenefit", "CostsAndExpenses")]
    out_real = standardize._with_transitions(pd.DataFrame(real_rows), list(base_years))
    assert any(y.get("transition") for y in out_real), "real transition 10-Q was ignored"

    # 4. Segment footnote stripping & Compare duplicate 'revenue' suppression
    assert sg.clean_label("United States (2)") == "United States"
    assert sg.clean_label("China (including Hong Kong) (4)") == "China (including Hong Kong)"
    assert sg.clean_label("Services (1, 2)") == "Services"
    assert sg.clean_label("Legacy (2025)") == "Legacy (2025)"
    assert srv._compare_seg_label("META", "Other revenue") == "META: Other revenue"
    assert srv._compare_seg_label("NVDA", "Taiwan (3)") == "NVDA: Taiwan revenue"
    assert srv._compare_seg_label("META", "Family of Apps Revenues (1, 2)") == "META: Family of Apps Revenues"

    # 5. Segment partition consistency: geography leak avoided & dropped; geo-only company kept; parent+child rejected
    avoid = {"country:US", "country:CN"}
    chosen, rej = sg.best_partition(
        {"GPU": 300, "Tegra": 100, "AllOther": 100, "country:US": 200, "country:CN": 150, "OtherAmericas": 150},
        500, avoid=avoid, return_rejected=True,
    )
    assert chosen == {"GPU", "Tegra", "AllOther"}, f"expected business split, got {chosen}"
    assert "OtherAmericas" in rej and "country:US" in rej, f"expected rejected geo members, got {rej}"
    # Company whose ONLY business split is geographic keeps it
    assert sg.best_partition({"country:US": 200, "country:CN": 300}, 500, avoid={"country:US", "country:CN"}) == {"country:US", "country:CN"}
    # Parent+child guard when no exact partition exists (DC = Compute + Networking, Automotive omitted)
    pc = sg.best_partition({"DataCenter": 15005, "Compute": 11317, "Networking": 3688, "Gaming": 9067, "OEM": 903, "ProfViz": 1544}, 26974)
    assert pc == {"DataCenter", "Gaming", "OEM", "ProfViz"}, f"parent+child overlap leaked: {pc}"

    # Full standardize_segments check: leaked geo dropped from business_segment while clean geography kept
    c.execute("INSERT INTO companies (cik, ticker, name, sic) VALUES (3, 'ZZSG', 'Test SegCo', '3674')")
    c.execute("INSERT INTO xbrl_facts (cik, taxonomy, tag, label, unit, value, start_date, end_date, fy, fp, form, filed, accn) "
              "VALUES (3,'us-gaap','Revenues','','USD',500,'2025-01-01','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','NetIncomeLoss','','USD',100,'2025-01-01','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','OperatingIncomeLoss','','USD',120,'2025-01-01','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','CostsAndExpenses','','USD',380,'2025-01-01','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','IncomeTaxExpenseBenefit','','USD',20,'2025-01-01','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','Assets','','USD',1000,'','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','StockholdersEquity','','USD',500,'','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001'),"
              "(3,'us-gaap','Liabilities','','USD',500,'','2025-12-31',2025,'FY','10-K','2026-02-20','0000000003-26-000001')")
    standardize.standardize_company(c, 3, "ZZSG")
    srows = [
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "business_segment", "zz:GpuMember", "GPU", 1, 350, "USD", "2025-01-01", "2025-12-31"),
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "business_segment", "zz:TegraMember", "Tegra", 1, 150, "USD", "2025-01-01", "2025-12-31"),
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "business_segment", "country:US", "UNITED STATES (2)", 1, 300, "USD", "2025-01-01", "2025-12-31"),
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "business_segment", "zz:OtherAmericasMember", "Other Americas", 1, 200, "USD", "2025-01-01", "2025-12-31"),
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "geography", "country:US", "United States (2)", 1, 300, "USD", "2025-01-01", "2025-12-31"),
        (3, "0000000003-26-000001", "10-K", "2026-02-20", "us-gaap:Revenues", "geography", "zz:OtherAmericasMember", "Other Americas", 1, 200, "USD", "2025-01-01", "2025-12-31"),
    ]
    c.executemany("INSERT INTO segment_facts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", srows)
    out_segs = sg.standardize_segments(c, 3, write=False)
    bus_labels = {r[3] for r in out_segs if r[1] == "business_segment"}
    geo_labels = {r[3] for r in out_segs if r[1] == "geography"}
    assert bus_labels == {"GPU", "Tegra"}, f"leaked geo rows stayed in business_segment: {bus_labels}"
    assert geo_labels == {"United States", "Other Americas"}, f"geo labels not cleaned: {geo_labels}"
    return "REIT properties, costs ordering, transition guard, segment footnotes & partitions ok"


def audit_batch4():
    """Offline checks for v2.3.0 roadmap upgrades (Items 16-25): ETF bond_info migration & overlap,
    DCF beta, and unified /api/catalysts merging portfolio + watchlist events."""
    import datetime as dt
    import json
    import sqlite3
    import tempfile
    from pathlib import Path
    from . import db as dbm, etf, events, watchlist
    from .app import server as srv

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        shared = tmp / "terminal.db"
        pdir = tmp / "user"
        pdir.mkdir()
        p_db = pdir / "personal.db"

        # 1. etfs.bond_info migration + etf.summary parsing + holdings_overlap (both report & top-10 fallback)
        today = dt.date.today()
        soon = (today + dt.timedelta(days=5)).isoformat()
        later = (today + dt.timedelta(days=12)).isoformat()
        c = sqlite3.connect(shared)
        try:
            c.executescript(dbm.SCHEMA)
            dbm._migrate(c)
            cols = {r[1] for r in c.execute("PRAGMA table_info(etfs)")}
            assert "bond_info" in cols, "bond_info column missing on etfs"
            assert "BND" in etf.CORE_ETFS and "TLT" in etf.CORE_ETFS and "VOO" in etf.CORE_ETFS and "SCHD" in etf.CORE_ETFS and "VXUS" in etf.CORE_ETFS
            bi = {"duration": 6.1, "maturity": 8.4, "sec_yield": 0.044, "ratings": {"aaa": 0.72, "bbb": 0.14}}
            c.execute(
                "INSERT INTO etfs (ticker, name, category, assets, holdings, bond_info, updated_at) VALUES (?,?,?,?,?,?,?)",
                ("BND", "Vanguard Total Bond Market ETF", "Intermediate Core Bond", json.dumps({"Bonds": 0.99}),
                 json.dumps([]), json.dumps(bi), "2026-12-20T12:00:00Z"),
            )
            c.execute(
                "INSERT INTO etfs (ticker, name, category, assets, holdings, updated_at) VALUES (?,?,?,?,?,?)",
                ("SPY", "SPDR S&P 500 ETF", "Large Blend", json.dumps({"Stocks": 1.0}),
                 json.dumps([{"symbol": "AAPL", "name": "Apple", "weight": 0.07}, {"symbol": "MSFT", "name": "Microsoft", "weight": 0.06}]),
                 "2026-12-20T12:00:00Z"),
            )
            c.execute(
                "INSERT INTO etfs (ticker, name, category, assets, holdings, updated_at) VALUES (?,?,?,?,?,?)",
                ("QQQ", "Invesco QQQ Trust", "Large Growth", json.dumps({"Stocks": 1.0}),
                 json.dumps([{"symbol": "AAPL", "name": "Apple", "weight": 0.09}, {"symbol": "NVDA", "name": "NVIDIA", "weight": 0.08}, {"symbol": "MSFT", "name": "Microsoft", "weight": 0.04}]),
                 "2026-12-20T12:00:00Z"),
            )
            c.execute("INSERT INTO companies (cik, ticker, name, beta) VALUES (1, 'AAPL', 'Apple Inc.', 1.24)")
            c.execute("INSERT INTO companies (cik, ticker, name, beta) VALUES (2, 'MSFT', 'Microsoft Corp.', 0.91)")
            c.commit()
            bsum = etf.summary(c, "BND")
            assert bsum["profile"]["bond_info"]["duration"] == 6.1 and bsum["profile"]["updated_at"].startswith("2026-12-20"), bsum["profile"]
            ov = etf.holdings_overlap(c, "SPY", "QQQ")
            # min(0.07, 0.09) + min(0.06, 0.04) = 0.07 + 0.04 = 0.11
            assert ov["shared_count"] == 2 and abs(ov["overlap_weight"] - 0.11) < 1e-9, ov
            assert ov["source_a"] == "yahoo_top10" and ov["source_b"] == "yahoo_top10"
        finally:
            c.close()

        # 2. Personal DB with portfolio holding (AAPL) + watchlist (AAPL + MSFT) -> source tags & dedupe
        pc = sqlite3.connect(p_db)
        try:
            pc.executescript(dbm.SCHEMA)
            lid = watchlist.create(pc, "Core")
            watchlist.add(pc, lid, "AAPL")
            watchlist.add(pc, lid, "MSFT")
            now_ts = int(dt.datetime.now().timestamp())
            pc.execute("INSERT INTO pf_events (symbol, fetched, data) VALUES (?, ?, ?)", (
                "AAPL", now_ts,
                json.dumps({"earnings": [soon], "eps_avg": 2.4, "revenue_avg": 120e9, "ex_dividend": later, "last_dividend": 0.25, "dividends_per_year": 4, "results": [], "version": events.VERSION}),
            ))
            pc.execute("INSERT INTO pf_events (symbol, fetched, data) VALUES (?, ?, ?)", (
                "MSFT", now_ts,
                json.dumps({"earnings": [later], "eps_avg": 3.2, "revenue_avg": 70e9, "results": [], "version": events.VERSION}),
            ))
            pc.commit()
        finally:
            pc.close()

        old_srv_db, old_db, old_pconn, old_pf_build = srv.DB_PATH, dbm.DB_PATH, dbm.personal_conn, events.portfolio.build
        old_connect = dbm.connect
        try:
            srv.DB_PATH = shared
            dbm.DB_PATH = shared
            dbm.connect = lambda path=None, with_raw=True: sqlite3.connect(path or shared)
            dbm.personal_conn = lambda *a, **kw: sqlite3.connect(p_db)
            events.portfolio.build = lambda live=False: {"positions": [{"ticker": "AAPL", "t212_ticker": "AAPL_US_EQ", "name": "Apple Inc.", "quantity": 10, "currency": "USD", "yahoo": "AAPL"}]}
            dbm.close_read_conns()

            # /api/etf-overlap route check
            res = srv.etf_overlap("SPY", "QQQ")
            assert abs(res["overlap_weight"] - 0.11) < 1e-9, res
            try:
                srv.etf_overlap("SPY", "MISSING999")
                raise AssertionError("expected 404")
            except srv.HTTPException as ex:
                assert ex.status_code == 404

            # /api/catalysts route check (AAPL is both held & watched, MSFT is watched only)
            cat = events.unified_catalysts(refresh=False, ahead_days=30)
            aapl_e = [i for i in cat["items"] if i["ticker"] == "AAPL" and i["type"] == "earnings"]
            msft_e = [i for i in cat["items"] if i["ticker"] == "MSFT" and i["type"] == "earnings"]
            assert len(aapl_e) == 1 and aapl_e[0]["source"] == "both", aapl_e
            assert len(msft_e) == 1 and msft_e[0]["source"] == "watched", msft_e
            assert any(i["ticker"] == "AAPL" and i["type"] == "ex_dividend" for i in cat["items"]), cat["items"]
        finally:
            dbm.close_read_conns()
            srv.DB_PATH = old_srv_db
            dbm.DB_PATH = old_db
            dbm.connect = old_connect
            dbm.personal_conn = old_pconn
            events.portfolio.build = old_pf_build
            dbm.close_read_conns()
            import gc
            gc.collect()

    return "ETF bond_info/overlap, CORE_ETFS, and unified catalysts ok"


def main():
    print("Stock Terminal self-test")
    check("Python files compile", compile_all)
    check("all modules import", import_all)
    check("nothing private, secret or PC-specific in git", git_files)
    check("new design is built and current", new_ui)
    check("server starts and answers", server)
    check("exports (PDF writer, box 3 overview)", exports)
    check("earnings watch (press release, alert text)", earnings)
    check("company logos (names, light-background version)", logos)
    check("data rules (bugs fixed before)", data_rules)
    check("segments (made-up facts)", segment_rules)
    check("share counts filed in millions (made-up facts)", share_units)
    check("alert checks (made-up prices)", alert_checks)
    check("news per stock (Yahoo shapes)", news_items)
    check("insider trades and big investors (made-up filings)", ownership)
    check("earnings page (made-up results)", earnings_calendar)
    check("earnings tab on the stock page (made-up results)", earnings_history)
    check("sector pages (made-up companies)", sector_pages)
    check("Compare (made-up numbers)", compare_checks)
    check("own trades without Trading 212 (made-up prices)", own_trades)
    check("version and release notes agree", version_notes)
    check("company data from another copy (swap at start)", data_swap)
    check("update check and saved view choices (made-up answers)", update_check)
    check("cloud server mode and backup helper (offline)", cloud_mode)
    check("fast read layer and snapshots (made-up companies)", fast_read_snapshots)
    check("split hot/cold database (offline)", split_raw_db)
    check("AI overview via Google AI Studio (offline)", ai_overview_checks)
    check("cloud auth, per-user isolation & earnings calendar (offline)", cloud_auth_isolation)
    check("cloud Phase 3 hardening, coalescing & encrypted backups (offline)", cloud_phase3_hardening)
    check("cloud Phase 4 clean URLs & OpenGraph previews (offline)", cloud_phase4_web_polish)
    check("P/OCF valuation ratio (offline)", pocf_ratio)
    check("Wave 1 API fixes (dotted aliases, negative fwd_pe, AI enabled)", wave1_api_fixes)
    check("Wave 3 data rules & API caching (offline)", wave3_data_and_perf)
    check("cold-load performance & caching (offline)", cold_load_perf)
    check("v2.2.0 features (filings, heatmap, income, div calendar)", v22_features)
    check("v2.2.2 audit batch 2 regressions", audit_batch2)
    check("v2.2.3 audit batch 3 data rules", audit_batch3)
    check("v2.3.0 audit batch 4 features (ETF overlap/bond, catalysts)", audit_batch4)
    failed = [n for ok, n in results if not ok]
    print("All good." if not failed else f"{len(failed)} check(s) failed: " + ", ".join(failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
