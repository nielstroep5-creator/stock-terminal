"""Split a monolithic `data/terminal.db` into a small hot serving DB (`terminal.db`) and a cold raw
SEC archive (`raw_facts.db`).

Usage:
    python -m stockterminal.splitdb                # split in-place after verifying every table's row count
    python -m stockterminal.splitdb --dry-run      # report sizes and free space without writing anything
    python -m stockterminal.splitdb --keep-backup  # keep terminal.db.pre-split after swapping

Stop the Stock Terminal server and background timers before running this command on a live database.
"""
import argparse
import os
import shutil
import sqlite3
import sys
import time
from pathlib import Path

from . import db
from .config import DB_PATH, RAW_DB_PATH

RAW_SET = set(db.RAW_TABLES)
SKIP_TABLES = {"sqlite_sequence", "sqlite_stat1", "sqlite_stat4"}


def _drop_page_cache(path: Path) -> None:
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


def _copy_tables(src: sqlite3.Connection, dst_path: Path, objs: list[tuple], tables: list[str],
                 say=print, batch: int = 50_000, progress_every: int = 500_000) -> dict[str, int]:
    """Copy `tables` and their indexes from `src` into a fresh compacted SQLite file at `dst_path`.
    Returns {table_name: copied_row_count}."""
    if dst_path.exists():
        dst_path.unlink()
    dst = sqlite3.connect(dst_path)
    counts: dict[str, int] = {}
    try:
        dst.execute("PRAGMA journal_mode=OFF")
        dst.execute("PRAGMA synchronous=OFF")
        dst.execute("PRAGMA temp_store=MEMORY")
        dst.execute("PRAGMA cache_size=-32768")

        table_set = set(tables)
        for typ, name, tbl_name, sql in objs:
            if typ == "table" and name in table_set:
                dst.execute(sql)

        for tbl in tables:
            t0 = time.time()
            cur = src.execute(f'SELECT * FROM "{tbl}"')
            ncols = len(cur.description)
            ph = ",".join("?" * ncols)
            ins = f'INSERT INTO "{tbl}" VALUES ({ph})'
            n = 0
            next_mark = progress_every
            while rows := cur.fetchmany(batch):
                dst.executemany(ins, rows)
                n += len(rows)
                if progress_every and n >= next_mark:
                    say(f"    {tbl}: {n:,} rows ({time.time() - t0:.1f}s)...")
                    next_mark += progress_every
            dst.commit()
            counts[tbl] = n
            say(f"  {tbl}: {n:,} rows ({time.time() - t0:.1f}s)")

        say("  building indexes...")
        for typ, name, tbl_name, sql in objs:
            if typ == "index" and tbl_name in table_set and not name.startswith("sqlite_autoindex"):
                dst.execute(sql)
        dst.commit()
        dst.execute("ANALYZE")
        dst.execute("PRAGMA journal_mode=DELETE")
        dst.commit()
    finally:
        dst.close()
    return counts


def _populate_converted_from(src: sqlite3.Connection, serving_path: Path, say=print) -> int:
    """Populate `companies.converted_from` in the new serving DB from `src.xbrl_facts` so the web
    server never has to touch `raw_facts.db`."""
    dst = sqlite3.connect(serving_path)
    try:
        cols = {r[1] for r in dst.execute("PRAGMA table_info(companies)")}
        if "converted_from" not in cols:
            dst.execute("ALTER TABLE companies ADD COLUMN converted_from TEXT")
        usd_ciks = {
            r[0] for r in dst.execute(
                "SELECT DISTINCT cik FROM financials WHERE item='revenue' AND unit='USD'"
            )
        }
        if not usd_ciks:
            dst.commit()
            return 0
        updated = 0
        for cik, unit in src.execute(
            "SELECT DISTINCT cik, unit FROM xbrl_facts "
            "WHERE taxonomy='us-gaap' AND tag='Assets' AND unit IS NOT NULL AND unit != 'USD'"
        ):
            if cik in usd_ciks:
                dst.execute("UPDATE companies SET converted_from=? WHERE cik=?", (unit, cik))
                updated += 1
        dst.commit()
        dst.execute("PRAGMA journal_mode=DELETE")
        if updated:
            say(f"  companies.converted_from populated for {updated} foreign-currency companies")
        return updated
    finally:
        dst.close()


def _verify_counts(src: sqlite3.Connection, dst_path: Path, expected: dict[str, int]) -> None:
    """Verify every table in `dst_path` has the exact same row count as `src`."""
    chk = sqlite3.connect(f"file:{dst_path.resolve().as_posix()}?mode=ro", uri=True)
    try:
        for tbl, copied in expected.items():
            dst_n = chk.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0]
            src_n = src.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0]
            if dst_n != copied or dst_n != src_n:
                raise RuntimeError(
                    f"Row count mismatch on {tbl}: source={src_n:,}, copied={copied:,}, dest={dst_n:,}"
                )
    finally:
        chk.close()


def split_database(db_path: Path | None = None, raw_path: Path | None = None,
                   keep_backup: bool = False, dry_run: bool = False,
                   force_space: bool = False, say=print) -> dict:
    """Split a monolithic `terminal.db` into compacted `terminal.db` + `raw_facts.db`."""
    main_p = Path(db_path) if db_path is not None else DB_PATH
    raw_p = Path(raw_path) if raw_path is not None else RAW_DB_PATH
    if not main_p.exists():
        raise FileNotFoundError(f"Database not found: {main_p}")

    db.close_read_conns()
    # Fold WAL into main file first when not doing a dry-run so size & reads are clean
    if not dry_run:
        chk_w = sqlite3.connect(main_p, timeout=60)
        try:
            chk_w.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            chk_w.close()

    src_size = main_p.stat().st_size
    free_bytes = shutil.disk_usage(main_p.parent).free
    src = sqlite3.connect(f"file:{main_p.resolve().as_posix()}?mode=ro", uri=True, timeout=60)
    try:
        if not db.has_raw_in_main(src):
            say(f"Already split: {main_p} does not contain raw SEC tables.")
            return dict(already_split=True, main_bytes=src_size,
                        raw_bytes=raw_p.stat().st_size if raw_p.exists() else 0)
        if raw_p.exists():
            raise RuntimeError(
                f"{raw_p} already exists while {main_p} still holds raw tables. "
                f"Move or remove {raw_p} first so nothing is overwritten."
            )

        objs = src.execute(
            "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL"
        ).fetchall()
        all_tables = [name for typ, name, _, _ in objs if typ == "table" and name not in SKIP_TABLES]
        raw_tables = [t for t in all_tables if t in RAW_SET]
        serving_tables = [t for t in all_tables if t not in RAW_SET]

        say(f"Source database : {main_p} ({src_size / 1e9:.2f} GB)")
        say(f"Free disk space : {free_bytes / 1e9:.2f} GB")
        say(f"Serving tables  : {len(serving_tables)}")
        say(f"Raw SEC tables  : {', '.join(raw_tables)}")
        if dry_run:
            return dict(dry_run=True, main_bytes=src_size, free_bytes=free_bytes,
                        serving_tables=serving_tables, raw_tables=raw_tables)

        needed = int(src_size * 1.05)
        if free_bytes < needed and not force_space:
            raise RuntimeError(
                f"Need ~{needed / 1e9:.2f} GB free space for safe split, only {free_bytes / 1e9:.2f} GB available "
                f"(pass --force-space only if you know the compacted output fits)."
            )

        serving_tmp = main_p.with_name(main_p.name + ".split.tmp")
        raw_tmp = raw_p.with_name(raw_p.name + ".split.tmp")
        t_start = time.time()
        try:
            say("\n[1/3] Copying hot serving tables -> " + serving_tmp.name)
            serving_counts = _copy_tables(src, serving_tmp, objs, serving_tables, say=say)
            _populate_converted_from(src, serving_tmp, say=say)
            _verify_counts(src, serving_tmp, serving_counts)
            say(f"  verified serving DB: {serving_tmp.stat().st_size / 1e9:.2f} GB")

            say("\n[2/3] Copying cold raw SEC tables -> " + raw_tmp.name)
            raw_counts = _copy_tables(src, raw_tmp, objs, raw_tables, say=say)
            _verify_counts(src, raw_tmp, raw_counts)
            say(f"  verified raw DB: {raw_tmp.stat().st_size / 1e9:.2f} GB")
        except Exception:
            serving_tmp.unlink(missing_ok=True)
            raw_tmp.unlink(missing_ok=True)
            raise
    finally:
        src.close()

    say("\n[3/3] Swapping files atomically...")
    db.close_read_conns()
    backup_p = main_p.with_name(main_p.name + ".pre-split")
    if backup_p.exists():
        backup_p.unlink()
    main_p.replace(backup_p)
    for ext in ("-wal", "-shm"):
        Path(str(main_p) + ext).unlink(missing_ok=True)
        Path(str(serving_tmp) + ext).unlink(missing_ok=True)
        Path(str(raw_tmp) + ext).unlink(missing_ok=True)
    serving_tmp.replace(main_p)
    raw_tmp.replace(raw_p)
    _drop_page_cache(raw_p)

    if not keep_backup:
        backup_p.unlink(missing_ok=True)

    new_main = main_p.stat().st_size
    new_raw = raw_p.stat().st_size
    say(f"\nDone in {time.time() - t_start:.1f}s:")
    say(f"  Before: {main_p.name} = {src_size / 1e9:.2f} GB")
    say(f"  After : {main_p.name} = {new_main / 1e9:.2f} GB, {raw_p.name} = {new_raw / 1e9:.2f} GB")
    if keep_backup:
        say(f"  Backup: {backup_p} kept (--keep-backup)")
    return dict(already_split=False, before_bytes=src_size, main_bytes=new_main, raw_bytes=new_raw,
                serving_counts=serving_counts, raw_counts=raw_counts)


def main(argv=None):
    p = argparse.ArgumentParser(description="Split terminal.db into hot serving DB + cold raw_facts.db")
    p.add_argument("--dry-run", action="store_true", help="Inspect tables and free space without writing")
    p.add_argument("--keep-backup", action="store_true", help="Keep terminal.db.pre-split after swap")
    p.add_argument("--force-space", action="store_true", help="Skip the 1.05x free-space safety check")
    args = p.parse_args(argv)
    split_database(keep_backup=args.keep_backup, dry_run=args.dry_run, force_space=args.force_space)


if __name__ == "__main__":
    main()
