"""Online SQLite backup of Stock Terminal data to Google Drive via rclone.

Safe to run while the Stock Terminal server is live: uses SQLite's built-in online backup API so WAL
transactions finish cleanly without locking or corrupting terminal.db.

Examples:
    python deploy/backup_to_gdrive.py --remote gdrive:StockTerminal-Backups --keep 8
    python deploy/backup_to_gdrive.py --local-only --out /tmp/backups
"""
import argparse
import datetime as dt
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

PREFIX = "stock-terminal-backup-"
SUFFIX = ".tar.gz"


def snapshot(data_dir: Path, out_archive: Path) -> Path:
    """Create a compressed tar.gz containing a consistent copy of terminal.db and settings.json."""
    db_path = data_dir / "terminal.db"
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")

    out_archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="st-backup-") as tmp:
        tmp_dir = Path(tmp)
        tmp_db = tmp_dir / "terminal.db"
        src = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, timeout=60)
        dst = sqlite3.connect(tmp_db)
        try:
            src.backup(dst, pages=2000)
        finally:
            dst.close()
            src.close()

        part = out_archive.with_suffix(".tmp")
        with tarfile.open(part, "w:gz", compresslevel=6) as tar:
            tar.add(tmp_db, arcname="terminal.db")
            settings_path = data_dir / "settings.json"
            if settings_path.exists():
                tar.add(settings_path, arcname="settings.json")
        part.replace(out_archive)
    return out_archive


def upload_and_prune(archive: Path, remote: str, keep: int) -> None:
    """Upload archive to an rclone remote directory and delete older snapshots beyond `keep`."""
    rclone = shutil.which("rclone")
    if not rclone:
        raise RuntimeError("rclone not found on PATH. Install rclone and run `rclone config` first.")

    subprocess.run([rclone, "copyto", str(archive), f"{remote.rstrip('/')}/{archive.name}"], check=True)
    if keep <= 0:
        return

    ls = subprocess.run([rclone, "lsf", "--files-only", remote], capture_output=True, text=True, check=True)
    names = sorted(n.strip() for n in ls.stdout.splitlines() if n.strip().startswith(PREFIX) and n.strip().endswith(SUFFIX))
    for old in names[:-keep]:
        print(f"Pruning old remote backup: {old}")
        subprocess.run([rclone, "deletefile", f"{remote.rstrip('/')}/{old}"], check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up Stock Terminal terminal.db + settings.json to Google Drive.")
    parser.add_argument("--data-dir", default=os.environ.get("STOCKTERMINAL_DATA", "data"),
                        help="Path to the Stock Terminal data folder (default: $STOCKTERMINAL_DATA or ./data)")
    parser.add_argument("--remote", default=os.environ.get("STOCKTERMINAL_BACKUP_REMOTE", "gdrive:StockTerminal-Backups"),
                        help="rclone destination folder (default: gdrive:StockTerminal-Backups)")
    parser.add_argument("--keep", type=int, default=8, help="Number of newest remote backups to keep (default: 8)")
    parser.add_argument("--local-only", action="store_true", help="Write the backup archive locally without uploading")
    parser.add_argument("--out", default="", help="Local directory for the archive (default: temp dir, deleted after upload)")
    args = parser.parse_args()

    data_dir = Path(args.data_dir).resolve()
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d_%H%M")
    filename = f"{PREFIX}{stamp}{SUFFIX}"

    if args.local_only or args.out:
        out_dir = Path(args.out or ".").resolve()
        archive = snapshot(data_dir, out_dir / filename)
        print(f"Created backup: {archive} ({archive.stat().st_size / 1e6:,.1f} MB)")
        if not args.local_only:
            upload_and_prune(archive, args.remote, args.keep)
            print(f"Uploaded to {args.remote}")
        return 0

    with tempfile.TemporaryDirectory(prefix="st-backup-out-") as tmp:
        archive = snapshot(data_dir, Path(tmp) / filename)
        print(f"Created backup: {archive.name} ({archive.stat().st_size / 1e6:,.1f} MB)")
        upload_and_prune(archive, args.remote, args.keep)
        print(f"Uploaded to {args.remote} (keeping newest {args.keep})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
