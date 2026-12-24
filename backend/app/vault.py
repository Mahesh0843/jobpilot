"""Encrypted store for everything private: profile, resume, applications and the audit trail.

AES-256-GCM per record. The key lives in the operating system's keychain (macOS Keychain, Windows Credential
Manager, or a Linux Secret Service). If there is no keychain, it falls back to a key file only you can read, and says so.
Only ids and timestamps are stored in the clear.
"""
from __future__ import annotations

import base64
import json
import os
import re
import secrets
import sqlite3
import threading
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SERVICE = "jobpilot"
AUDIT_CAP = 5000
SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS docs(name TEXT PRIMARY KEY, blob BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS applications(id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, blob BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, blob BLOB NOT NULL);
"""
STATUSES = ("queued", "skipped", "submit_clicked", "submitted", "interview", "offer", "rejected", "withdrawn", "not_submitted")


_JOB_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<!\d)\d{6,}(?!\d)", re.I)


def same_job(a: str, b: str) -> bool:
    """The job page, the form and an embedded form have different addresses but carry the same job number or UUID."""
    return a == b or bool({x.lower() for x in _JOB_ID.findall(a)} & {x.lower() for x in _JOB_ID.findall(b)})


class VaultError(Exception):
    """Message is safe to show to the user."""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Vault:
    def __init__(self, home: Path):
        self.path, self.key_file, self.account = home / "vault.sqlite3", home / "vault.key", str(home.resolve())
        self._key: bytes | None = None
        self._lock = threading.RLock()

    # ------------------------------------------------------------------ key
    def _db(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA secure_delete=ON")  # overwrite deleted records instead of leaving them in the file
        return db

    def _read(self, where: str) -> bytes | None:
        try:
            if where == "keychain":
                import keyring

                raw = keyring.get_password(SERVICE, self.account)
            else:
                raw = self.key_file.read_text() if self.key_file.exists() else None
        except Exception as e:  # locked keychain, no backend, unreadable file
            raise VaultError(f"Your {'keychain is locked or unavailable' if where == 'keychain' else 'key file cannot be read'}, so your data stays encrypted. Unlock it and try again.") from e
        return base64.b64decode(raw) if raw else None

    def _create(self) -> tuple[str, bytes]:
        key = AESGCM.generate_key(256)
        raw = base64.b64encode(key).decode()
        if os.environ.get("JOBPILOT_KEY_STORE", "") != "file":
            try:
                import keyring

                keyring.set_password(SERVICE, self.account, raw)
                if keyring.get_password(SERVICE, self.account) == raw:
                    return "keychain", key
            except Exception:  # no keychain on this computer
                pass
        fd = os.open(self.key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(raw)
        return "file", key

    def _open(self) -> bytes:
        with self._lock:
            if self._key:
                return self._key
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with closing(self._db()) as db, db:
                db.executescript(SCHEMA)
                meta = {r["name"]: r["value"] for r in db.execute("SELECT * FROM meta")}
                if "key_storage" in meta:
                    # Data exists. Never make a new key here: that would silently strand everything encrypted with the old one.
                    key = self._read(meta["key_storage"])
                    try:
                        if key is None or self._decrypt(key, "check", base64.b64decode(meta["check"])) != "ok":
                            raise InvalidTag
                    except InvalidTag as e:
                        raise VaultError("The encryption key for your data is missing or has changed, so it cannot be read. Restore the key, or use 'Delete all my data' to start again.") from e
                else:
                    where, key = self._create()
                    db.execute("INSERT INTO meta VALUES('key_storage', ?)", (where,))
                    db.execute("INSERT INTO meta VALUES('check', ?)", (base64.b64encode(self._encrypt(key, "check", "ok")).decode(),))
            try:
                self.path.chmod(0o600)
            except OSError:
                pass
            self._key = key
            return key

    def key_storage(self) -> str:
        self._open()
        with closing(self._db()) as db:
            return db.execute("SELECT value FROM meta WHERE name='key_storage'").fetchone()[0]

    # The label is authenticated, so a record cannot be passed off as a different one.
    @staticmethod
    def _encrypt(key: bytes, label: str, value: object) -> bytes:
        nonce = secrets.token_bytes(12)
        return nonce + AESGCM(key).encrypt(nonce, json.dumps(value).encode(), label.encode())

    @staticmethod
    def _decrypt(key: bytes, label: str, blob: bytes) -> object:
        return json.loads(AESGCM(key).decrypt(blob[:12], blob[12:], label.encode()))

    # ------------------------------------------------------------------ profile and resume
    def put(self, name: str, value: object) -> None:
        key = self._open()
        with closing(self._db()) as db, db:
            db.execute("INSERT INTO docs VALUES(?,?) ON CONFLICT(name) DO UPDATE SET blob=excluded.blob", (name, self._encrypt(key, "docs:" + name, value)))

    def get(self, name: str) -> dict | None:
        key = self._open()
        with closing(self._db()) as db:
            r = db.execute("SELECT blob FROM docs WHERE name=?", (name,)).fetchone()
        return self._decrypt(key, "docs:" + name, r["blob"]) if r else None  # type: ignore[return-value]

    def drop(self, name: str) -> None:
        self._open()
        with closing(self._db()) as db, db:
            db.execute("DELETE FROM docs WHERE name=?", (name,))

    # ------------------------------------------------------------------ applications
    def _load(self, r: sqlite3.Row) -> dict:
        return {"id": r["id"], "created_at": r["created_at"], "updated_at": r["updated_at"], **self._decrypt(self._open(), "app:" + r["id"], r["blob"])}  # type: ignore[dict-item]

    def applications(self) -> list[dict]:
        self._open()
        with closing(self._db()) as db:
            rows = db.execute("SELECT * FROM applications ORDER BY created_at DESC, id").fetchall()
        return [self._load(r) for r in rows]

    def application(self, app_id: str) -> dict | None:
        self._open()
        with closing(self._db()) as db:
            r = db.execute("SELECT * FROM applications WHERE id=?", (app_id,)).fetchone()
        return self._load(r) if r else None

    def _write(self, app: dict) -> dict:
        body = {k: v for k, v in app.items() if k not in ("id", "created_at", "updated_at")}
        app = {**app, "updated_at": now()}
        with closing(self._db()) as db, db:
            db.execute("INSERT INTO applications VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, blob=excluded.blob",
                       (app["id"], app["created_at"], app["updated_at"], self._encrypt(self._open(), "app:" + app["id"], body)))
        return app

    def find(self, url: str, statuses: tuple[str, ...] = STATUSES) -> dict | None:
        return next((a for a in self.applications() if a["status"] in statuses and same_job(a["url"], url)), None)

    def record(self, url: str, title: str, company: str, answers: list[dict]) -> dict:
        """Submit was clicked. Completes the queued job if there is one; clicking again (after fixing an error) updates the same record."""
        with self._lock:
            self._open()
            old = self.find(url, ("queued", "skipped", "submit_clicked"))
            base = old or {"id": secrets.token_hex(8), "created_at": now(), "url": url, "title": title, "company": company, "notes": ""}
            return self._write({**base, "status": "submit_clicked", "submitted_at": now(), "answers": answers})

    def enqueue(self, jobs: list[dict]) -> dict:
        """Queue jobs, but never one you already queued or applied to. A skipped job can be queued again."""
        added, already = 0, []
        with self._lock:
            apps = self.applications()
            for j in jobs:
                same = next((a for a in apps if same_job(a["url"], j["url"])
                             or (a["title"].casefold(), a["company"].casefold()) == (j["title"].casefold(), j["company"].casefold()) and a.get("location", "") == j["location"]), None)
                if same and same["status"] != "skipped":
                    already.append({"title": j["title"], "company": j["company"], "status": same["status"]})
                    continue
                a = self._write({"id": secrets.token_hex(8), "created_at": now(), "notes": "", **(same or {}), **j, "status": "queued", "answers": []})
                apps = [a] + [x for x in apps if x["id"] != a["id"]]
                added += 1
        return {"added": added, "already": already}

    def update(self, app_id: str, **changes: object) -> dict | None:
        with self._lock:
            a = self.application(app_id)
            return self._write({**a, **changes}) if a else None

    def forget(self, app_id: str) -> bool:
        self._open()
        with closing(self._db()) as db, db:
            return db.execute("DELETE FROM applications WHERE id=?", (app_id,)).rowcount > 0

    # ------------------------------------------------------------------ audit trail
    def audit(self, action: str, detail: dict, url: str = "") -> None:
        key, ts = self._open(), now()
        with closing(self._db()) as db, db:
            db.execute("INSERT INTO audit(ts, blob) VALUES(?,?)", (ts, self._encrypt(key, "audit:" + ts, {"action": action, "url": url, "detail": detail})))
            db.execute("DELETE FROM audit WHERE id <= (SELECT max(id) FROM audit) - ?", (AUDIT_CAP,))

    def audit_trail(self, limit: int = 100) -> list[dict]:
        key = self._open()
        with closing(self._db()) as db:
            rows = db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [{"ts": r["ts"], **self._decrypt(key, "audit:" + r["ts"], r["blob"])} for r in rows]  # type: ignore[dict-item]

    # ------------------------------------------------------------------ delete everything
    def wipe(self) -> None:
        """Works even when the key is lost. Without the key, any copy of the old file is unreadable."""
        with self._lock:
            where = ""
            if self.path.exists():
                with closing(self._db()) as db:
                    try:
                        r = db.execute("SELECT value FROM meta WHERE name='key_storage'").fetchone()
                        where = r[0] if r else ""
                    except sqlite3.DatabaseError:
                        pass
            self._key = None
            for suffix in ("", "-journal", "-wal", "-shm"):
                Path(str(self.path) + suffix).unlink(missing_ok=True)
            self.key_file.unlink(missing_ok=True)
            if where == "keychain":
                try:
                    import keyring

                    keyring.delete_password(SERVICE, self.account)
                except Exception as e:
                    raise VaultError(f"Your data was deleted, but its (now useless) key is still in the keychain under '{SERVICE}'.") from e
