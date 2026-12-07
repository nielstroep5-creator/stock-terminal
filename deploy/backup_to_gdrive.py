"""Online SQLite backup of Stock Terminal data to Google Drive via rclone.

Safe to run while the Stock Terminal server is live: opens terminal.db read-only (or uses SQLite's online
backup API) so WAL transactions finish cleanly without locking or corrupting the live database.

Backup modes (--mode):
  personal  Only your personal pf_* tables (portfolio, trades, watchlists, alerts) + settings.json (~2 MB).
  slim      All standardized company tables + all personal pf_* tables + settings.json, omitting raw SEC
            tables xbrl_facts/segment_facts/parsed_filings (~350 MB). Ready to restore directly on a VM.
  full      Entire terminal.db (including all raw SEC tables) + settings.json (~1.7 GB).

Examples:
    python deploy/backup_to_gdrive.py --mode personal --remote gdrive:StockTerminal/backups/weekly --keep 12
    python deploy/backup_to_gdrive.py --mode slim --remote gdrive:StockTerminal/backups/monthly --keep 6
    python deploy/backup_to_gdrive.py --mode full --remote gdrive:StockTerminal/backups/full --keep 4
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

SUFFIX = ".tar.gz"
RAW_TABLES = ("xbrl_facts", "segment_facts", "parsed_filings", "news_cache", "holders_cache")
SKIP_TABLES = ("sqlite_sequence", "sqlite_stat1", "sqlite_stat4", "slim_companies")
PERSONAL_PREFIX = "pf_"


def _copy_selected_tables(src_path: Path, dst_path: Path, mode: str) -> None:
    """Copy a consistent subset of tables from terminal.db into a clean compacted SQLite file."""
    src = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True, timeout=60)
    dst = sqlite3.connect(dst_path)
    try:
        if mode == "full":
            src.backup(dst, pages=2000)
            return

        dst.execute("PRAGMA journal_mode=OFF")
        dst.execute("PRAGMA synchronous=OFF")
        objs = src.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL").fetchall()
        if mode == "personal":
            objs = [o for o in objs if o[2].startswith(PERSONAL_PREFIX)]
        else:  # slim: keep everything (including pf_*), only skip heavy raw SEC tables
            objs = [o for o in objs if o[2] not in SKIP_TABLES]

        tables = [name for typ, name, _, _ in objs if typ == "table" and name not in SKIP_TABLES]
        for typ, name, _, sql in objs:
            if typ == "table" and name not in SKIP_TABLES:
                dst.execute(sql)

        for tbl in tables:
            if mode == "slim" and tbl in RAW_TABLES:
                continue
            cur = src.execute(f'SELECT * FROM "{tbl}"')
            cols = len(cur.description)
            placeholders = ",".join("?" * cols)
            while rows := cur.fetchmany(50_000):
                dst.executemany(f'INSERT INTO "{tbl}" VALUES ({placeholders})', rows)
            dst.commit()

        if mode == "slim" and any(t == "companies" for t in tables):
            dst.execute("CREATE TABLE IF NOT EXISTS slim_companies (cik INTEGER PRIMARY KEY)")
            dst.execute("INSERT OR IGNORE INTO slim_companies SELECT DISTINCT cik FROM companies WHERE cik IS NOT NULL")
            dst.commit()

        for typ, name, _, sql in objs:
            if typ == "index" and not name.startswith("sqlite_autoindex"):
                dst.execute(sql)
        dst.commit()
        dst.execute("VACUUM")
    finally:
        dst.close()
        src.close()


def _drop_page_cache(path: Path) -> None:
    """Ask Linux not to keep cold raw archive pages in RAM cache so backups never evict hot terminal.db."""
    if not hasattr(os, "posix_fadvise") or not hasattr(os, "POSIX_FADV_DONTNEED"):
        return
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
        finally:
            os.close(fd)
    except OSError:
        pass


def snapshot(data_dir: Path, out_archive: Path, mode: str = "full") -> Path:
    """Create a compressed tar.gz containing terminal.db (full, slim, or personal-only) and settings.json.
    In `full` mode, also archives `raw_facts.db` when present (split two-file layout)."""
    if mode not in ("full", "slim", "personal"):
        raise ValueError(f"Unsupported backup mode: {mode!r}")
    db_path = data_dir / "terminal.db"
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")

    out_archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="st-backup-") as tmp:
        tmp_db = Path(tmp) / ("personal.db" if mode == "personal" else "terminal.db")
        _copy_selected_tables(db_path, tmp_db, mode)

        raw_src = data_dir / "raw_facts.db"
        tmp_raw = None
        if mode == "full" and raw_src.exists():
            tmp_raw = Path(tmp) / "raw_facts.db"
            _copy_selected_tables(raw_src, tmp_raw, "full")
            _drop_page_cache(raw_src)

        part = out_archive.with_suffix(".tmp")
        with tarfile.open(part, "w:gz", compresslevel=6) as tar:
            tar.add(tmp_db, arcname=tmp_db.name)
            if tmp_raw is not None:
                tar.add(tmp_raw, arcname="raw_facts.db")
            settings_path = data_dir / "settings.json"
            if settings_path.exists():
                tar.add(settings_path, arcname="settings.json")
        part.replace(out_archive)
    return out_archive


def upload_and_prune(archive: Path, remote: str, keep: int, prefix: str) -> None:
    """Upload archive to an rclone remote directory and delete older snapshots with the same prefix."""
    rclone = shutil.which("rclone")
    if not rclone:
        raise RuntimeError("rclone not found on PATH. Install rclone and run `rclone config` first.")

    subprocess.run([rclone, "copyto", str(archive), f"{remote.rstrip('/')}/{archive.name}"], check=True)
    if keep <= 0:
        return

    ls = subprocess.run([rclone, "lsf", "--files-only", remote], capture_output=True, text=True, check=True)
    names = sorted(n.strip() for n in ls.stdout.splitlines() if n.strip().startswith(prefix) and n.strip().endswith(SUFFIX))
    for old in names[:-keep]:
        print(f"Pruning old remote backup: {old}")
        subprocess.run([rclone, "deletefile", f"{remote.rstrip('/')}/{old}"], check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up Stock Terminal terminal.db + settings.json to Google Drive.")
    parser.add_argument("--mode", choices=("full", "slim", "personal"), default="full",
                        help="Backup scope: personal (~2 MB), slim (~350 MB), or full (~1.7 GB)")
    parser.add_argument("--data-dir", default=os.environ.get("STOCKTERMINAL_DATA", "data"),
                        help="Path to the Stock Terminal data folder (default: $STOCKTERMINAL_DATA or ./data)")
    parser.add_argument("--remote", default=os.environ.get("STOCKTERMINAL_BACKUP_REMOTE", "gdrive:StockTerminal/backups"),
                        help="rclone destination folder (default: gdrive:StockTerminal/backups)")
    parser.add_argument("--keep", type=int, default=8, help="Number of newest remote backups to keep (default: 8)")
    parser.add_argument("--local-only", action="store_true", help="Write the backup archive locally without uploading")
    parser.add_argument("--out", default="", help="Local directory for the archive (default: temp dir, deleted after upload)")
    args = parser.parse_args()

    data_dir = Path(args.data_dir).resolve()
    prefix = f"stock-terminal-{args.mode}-"
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d_%H%M")
    filename = f"{prefix}{stamp}{SUFFIX}"

    if args.local_only or args.out:
        out_dir = Path(args.out or ".").resolve()
        archive = snapshot(data_dir, out_dir / filename, mode=args.mode)
        print(f"Created {args.mode} backup: {archive} ({archive.stat().st_size / 1e6:,.1f} MB)")
        if not args.local_only:
            upload_and_prune(archive, args.remote, args.keep, prefix)
            print(f"Uploaded to {args.remote}")
        return 0

    with tempfile.TemporaryDirectory(prefix="st-backup-out-") as tmp:
        archive = snapshot(data_dir, Path(tmp) / filename, mode=args.mode)
        print(f"Created {args.mode} backup: {archive.name} ({archive.stat().st_size / 1e6:,.1f} MB)")
        upload_and_prune(archive, args.remote, args.keep, prefix)
        print(f"Uploaded to {args.remote} (keeping newest {args.keep})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
