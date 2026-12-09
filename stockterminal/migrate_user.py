"""Migrate an existing single-user data folder into an isolated cloud user folder.

Usage:
    python -m stockterminal.migrate_user --email you@example.com --admin

What it copies (non-destructive; leaves source files untouched):
  1. Creates or links the user account in `data/users.db` (automatically linked when you sign in with Google).
  2. Copies the 11 personal `pf_*` tables from `data/terminal.db` into `data/users/<user_id>/personal.db`.
  3. Copies `data/settings.json` (minus local-only server settings) into `data/users/<user_id>/settings.json`.
  4. Encrypts `data/trading212.json` (if present) into `data/users/<user_id>/trading212.enc.json` using
     `STOCKTERMINAL_SECRET_KEY` (AES-256-GCM).
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from pathlib import Path

from . import auth, config, db, settings

_SKIP_SETTINGS = {"sec_email", "server_url", "daily_update", "earnings_watch", "update_check"}


def migrate(
    email: str,
    name: str = "",
    admin: bool = False,
    source_db: Path | None = None,
    source_settings: Path | None = None,
    source_t212: Path | None = None,
    users_db: Path | None = None,
    users_dir: Path | None = None,
    overwrite: bool = False,
    skip_t212: bool = False,
) -> dict:
    """Copy personal tables, settings, and encrypted Trading 212 credentials into a cloud user's folder."""
    user = auth.ensure_user(
        email=email,
        name=name,
        role="admin" if admin else None,
        path=users_db,
    )
    uid = user["id"]
    base_dir = Path(users_dir) if users_dir is not None else auth.USERS_DIR
    udir = config.user_dir(uid, base=base_dir)
    udir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(udir, 0o700)
    except OSError:
        pass

    src_db = Path(source_db) if source_db is not None else config.DB_PATH
    src_settings = Path(source_settings) if source_settings is not None else settings.PATH
    src_t212 = Path(source_t212) if source_t212 is not None else (config.DATA_DIR / "trading212.json")

    counts: dict[str, int] = {}
    if src_db.exists():
        dst = db.user_conn(uid, users_dir=base_dir, market_path=src_db)
        try:
            src = sqlite3.connect(f"file:{src_db.resolve().as_posix()}?mode=ro", uri=True, timeout=30)
            try:
                src_tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                # Copy pf_watchlists before pf_watch so foreign keys are satisfied.
                for table in db.PERSONAL_TABLES:
                    if table not in src_tables:
                        counts[table] = 0
                        continue
                    src_cols = [r[1] for r in src.execute(f"PRAGMA table_info({table})")]
                    dst_cols = [r[1] for r in dst.execute(f"PRAGMA main.table_info({table})")]
                    cols = [c for c in src_cols if c in dst_cols]
                    if not cols:
                        counts[table] = 0
                        continue
                    rows = src.execute(f"SELECT {', '.join(cols)} FROM {table}").fetchall()
                    if overwrite:
                        dst.execute(f"DELETE FROM main.{table}")
                    if rows:
                        ph = ",".join("?" * len(cols))
                        dst.executemany(
                            f"INSERT OR REPLACE INTO main.{table} ({', '.join(cols)}) VALUES ({ph})",
                            rows,
                        )
                    counts[table] = len(rows)
                dst.commit()
            finally:
                src.close()
        finally:
            dst.close()

    settings_copied = False
    dst_settings = udir / "settings.json"
    if src_settings.exists() and (overwrite or not dst_settings.exists()):
        try:
            raw = json.loads(src_settings.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raw = {}
        if isinstance(raw, dict):
            cleaned = {k: v for k, v in raw.items() if k in settings.DEFAULTS and k not in _SKIP_SETTINGS}
            tmp = dst_settings.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps(cleaned, indent=2), encoding="utf-8")
            tmp.replace(dst_settings)
            settings_copied = True

    t212_migrated = False
    dst_t212 = udir / "trading212.enc.json"
    if not skip_t212 and src_t212.exists() and (overwrite or not dst_t212.exists()):
        raw_t212 = json.loads(src_t212.read_text(encoding="utf-8"))
        if isinstance(raw_t212, dict) and raw_t212.get("key"):
            enc = auth.encrypt_json(raw_t212, aad=f"t212:{uid}", purpose="t212")
            tmp = dst_t212.with_suffix(f".{os.getpid()}.tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(json.dumps(enc, indent=2))
            except Exception:
                tmp.unlink(missing_ok=True)
                raise
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            tmp.replace(dst_t212)
            t212_migrated = True

    return {
        "user": user,
        "user_dir": str(udir),
        "tables": counts,
        "settings_copied": settings_copied,
        "t212_migrated": t212_migrated,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Migrate existing local/server personal data into a cloud user folder.")
    ap.add_argument("--email", required=True, help="Google account email address for this user.")
    ap.add_argument("--name", default="", help="Optional display name.")
    ap.add_argument("--admin", action="store_true", help="Grant admin role to this account.")
    ap.add_argument("--overwrite", action="store_true", help="Replace existing target personal tables/files.")
    ap.add_argument("--skip-t212", action="store_true", help="Skip migrating Trading 212 credentials.")
    args = ap.parse_args(argv)
    try:
        res = migrate(
            email=args.email,
            name=args.name,
            admin=args.admin,
            overwrite=args.overwrite,
            skip_t212=args.skip_t212,
        )
    except Exception as e:  # noqa: BLE001
        print(f"Migration failed: {e}", file=sys.stderr)
        return 1

    u = res["user"]
    total_rows = sum(res["tables"].values())
    print(f"Migrated user {u['id']} ({u['role']}) -> {res['user_dir']}")
    print(f"  personal tables: {total_rows} rows across {sum(1 for v in res['tables'].values() if v)} non-empty tables")
    print(f"  settings.json:   {'copied' if res['settings_copied'] else 'skipped'}")
    print(f"  Trading 212:     {'encrypted -> trading212.enc.json' if res['t212_migrated'] else 'skipped'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
