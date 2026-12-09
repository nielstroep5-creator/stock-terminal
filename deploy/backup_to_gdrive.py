"""Online SQLite backup of Stock Terminal data to Google Drive via rclone.

Safe to run while the Stock Terminal server is live: opens terminal.db, users.db, and each user's
personal.db read-only (or uses SQLite's online backup API) so WAL transactions finish cleanly
without locking or corrupting live databases.

Backup modes (--mode):
  personal  Personal pf_* tables + settings.json + cloud users.db (minus active sessions) + all
            data/users/<id>/{personal.db, settings.json, trading212.enc.json} (~2-10 MB).
  slim      All standardized company tables + personal/user data, omitting raw SEC tables
            xbrl_facts/segment_facts/parsed_filings (~350 MB). Ready to restore directly on a VM.
  full      Entire terminal.db + raw_facts.db + personal/user data (~1.7 GB).

Optional chunked AES-256-GCM encryption (--encrypt or STOCKTERMINAL_BACKUP_ENCRYPT=1):
  Encrypts the archive before upload (1 MB chunks, ~20 MB RAM even for multi-GB archives) using
  STOCKTERMINAL_BACKUP_KEY (falling back to STOCKTERMINAL_SECRET_KEY). Never back up
  /etc/stockterminal.env to the same remote.

Examples:
    python deploy/backup_to_gdrive.py --mode personal --encrypt --remote gdrive:StockTerminal/backups/weekly --keep 12
    python deploy/backup_to_gdrive.py --mode slim --encrypt --remote gdrive:StockTerminal/backups/monthly --keep 6
    python deploy/backup_to_gdrive.py --decrypt backup.tar.gz.enc --out backup.tar.gz
"""
import argparse
import datetime as dt
import os
import shutil
import sqlite3
import struct
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

SUFFIX = ".tar.gz"
ENC_SUFFIX = ".tar.gz.enc"
ENC_MAGIC = b"STBK1"
ENC_CHUNK = 1024 * 1024  # 1 MiB streaming chunks (low RAM on 2 GB VMs)
RAW_TABLES = ("xbrl_facts", "segment_facts", "parsed_filings", "news_cache", "holders_cache")
SKIP_TABLES = ("sqlite_sequence", "sqlite_stat1", "sqlite_stat4", "slim_companies")
PERSONAL_PREFIX = "pf_"
USER_FILES = ("settings.json", "trading212.enc.json")


def _derive_backup_key(secret: str, salt: bytes) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    if not secret or not secret.strip():
        raise ValueError("Backup encryption key is empty (set STOCKTERMINAL_BACKUP_KEY or STOCKTERMINAL_SECRET_KEY).")
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        info=b"stockterminal-backup-v1",
    ).derive(secret.strip().encode("utf-8"))


def encrypt_file(src_path: Path, dst_path: Path, secret: str) -> Path:
    """Stream-encrypt a backup archive with chunked AES-256-GCM (low RAM, authenticated per chunk)."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    salt = os.urandom(16)
    base_nonce = os.urandom(8)
    aes = AESGCM(_derive_backup_key(secret, salt))
    tmp = dst_path.with_suffix(dst_path.suffix + ".tmp")
    try:
        with src_path.open("rb") as fin, tmp.open("wb") as fout:
            fout.write(ENC_MAGIC + salt + base_nonce)
            idx = 0
            while True:
                chunk = fin.read(ENC_CHUNK)
                if not chunk:
                    break
                nonce = base_nonce + struct.pack(">I", idx)
                aad = struct.pack(">I", idx)
                ct = aes.encrypt(nonce, chunk, aad)
                fout.write(struct.pack(">I", len(ct)))
                fout.write(ct)
                idx += 1
            # Authenticated EOF sentinel (prevents truncation attacks)
            eof_nonce = base_nonce + struct.pack(">I", idx)
            eof_ct = aes.encrypt(eof_nonce, b"", b"EOF" + struct.pack(">I", idx))
            fout.write(struct.pack(">I", 0))
            fout.write(struct.pack(">I", len(eof_ct)))
            fout.write(eof_ct)
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(dst_path)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    return dst_path


def decrypt_file(src_path: Path, dst_path: Path, secret: str) -> Path:
    """Decrypt a chunked AES-256-GCM archive created by `encrypt_file`."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    tmp = dst_path.with_suffix(dst_path.suffix + ".tmp")
    try:
        with src_path.open("rb") as fin, tmp.open("wb") as fout:
            header = fin.read(len(ENC_MAGIC) + 16 + 8)
            if len(header) != len(ENC_MAGIC) + 24 or not header.startswith(ENC_MAGIC):
                raise ValueError("Not a valid Stock Terminal encrypted backup file.")
            salt = header[len(ENC_MAGIC):len(ENC_MAGIC) + 16]
            base_nonce = header[len(ENC_MAGIC) + 16:]
            aes = AESGCM(_derive_backup_key(secret, salt))
            idx = 0
            while True:
                raw_len = fin.read(4)
                if len(raw_len) != 4:
                    raise ValueError("Encrypted backup is truncated.")
                clen = struct.unpack(">I", raw_len)[0]
                if clen == 0:
                    eof_len_raw = fin.read(4)
                    if len(eof_len_raw) != 4:
                        raise ValueError("Encrypted backup EOF sentinel missing.")
                    eof_len = struct.unpack(">I", eof_len_raw)[0]
                    eof_ct = fin.read(eof_len)
                    aes.decrypt(base_nonce + struct.pack(">I", idx), eof_ct, b"EOF" + struct.pack(">I", idx))
                    break
                ct = fin.read(clen)
                if len(ct) != clen:
                    raise ValueError("Encrypted backup chunk is truncated.")
                plain = aes.decrypt(base_nonce + struct.pack(">I", idx), ct, struct.pack(">I", idx))
                fout.write(plain)
                idx += 1
        tmp.replace(dst_path)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    return dst_path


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


def _copy_users_db(src_path: Path, dst_path: Path) -> None:
    """Online SQLite backup of users.db with ephemeral session/OAuth tables scrubbed."""
    src = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True, timeout=60)
    dst = sqlite3.connect(dst_path)
    try:
        src.backup(dst, pages=2000)
        tables = {r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for ephemeral in ("sessions", "oauth_states"):
            if ephemeral in tables:
                dst.execute(f"DELETE FROM {ephemeral}")
        dst.commit()
        dst.execute("VACUUM")
    finally:
        dst.close()
        src.close()


def _copy_sqlite_online(src_path: Path, dst_path: Path) -> None:
    """Online SQLite backup of a live WAL database (e.g. users/<id>/personal.db)."""
    src = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True, timeout=60)
    dst = sqlite3.connect(dst_path)
    try:
        src.backup(dst, pages=2000)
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


def snapshot(data_dir: Path, out_archive: Path, mode: str = "full", encrypt_key: str | None = None) -> Path:
    """Create a compressed tar.gz (or AES-256-GCM `.tar.gz.enc` when `encrypt_key` is provided)
    containing terminal.db (full, slim, or personal-only), settings.json, cloud users.db (without
    sessions/oauth_states), and all per-user folders under data/users/<id>/."""
    if mode not in ("full", "slim", "personal"):
        raise ValueError(f"Unsupported backup mode: {mode!r}")
    db_path = data_dir / "terminal.db"
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found: {db_path}")

    out_archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="st-backup-") as tmp:
        tmp_p = Path(tmp)
        tmp_db = tmp_p / ("personal.db" if mode == "personal" else "terminal.db")
        _copy_selected_tables(db_path, tmp_db, mode)

        raw_src = data_dir / "raw_facts.db"
        tmp_raw = None
        if mode == "full" and raw_src.exists():
            tmp_raw = tmp_p / "raw_facts.db"
            _copy_selected_tables(raw_src, tmp_raw, "full")
            _drop_page_cache(raw_src)

        tmp_users_db = None
        users_db_src = data_dir / "users.db"
        if users_db_src.exists():
            tmp_users_db = tmp_p / "users.db"
            _copy_users_db(users_db_src, tmp_users_db)

        user_items: list[tuple[Path, str]] = []
        users_dir = data_dir / "users"
        if users_dir.is_dir():
            for udir in sorted(users_dir.iterdir()):
                if not udir.is_dir():
                    continue
                uid = udir.name
                pdb = udir / "personal.db"
                if pdb.exists():
                    dst_pdb = tmp_p / "users" / uid / "personal.db"
                    dst_pdb.parent.mkdir(parents=True, exist_ok=True)
                    _copy_sqlite_online(pdb, dst_pdb)
                    user_items.append((dst_pdb, f"users/{uid}/personal.db"))
                for fname in USER_FILES:
                    fp = udir / fname
                    if fp.is_file():
                        user_items.append((fp, f"users/{uid}/{fname}"))

        tar_target = tmp_p / "payload.tar.gz" if encrypt_key else out_archive.with_suffix(".tmp")
        with tarfile.open(tar_target, "w:gz", compresslevel=6) as tar:
            tar.add(tmp_db, arcname=tmp_db.name)
            if tmp_raw is not None:
                tar.add(tmp_raw, arcname="raw_facts.db")
            if tmp_users_db is not None:
                tar.add(tmp_users_db, arcname="users.db")
            settings_path = data_dir / "settings.json"
            if settings_path.exists():
                tar.add(settings_path, arcname="settings.json")
            for src_f, arcname in user_items:
                tar.add(src_f, arcname=arcname)

        if encrypt_key:
            encrypt_file(tar_target, out_archive, encrypt_key)
        else:
            tar_target.replace(out_archive)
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
    names = sorted(
        n.strip()
        for n in ls.stdout.splitlines()
        if n.strip().startswith(prefix) and (n.strip().endswith(SUFFIX) or n.strip().endswith(ENC_SUFFIX))
    )
    for old in names[:-keep]:
        print(f"Pruning old remote backup: {old}")
        subprocess.run([rclone, "deletefile", f"{remote.rstrip('/')}/{old}"], check=True)


def _env_encrypt_flag() -> bool:
    return (os.environ.get("STOCKTERMINAL_BACKUP_ENCRYPT") or "").strip().lower() in ("1", "true", "yes", "on")


def _resolve_encrypt_key() -> str:
    return (os.environ.get("STOCKTERMINAL_BACKUP_KEY") or os.environ.get("STOCKTERMINAL_SECRET_KEY") or "").strip()


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up Stock Terminal databases and user folders to Google Drive.")
    parser.add_argument("--mode", choices=("full", "slim", "personal"), default="full",
                        help="Backup scope: personal (~2-10 MB), slim (~350 MB), or full (~1.7 GB)")
    parser.add_argument("--data-dir", default=os.environ.get("STOCKTERMINAL_DATA", "data"),
                        help="Path to the Stock Terminal data folder (default: $STOCKTERMINAL_DATA or ./data)")
    parser.add_argument("--remote", default=os.environ.get("STOCKTERMINAL_BACKUP_REMOTE", "gdrive:StockTerminal/backups"),
                        help="rclone destination folder (default: gdrive:StockTerminal/backups)")
    parser.add_argument("--keep", type=int, default=8, help="Number of newest remote backups to keep (default: 8)")
    parser.add_argument("--encrypt", action="store_true",
                        help="Encrypt archive with AES-256-GCM (STOCKTERMINAL_BACKUP_KEY or STOCKTERMINAL_SECRET_KEY)")
    parser.add_argument("--decrypt", default="", help="Decrypt an existing .tar.gz.enc backup file to --out")
    parser.add_argument("--local-only", action="store_true", help="Write the backup archive locally without uploading")
    parser.add_argument("--out", default="", help="Local directory (or target file for --decrypt)")
    args = parser.parse_args()

    if args.decrypt:
        key = _resolve_encrypt_key()
        if not key:
            print("Set STOCKTERMINAL_BACKUP_KEY or STOCKTERMINAL_SECRET_KEY to decrypt.", file=sys.stderr)
            return 1
        src = Path(args.decrypt).resolve()
        dst = Path(args.out).resolve() if args.out else src.with_suffix("")
        decrypt_file(src, dst, key)
        print(f"Decrypted backup -> {dst} ({dst.stat().st_size / 1e6:,.1f} MB)")
        return 0

    encrypt = args.encrypt or _env_encrypt_flag()
    encrypt_key = _resolve_encrypt_key() if encrypt else None
    if encrypt and not encrypt_key:
        print("Encryption requested, but neither STOCKTERMINAL_BACKUP_KEY nor STOCKTERMINAL_SECRET_KEY is set.",
              file=sys.stderr)
        return 1

    data_dir = Path(args.data_dir).resolve()
    prefix = f"stock-terminal-{args.mode}-"
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d_%H%M")
    filename = f"{prefix}{stamp}{ENC_SUFFIX if encrypt else SUFFIX}"

    if args.local_only or args.out:
        out_dir = Path(args.out or ".").resolve()
        archive = snapshot(data_dir, out_dir / filename, mode=args.mode, encrypt_key=encrypt_key)
        print(f"Created {args.mode}{' encrypted' if encrypt else ''} backup: {archive} ({archive.stat().st_size / 1e6:,.1f} MB)")
        if not args.local_only:
            upload_and_prune(archive, args.remote, args.keep, prefix)
            print(f"Uploaded to {args.remote}")
        return 0

    with tempfile.TemporaryDirectory(prefix="st-backup-out-") as tmp:
        archive = snapshot(data_dir, Path(tmp) / filename, mode=args.mode, encrypt_key=encrypt_key)
        print(f"Created {args.mode}{' encrypted' if encrypt else ''} backup: {archive.name} ({archive.stat().st_size / 1e6:,.1f} MB)")
        upload_and_prune(archive, args.remote, args.keep, prefix)
        print(f"Uploaded to {args.remote} (keeping newest {args.keep})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
