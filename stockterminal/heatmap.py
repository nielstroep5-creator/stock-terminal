"""The Markets heatmap (blueprint §4.7, §6.6): one tile per company, sized by market cap, coloured by a price change
or a valuation number, grouped by sector and industry.

Built from the Screener table (screener.rows, in memory), so it needs no extra downloads. The universes:
- sp500 / ndx: the companies in the latest holdings list of SPY / QQQ (etf_holdings, refreshed by the daily
  update); always offered, and until that list is in the database the map shows All US with a note;
- all: every company in the Screener (US listed SEC filers).
"""
import threading

from . import db

UNIVERSES = [("sp500", "S&P 500", "SPY"), ("ndx", "Nasdaq 100", "QQQ"), ("all", "All US", None)]
KEEP = (
    "ticker", "name", "sector", "industry", "market_cap", "price", "change",
    "r_1w", "r_1m", "r_3m", "r_ytd", "r_1y", "r_5y",
    "pe", "fwd_pe", "ev_ebitda", "pfcf", "fcf_yield", "div_yield",
    "revenue_yoy", "gross_margin", "operating_margin", "roe", "roic",
    "as_of", "live",
)

_mem_lock = threading.Lock()
_mem_cache: dict = {"stamp": None, "data": None}


def _norm(t):
    return (t or "").upper().replace("-", ".").replace("/", ".").strip()


def members():
    """{universe: set of tickers} for the index universes whose ETF holdings are in the database.
    Cached per data_version using a pooled read-only connection."""
    try:
        stamp = (str(db.DB_PATH), db.data_version(path=db.DB_PATH))
        with _mem_lock:
            if _mem_cache["stamp"] == stamp and _mem_cache["data"] is not None:
                return _mem_cache["data"]
        out = {}
        with db.read_conn() as conn:
            for key, _, etf in UNIVERSES:
                if etf:
                    ts = {_norm(r[0]) for r in conn.execute(
                        "SELECT ticker FROM etf_holdings WHERE etf=? AND ticker IS NOT NULL", (etf,))}
                    if len(ts) >= 20:       # a partial list (top 10 from a profile) is not the index
                        out[key] = ts
        with _mem_lock:
            _mem_cache.update(stamp=stamp, data=out)
        return out
    except Exception:  # noqa: BLE001  no database yet: only "All US"
        return {}


def build(rows, universe="sp500"):
    """{universe, universes: [{key, label, count}], rows: [...]}: the rows of one universe with a market cap.
    An index universe whose holdings are missing is still listed (loaded=False) and falls back to All US (the page says so)."""
    mem = members()
    with_cap = [r for r in rows if (r.get("market_cap") or 0) > 0 and r.get("kind") != "etf"]
    avail = []
    for key, label, _ in UNIVERSES:
        n = len([r for r in with_cap if _norm(r["ticker"]) in mem[key]]) if key in mem else (len(with_cap) if key == "all" else 0)
        # every universe stays offered (Niels, 2026-12-13): one whose list is not loaded yet shows All US with a note
        avail.append(dict(key=key, label=label, count=n, loaded=key == "all" or n > 0))
    loaded = [a["key"] for a in avail if a["loaded"]]
    use = universe if universe in loaded else "all"
    pick = with_cap if use == "all" else [r for r in with_cap if _norm(r["ticker"]) in mem.get(use, set())]
    return dict(universe=use, asked=universe, universes=avail,
                rows=[{k: r.get(k) for k in KEEP} for r in pick])
