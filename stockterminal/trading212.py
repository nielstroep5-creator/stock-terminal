"""Trading 212 link: read-only access to your own account through the Trading 212 Public API (beta).

Each user connects their own account in Settings with an API key + secret made in the Trading 212 app
(Settings -> API). Make the key with read permissions only (account data, portfolio, history,
metadata), never "orders": then this app can never buy or sell anything.

The key is stored in data/trading212.json on this PC only (data/ is not in git) and is never sent to the
app window: the screen only gets "connected, account 1234, EUR" and the last 4 characters of the key.

sync() copies the account into this PC's database (pf_ tables, see db.py): open positions, every order
with its fill, dividends and cash movements (deposits, withdrawals, interest, fees). The first sync reads
the whole history; later ones stop at the first page that holds nothing new. It runs after connecting,
from the "Sync now" button and in the daily update.

    python -m stockterminal.trading212          # sync now, from the command line

API reference: https://docs.trading212.com  (Invest and Stocks ISA accounts only; live server)
"""
import base64
import json
import os
import sys
import threading
import time

import requests

from .config import DATA_DIR

PATH = DATA_DIR / "trading212.json"
HOST = "https://live.trading212.com"
TIMEOUT = 20
PAGE_PAUSE = 3.2      # the history lists allow 20 requests a minute (per account)
_lock = threading.Lock()


class T212Error(Exception):
    """A message that can be shown to the user as is."""


def _scope_uid(user_id=None, required=True):
    """None in local mode; authenticated user_id in cloud mode."""
    from . import auth, config
    if not config.is_cloud():
        return None
    uid = user_id or auth.current_user_id()
    if not uid and required:
        raise T212Error("Sign in required to access Trading 212.")
    return uid


def _scope_key(uid):
    return uid or "_local"


def _path_for(uid):
    if uid is None:
        return PATH
    from . import auth
    return auth.user_dir(uid) / "trading212.enc.json"


def _read(uid=None):
    p = _path_for(uid)
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if uid is None:
        return raw if isinstance(raw, dict) else {}
    from . import auth
    try:
        return auth.decrypt_json(raw, aad=f"t212:{uid}", purpose="t212")
    except auth.CryptoError as e:
        raise T212Error(str(e)) from e


def _write(data, uid=None):
    p = _path_for(uid)
    payload = data
    if uid is not None:
        from . import auth
        try:
            payload = auth.encrypt_json(data, aad=f"t212:{uid}", purpose="t212")
        except auth.CryptoError as e:
            raise T212Error(str(e)) from e
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    text = json.dumps(payload, indent=2)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
    except Exception:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    tmp.replace(p)


def _auth(key, secret):
    return "Basic " + base64.b64encode(f"{key}:{secret}".encode()).decode()


def _get(path, key, secret, params=None, wait_on_limit=False):
    """path: "/api/v0/...", as the API's own nextPagePath gives it. wait_on_limit: on "too many requests"
    wait as long as Trading 212 says and try again (up to 3 times) instead of failing."""
    for attempt in range(4):
        try:
            r = requests.get(HOST + path, params=params, timeout=TIMEOUT,
                             headers={"Authorization": _auth(key, secret), "Accept": "application/json"})
        except requests.RequestException:
            raise T212Error("Could not reach Trading 212. Check your internet connection and try again.")
        if r.status_code == 200:
            return r.json()
        if r.status_code == 401:
            raise T212Error("Trading 212 did not accept this key and secret. Check that both are copied "
                            "completely, and that the key was made for your real-money account (not Practice).")
        if r.status_code == 403:
            raise T212Error("This key is missing a permission. Make a new key with Account data, Portfolio, "
                            "History and Metadata switched on (leave Orders off).")
        if r.status_code == 429:
            try:
                wait = max(1, int(int(r.headers.get("x-ratelimit-reset")) - time.time()) + 1)
            except (TypeError, ValueError):
                wait = 10
            if wait_on_limit and attempt < 3 and wait <= 90:
                time.sleep(wait)
                continue
            raise T212Error(f"Trading 212 allows only a few requests at a time. Try again in {wait} seconds.")
        if r.status_code in (408, 500, 502, 503, 504) and wait_on_limit and attempt < 3:
            time.sleep(5)
            continue
        raise T212Error(f"Trading 212 answered with an error ({r.status_code}). Try again later.")


def _summary(key, secret):
    """Account summary: id, currency, totalValue, cash{...}, investments{...} (1 request per 5 s)."""
    return _get("/api/v0/equity/account/summary", key, secret)


def status(user_id=None):
    """What the screen may know: connected or not, account number, currency, last 4 of the key."""
    uid = _scope_uid(user_id, required=False)
    from . import config
    if config.is_cloud() and not uid:
        return dict(connected=False)
    try:
        d = _read(uid)
    except T212Error as e:
        return dict(connected=False, error=str(e))
    if not d.get("key"):
        return dict(connected=False)
    return dict(connected=True, account_id=d.get("account_id"), currency=d.get("currency"),
                key_hint=d["key"][-4:], connected_at=d.get("connected_at"))


def connect(key, secret, user_id=None):
    """Check the key with one request; saved only when Trading 212 accepts it."""
    uid = _scope_uid(user_id, required=True)
    if uid is not None:
        from . import auth
        if not auth.secret_key_configured():
            raise T212Error("Trading 212 encryption key (STOCKTERMINAL_SECRET_KEY) is not configured on the server.")
    key, secret = (key or "").strip(), (secret or "").strip()
    if not key or not secret:
        raise T212Error("Fill in both the API key and the API secret.")
    if len(key) > 200 or len(secret) > 200 or any(c.isspace() for c in key + secret):
        raise T212Error("That doesn't look like a Trading 212 key and secret.")
    s = _summary(key, secret)
    sk = _scope_key(uid)
    with _lock:
        _cache.pop((sk, "summary"), None)
        _cache.pop((sk, "positions"), None)
        _write(dict(key=key, secret=secret, account_id=s.get("id"), currency=s.get("currency"),
                    connected_at=time.strftime("%Y-%m-%d")), uid=uid)
    return dict(status(user_id=uid), summary=s)


def disconnect(user_id=None):
    """Removes the key. The synced portfolio stays in the database."""
    uid = _scope_uid(user_id, required=True)
    sk = _scope_key(uid)
    with _lock:
        _cache.pop((sk, "summary"), None)
        _cache.pop((sk, "positions"), None)
        try:
            _path_for(uid).unlink()
        except FileNotFoundError:
            pass
    return status(user_id=uid)


def credentials(user_id=None):
    uid = _scope_uid(user_id, required=True)
    d = _read(uid)
    if not d.get("key"):
        raise T212Error("Trading 212 is not connected. Connect it in Settings.")
    return d["key"], d["secret"]


_cache = {}


def summary(user_id=None):
    """Live account summary, cached 10 s per user (Trading 212 allows 1 request per 5 s)."""
    uid = _scope_uid(user_id, required=True)
    ck = (_scope_key(uid), "summary")
    hit = _cache.get(ck)
    if hit and time.time() - hit[0] < 10:
        return hit[1]
    s = _summary(*credentials(user_id=uid))
    _cache[ck] = (time.time(), s)
    return s


def positions_live(conn, user_id=None):
    """Open positions straight from Trading 212 (cached 10 s per user; 1 request per second allowed), also saved as
    the stored snapshot. Raises T212Error when Trading 212 cannot be reached: the caller falls back."""
    uid = _scope_uid(user_id, required=True)
    ck = (_scope_key(uid), "positions")
    hit = _cache.get(ck)
    if not (hit and time.time() - hit[0] < 10):
        rows = [_position_row(p, None) for p in _get("/api/v0/equity/positions", *credentials(user_id=uid))]
        hit = (time.time(), rows)
        _cache[ck] = hit
        conn.execute("DELETE FROM pf_positions")
        conn.executemany(f"INSERT OR REPLACE INTO pf_positions VALUES ({','.join('?' * 14)})", rows)
        conn.commit()
    return hit[1]


# ------------------------------------------------------------------------------------------- sync
def _pages(path, key, secret, known, say):
    """Every page of a history list, newest first. Stops after a page in which every item is already
    stored (known(item) -> True), so a later sync only reads what is new."""
    nxt, n = path + ("&" if "?" in path else "?") + "limit=50", 0
    while nxt:
        if n:
            time.sleep(PAGE_PAUSE)
        page = _get(nxt, key, secret, wait_on_limit=True)
        items = page.get("items") or []
        n += 1
        done = not items or all(known(i) for i in items)    # checked before the caller stores this page
        yield items
        if done:
            break
        nxt = page.get("nextPagePath")
        if n % 5 == 0:
            say(f"  ... {n} pages")


def _trade_row(item):
    o, f = item.get("order") or {}, item.get("fill") or {}
    inst, w = o.get("instrument") or {}, f.get("walletImpact") or {}
    cur = w.get("currency")
    fees = sum(t.get("quantity") or 0 for t in w.get("taxes") or [] if t.get("currency") in (None, cur))
    rid = f"fill:{f['id']}" if f.get("id") is not None else f"order:{o.get('id')}"
    return (rid, o.get("id"), f.get("id"), o.get("ticker") or inst.get("ticker"), inst.get("isin"), inst.get("name"),
            inst.get("currency") or o.get("currency"), o.get("side"), o.get("type"), o.get("status"), f.get("type"),
            f.get("quantity"), f.get("price"), f.get("filledAt"), o.get("createdAt"), cur, w.get("netValue"),
            w.get("fxRate"), w.get("realisedProfitLoss"), fees or None, o.get("initiatedFrom"), json.dumps(item))


def _dividend_row(d):
    inst = d.get("instrument") or {}
    return (d.get("reference"), d.get("ticker"), inst.get("isin"), inst.get("name"), d.get("tickerCurrency"),
            d.get("quantity"), d.get("amount"), d.get("currency"), d.get("amountInEuro"), d.get("grossAmountPerShare"),
            d.get("paidOn"), d.get("type"), json.dumps(d))


def _cash_row(t):
    return (t.get("reference"), t.get("type"), t.get("amount"), t.get("currency"), t.get("dateTime"), json.dumps(t))


def _position_row(p, now):
    inst, w = p.get("instrument") or {}, p.get("walletImpact") or {}
    return (inst.get("ticker"), inst.get("isin"), inst.get("name"), inst.get("currency"), p.get("quantity"),
            p.get("averagePricePaid"), p.get("currentPrice"), w.get("currency"), w.get("currentValue"),
            w.get("totalCost"), w.get("unrealizedProfitLoss"), w.get("fxImpact"), p.get("createdAt"), json.dumps(p))


def _set_meta(conn, **kv):
    conn.executemany("INSERT OR REPLACE INTO pf_meta (key, value) VALUES (?,?)",
                     [(k, json.dumps(v)) for k, v in kv.items()])
    conn.commit()


def meta(conn):
    return {k: json.loads(v) for k, v in conn.execute("SELECT key, value FROM pf_meta")}


def sync(conn=None, say=print, user_id=None):
    """Copy the account into the database. Returns counts of new items."""
    from . import db
    uid = _scope_uid(user_id, required=True)
    state = _sync_state_for(uid)
    own = conn is None
    conn = conn or db.personal_conn(uid)
    try:
        key, secret = credentials(user_id=uid)
        state.update(step="account")
        s = _summary(key, secret)
        m = meta(conn)
        stored = m.get("account_id")
        if (stored is not None and stored != s.get("id")) or m.get("source") == "own":
            # another account than last time, or the tables were made from your own trades (own.py, kept in
            # pf_own_trades): start clean
            say("Trading 212: a different account or source than before, the old portfolio data is replaced")
            for t in ("pf_trades", "pf_dividends", "pf_cash", "pf_positions"):
                conn.execute(f"DELETE FROM {t}")
            conn.execute("DELETE FROM pf_meta WHERE key NOT IN ('own_currency', 'own_divs_fetched', 'prices_fetched')")
            conn.commit()
        _set_meta(conn, source="t212", account_id=s.get("id"), currency=s.get("currency"), summary=s)

        time.sleep(1.1)
        state.update(step="positions")
        now = time.strftime("%Y-%m-%dT%H:%M:%S")
        rows = [_position_row(p, now) for p in _get("/api/v0/equity/positions", key, secret, wait_on_limit=True)]
        conn.execute("DELETE FROM pf_positions")
        conn.executemany(f"INSERT OR REPLACE INTO pf_positions VALUES ({','.join('?' * 14)})", rows)
        conn.commit()
        say(f"Trading 212: {len(rows)} open positions")

        def have(table, col):
            return lambda value: conn.execute(f"SELECT 1 FROM {table} WHERE {col}=?", (value,)).fetchone() is not None

        new = {}
        lists = [
            ("orders", "/api/v0/equity/history/orders", "pf_trades", 22, _trade_row, have("pf_trades", "id")),
            ("dividends", "/api/v0/equity/history/dividends", "pf_dividends", 13, _dividend_row,
             have("pf_dividends", "reference")),
            ("transactions", "/api/v0/equity/history/transactions", "pf_cash", 6, _cash_row, have("pf_cash", "reference")),
        ]
        for name, path, table, ncols, to_row, exists in lists:
            time.sleep(PAGE_PAUSE)
            state.update(step=name)
            known = lambda item, to_row=to_row, exists=exists: exists(to_row(item)[0])
            count = 0
            for items in _pages(path, key, secret, known, say):
                fresh = [to_row(i) for i in items if not known(i)]
                conn.executemany(f"INSERT OR REPLACE INTO {table} VALUES ({','.join('?' * ncols)})",
                                 [to_row(i) for i in items])
                conn.commit()
                count += len(fresh)
            new[name] = count
            say(f"Trading 212: {count} new {name}")

        totals = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                  for t in ("pf_trades", "pf_dividends", "pf_cash", "pf_positions")}
        _set_meta(conn, last_sync=time.strftime("%Y-%m-%d %H:%M"), last_error=None, totals=totals)
        return new
    except T212Error as e:
        _set_meta(conn, last_error=str(e))
        raise
    finally:
        if own:
            conn.close()


_sync_states: dict[str, dict] = {}


def _sync_state_for(uid=None) -> dict:
    sk = _scope_key(uid)
    st = _sync_states.get(sk)
    if st is None:
        st = {"running": False, "step": None, "error": None, "new": None}
        _sync_states[sk] = st
    return st


def sync_in_background(user_id=None):
    """Start a sync unless one is running for this user; the screen polls sync_status()."""
    uid = _scope_uid(user_id, required=True)
    with _lock:
        state = _sync_state_for(uid)
        if state["running"]:
            return sync_status(user_id=uid)
        state.update(running=True, step="starting", error=None, new=None)

    def run():
        from . import auth
        with auth.as_user(uid):
            try:
                state["new"] = sync(say=lambda *_: None, user_id=uid)
            except T212Error as e:
                state["error"] = str(e)
            except Exception as e:  # noqa: BLE001  shown in Settings instead of failing silently
                state["error"] = f"Sync failed: {type(e).__name__}: {e}"
            finally:
                state.update(running=False, step=None)

    threading.Thread(target=run, daemon=True).start()
    return sync_status(user_id=uid)


def sync_status(user_id=None):
    """For the screen: running / step / error, plus last sync and stored totals (no internet)."""
    from . import config, db
    uid = _scope_uid(user_id, required=False)
    if config.is_cloud() and not uid:
        return {"running": False, "step": None, "error": None, "new": None}
    out = dict(_sync_state_for(uid))
    try:
        conn = db.personal_conn(uid)
        try:
            m = meta(conn)
        finally:
            conn.close()
        out.update(last_sync=m.get("last_sync"), totals=m.get("totals"),
                   last_error=m.get("last_error"), currency=m.get("currency"))
    except Exception:  # noqa: BLE001  no database yet
        pass
    return out


if __name__ == "__main__":
    try:
        sync()
    except T212Error as e:
        print(e)
        sys.exit(1)
