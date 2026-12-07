"""Start Stock Terminal: local server + native window (or connect to a cloud server).

    python -m stockterminal.app                                   # open the app window (or cloud server if configured)
    python -m stockterminal.app --local                           # ignore configured cloud server, start local copy
    python -m stockterminal.app --remote https://host.ts.net      # open a remote Stock Terminal server in the app window
    python -m stockterminal.app --serve                           # only run the server (open http://127.0.0.1:8765 in a browser)
    python -m stockterminal.app --serve --host 127.0.0.1 --port 8799   # custom bind host / port
    python -m stockterminal.app --after PID                       # used by 'Update now': open once process PID has closed
"""
import os
import socket
import sys
import threading
import time

import uvicorn


def free_port(preferred=8765):
    for port in (preferred, 0):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue


def _lock_file():
    from ..config import DATA_DIR
    return DATA_DIR / "app.lock"


def already_open():
    """True when another app window on the same data folder is open: it is asked to come to the front, so a second
    start never runs a second server on the same database (two writers, two daily updates)."""
    import json
    import urllib.request
    try:
        pid, port = _lock_file().read_text().split()[:2]
        req = urllib.request.Request(f"http://127.0.0.1:{int(port)}/api/app/focus", method="POST", data=b"")
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=2) as r:   # never via a proxy
            from ..config import DATA_DIR
            got = json.loads(r.read() or b"{}")
            return got.get("data") == str(DATA_DIR) and bool(got.get("window"))
    except Exception:  # noqa: BLE001  no lock file, an old one, or the other copy does not answer: start normally
        return False


def serve(port, host="127.0.0.1"):
    from ..datasetup import apply_incoming
    apply_incoming()                           # company data prepared in Settings: swap it in before the database opens
    from .server import app
    config = uvicorn.Config(app, host=host, port=port, log_level="warning")
    server = uvicorn.Server(config)
    return server


def _arg_value(flag, default=None):
    if flag in sys.argv[:-1]:
        return sys.argv[sys.argv.index(flag) + 1]
    return default


def _remote_url():
    """Remote server URL to connect the app window to, or '' to run locally."""
    if "--local" in sys.argv:
        return ""
    raw = (_arg_value("--remote") or os.environ.get("STOCKTERMINAL_REMOTE_URL") or "").strip()
    if not raw:
        from .. import settings
        raw = settings.read().get("server_url", "")
    url = raw.rstrip("/")
    if not url:
        return ""
    from ..settings import valid_server_url
    if not valid_server_url(url):
        raise ValueError(f"Invalid cloud server URL: {url!r}")
    return url


def _check_remote(url, timeout=6):
    """Verify the cloud server answers /api/about before opening the window."""
    import json
    import urllib.request
    from ..config import plain_error
    try:
        req = urllib.request.Request(f"{url}/api/about", headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status != 200:
                return False, f"HTTP {r.status}"
            data = json.loads(r.read() or b"{}")
            if not isinstance(data, dict) or "version" not in data:
                return False, "that address did not answer like a Stock Terminal server"
            return True, data
    except Exception as e:  # noqa: BLE001
        return False, plain_error(e)


def _ask_remote_fallback(url, err):
    """Ask the user what to do when the configured cloud server cannot be reached: 'retry', 'local' or 'quit'."""
    msg = (f"Could not reach your Stock Terminal cloud server at:\n{url}\n\n"
           f"Reason: {err}\n\n"
           f"Check that Tailscale (or your VPN) is connected.\n"
           f"Choose Yes to retry, No to open your local copy instead, or Cancel to quit.")
    if os.name == "nt":
        import ctypes
        # MB_YESNOCANCEL (3) | MB_ICONWARNING (0x30): IDYES=6, IDNO=7, IDCANCEL=2
        res = ctypes.windll.user32.MessageBoxW(None, msg, "Stock Terminal cloud server", 0x33)
        return "retry" if res == 6 else ("local" if res == 7 else "quit")
    if sys.platform == "darwin":
        import subprocess
        esc = msg.replace("\\", "\\\\").replace('"', '\\"')
        r = subprocess.run(
            ["osascript", "-e",
             f'button returned of (display dialog "{esc}" with title "Stock Terminal cloud server" '
             f'buttons {{"Quit", "Open local copy", "Retry"}} default button "Retry" with icon caution)'],
            capture_output=True, text=True, timeout=600)
        out = r.stdout.strip()
        return "retry" if out == "Retry" else ("local" if out == "Open local copy" else "quit")
    print(f"Cloud server unreachable ({url}): {err}. Starting local copy instead.", file=sys.stderr)
    return "local"


def _open_remote(url):
    """Open the native desktop window pointed directly at a remote Stock Terminal server (thin client mode)."""
    import webview
    while True:
        ok, info = _check_remote(url)
        if ok:
            break
        choice = _ask_remote_fallback(url, info)
        if choice == "retry":
            continue
        if choice == "local":
            return False
        return True
    from ..config import FROZEN
    title = "Stock Terminal (cloud)" if FROZEN else "Stock Terminal (cloud - test copy)"
    webview.create_window(title, f"{url}/", width=1440, height=920, min_size=(1000, 650))
    webview.start()
    return True


def show_error(text):
    """A message box when the app window cannot open (started without a console, nobody would see a traceback)."""
    title = "Stock Terminal could not start"
    try:
        if os.name == "nt":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, text, title, 0x10)
        elif sys.platform == "darwin":
            import subprocess
            esc = text.replace("\\", "\\\\").replace('"', '\\"')
            subprocess.run(["osascript", "-e", f'display dialog "{esc}" with title "{title}" buttons {{"OK"}} default button 1 with icon stop'],
                           capture_output=True, timeout=600)
    except Exception:  # noqa: BLE001  the text is in the log either way
        pass


def main():
    try:
        _main()
    except Exception as e:  # noqa: BLE001  say it in a window, and keep the details for "Report a problem"
        import traceback
        traceback.print_exc()
        try:
            from .. import report
            report.log_error("app start", e)
        except Exception:  # noqa: BLE001
            pass
        from ..config import DATA_DIR
        show_error(f"{type(e).__name__}: {e}\n\nThe details are in {DATA_DIR / 'logs'}. If this keeps happening, use "
                   f"Settings > About > Report a problem once the app opens, or open an issue on GitHub.")
        raise


def _main():
    if "--serve" in sys.argv:
        port = int(_arg_value("--port", 8765))
        host = _arg_value("--host", "127.0.0.1")
        print(f"Stock Terminal running at http://{host}:{port}")
        serve(port, host=host).run()
        return

    if "--after" in sys.argv[:-1]:             # started by "Update now": wait until the old window has closed
        from ..appupdate import wait_for_exit
        wait_for_exit(sys.argv[sys.argv.index("--after") + 1])

    remote = _remote_url()
    if remote and _open_remote(remote):
        return

    import webview  # pywebview: native window using Edge WebView2

    if already_open():                         # started twice: the open window came to the front, nothing more to do
        return

    if sys.stderr is None:                     # started without a console (pythonw): keep errors in a log file
        from ..config import DATA_DIR
        (DATA_DIR / "logs").mkdir(parents=True, exist_ok=True)
        log = DATA_DIR / "logs" / "app.log"
        if log.exists() and log.stat().st_size > 1_000_000:
            log.replace(log.with_suffix(".old.log"))
        sys.stdout = sys.stderr = open(log, "a", encoding="utf-8", buffering=1)
        print(f"--- started {time.strftime('%Y-%m-%d %H:%M:%S')}")

    from ..config import FROZEN
    if FROZEN:                                 # the installed app sets up its own daily update / earnings watch
        from ..schedule import ensure
        threading.Thread(target=ensure, daemon=True).start()

    port = free_port()
    server = serve(port)
    threading.Thread(target=server.run, daemon=True).start()
    for _ in range(300):                       # wait until the server answers (15 s: a slow disk at the first start)
        if server.started:
            break
        time.sleep(0.05)
    if not server.started:
        raise RuntimeError("The app's local server did not start (another program may block it).")
    from ..config import FROZEN               # a code copy says so in the title: two copies can't be mixed up
    window = webview.create_window("Stock Terminal" if FROZEN else "Stock Terminal (test copy)", f"http://127.0.0.1:{port}/", width=1440, height=920,
                                   min_size=(1000, 650))
    from . import server as srv
    srv.close_window = window.destroy          # "Restart now" after an update closes this window

    def pick(file=False):                      # Settings > Data: choose another copy's folder or a starter pack
        kinds = getattr(webview, "FileDialog", None)
        if file:
            kind = kinds.OPEN if kinds else webview.OPEN_DIALOG
            got = window.create_file_dialog(kind, file_types=("Starter pack (*.zip)",))
        else:
            got = window.create_file_dialog(kinds.FOLDER if kinds else webview.FOLDER_DIALOG)
        if not got:
            return None
        return got[0] if isinstance(got, (list, tuple)) else got
    srv.pick_path = pick

    def focus():                               # a second start brings this window to the front instead
        for step in ("restore", "show"):
            try:
                getattr(window, step)()
            except Exception:  # noqa: BLE001  older pywebview: at least the second copy did not start
                pass
    srv.focus_window = focus
    lock = _lock_file()
    try:
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text(f"{os.getpid()} {port}")
    except OSError:
        lock = None
    try:
        webview.start()
    finally:
        server.should_exit = True
        try:
            if lock and lock.read_text().split()[0] == str(os.getpid()):
                lock.unlink()
        except OSError:
            pass


if __name__ == "__main__":
    main()
