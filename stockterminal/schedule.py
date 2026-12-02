"""Scheduled jobs of the installed app: the daily update at 07:00 and the earnings watch every 5 minutes.

A code copy sets these up with "Set up daily update.bat" / ".command" (called by the start file). The installed app
has no such files, so it registers the same two jobs itself on every start (cheap; keeps the path right after the
app moved or was updated), pointing at its helper program stockterminal-run(.exe):
- Windows: two scheduled tasks; the uninstaller removes them.
- Mac: two LaunchAgents in ~/Library/LaunchAgents (the same labels as "Set up daily update.command"). A Mac that
  was asleep at 07:00 runs the update when it wakes. To remove them: delete the two com.stockterminal.*.plist files
  there (README, "Uninstall").
"""
import os
import plistlib
import subprocess
import sys
from pathlib import Path

from .config import FROZEN, module_cmd

TASKS = {
    "Stock Terminal daily update": ("stockterminal.daily",
                                    "New-ScheduledTaskTrigger -Daily -At 07:00",
                                    "-StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 3)"),
    "Stock Terminal earnings watch": ("stockterminal.earnings_watch",
                                      "New-ScheduledTaskTrigger -Once -At (Get-Date).Date "
                                      "-RepetitionInterval (New-TimeSpan -Minutes 5)",
                                      "-MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries "
                                      "-ExecutionTimeLimit (New-TimeSpan -Hours 1)"),
}


def _ps_quote(s):
    return "'" + str(s).replace("'", "''") + "'"


MAC_JOBS = {"com.stockterminal.daily": ("stockterminal.daily", {"StartCalendarInterval": {"Hour": 7, "Minute": 0}}),
            "com.stockterminal.earnings": ("stockterminal.earnings_watch", {"StartInterval": 300})}


def mac_plist(label, module, when, log_dir):
    """The LaunchAgent of one job (a dict for plistlib)."""
    log = str(Path(log_dir) / f"launchd_{label.rsplit('.', 1)[1]}.log")
    return {"Label": label, "ProgramArguments": module_cmd(module), **when,
            "StandardOutPath": log, "StandardErrorPath": log, "ProcessType": "Background"}


def ensure_mac(agents=None):
    """Write (or refresh) the two LaunchAgents of the installed Mac app and load the ones that changed. A job of a code
    copy on this Mac (.venv python) is left alone, like on Windows: it updates that copy's own data folder."""
    from .config import DATA_DIR
    agents = Path(agents or Path.home() / "Library" / "LaunchAgents")
    agents.mkdir(parents=True, exist_ok=True)
    (DATA_DIR / "logs").mkdir(parents=True, exist_ok=True)
    changed = []
    for label, (module, when) in MAC_JOBS.items():
        path = agents / f"{label}.plist"
        new = mac_plist(label, module, when, DATA_DIR / "logs")
        old = None
        if path.exists():
            try:
                old = plistlib.loads(path.read_bytes())
            except Exception:  # noqa: BLE001  a broken file is replaced
                old = None
        if old and not any("stockterminal-run" in str(a) for a in old.get("ProgramArguments") or []):
            continue
        if old == new:
            continue
        path.write_bytes(plistlib.dumps(new))
        changed.append(path)
    return changed


def _launchctl_reload(paths):
    uid = os.getuid()
    for p in paths:
        subprocess.run(["launchctl", "bootout", f"gui/{uid}", str(p)], capture_output=True, timeout=30)
        r = subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(p)], capture_output=True, timeout=30)
        if r.returncode:                           # older macOS: the classic command
            subprocess.run(["launchctl", "load", "-w", str(p)], capture_output=True, timeout=30)


def ensure():
    """Register (or refresh) both jobs. Installed app only (Windows tasks, Mac LaunchAgents); errors are only logged."""
    if FROZEN and sys.platform == "darwin":
        try:
            _launchctl_reload(ensure_mac())
        except Exception as e:  # noqa: BLE001
            print(f"LaunchAgents: {e}")
        return
    if not (FROZEN and sys.platform == "win32"):
        return
    for name, (module, trigger, settings) in TASKS.items():
        exe, *args = module_cmd(module)
        # a task of a code copy on this PC ("Set up daily update.bat", python.exe) is left alone: it updates that
        # copy's data folder, and taking it over would make it update the installed app's data instead
        script = (f"$old = Get-ScheduledTask -TaskName {_ps_quote(name)} -ErrorAction SilentlyContinue; "
                  f"if ($old -and ($old.Actions[0].Execute -notlike '*stockterminal-run*')) {{ exit 0 }}; "
                  f"$a = New-ScheduledTaskAction -Execute {_ps_quote(exe)} -Argument {_ps_quote(' '.join(args))}; "
                  f"$t = {trigger}; $s = New-ScheduledTaskSettingsSet {settings}; "
                  f"Register-ScheduledTask -TaskName {_ps_quote(name)} -Action $a -Trigger $t -Settings $s -Force | Out-Null")
        try:
            subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True,
                           timeout=60, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception as e:  # noqa: BLE001
            print(f"scheduled task {name}: {e}")
