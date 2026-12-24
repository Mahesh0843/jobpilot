"""SQLite store for job boards and their public listings. Holds no personal data: profile and filters live in the browser."""
from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from .match import job_terms

SCHEMA = """
CREATE TABLE IF NOT EXISTS sources(
  id INTEGER PRIMARY KEY, ats TEXT NOT NULL, token TEXT NOT NULL, polled_at REAL, error TEXT NOT NULL DEFAULT '', UNIQUE(ats, token));
CREATE TABLE IF NOT EXISTS jobs(
  id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE, external_id TEXT NOT NULL,
  first_seen REAL NOT NULL, title TEXT NOT NULL, company TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source_id, external_id));
"""


class JobStore:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._db()) as db:
            db.executescript(SCHEMA)

    def _db(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def sources(self) -> list[dict]:
        with closing(self._db()) as db:
            q = "SELECT s.*, (SELECT count(*) FROM jobs j WHERE j.source_id=s.id) AS jobs FROM sources s ORDER BY s.token"
            return [dict(r) for r in db.execute(q)]

    def add_source(self, ats: str, token: str) -> int:
        with closing(self._db()) as db, db:
            db.execute("INSERT OR IGNORE INTO sources(ats, token) VALUES(?,?)", (ats, token))
            return db.execute("SELECT id FROM sources WHERE ats=? AND token=?", (ats, token)).fetchone()["id"]

    def remove_source(self, source_id: int) -> bool:
        with closing(self._db()) as db, db:
            return db.execute("DELETE FROM sources WHERE id=?", (source_id,)).rowcount > 0

    def mark_error(self, source_id: int, error: str) -> None:
        with closing(self._db()) as db, db:
            db.execute("UPDATE sources SET error=? WHERE id=?", (error[:300], source_id))

    def save_jobs(self, source_id: int, jobs: list[dict], now: float) -> dict:
        """Replace a board's listings: closed jobs disappear, known jobs keep their first_seen date."""
        with closing(self._db()) as db, db:
            known = {r["external_id"] for r in db.execute("SELECT external_id FROM jobs WHERE source_id=?", (source_id,))}
            seen = set()
            for j in jobs:
                seen.add(j["external_id"])
                j = {**j, "description": j["description"][:30000]}
                j["terms"] = job_terms(j["title"] + "\n" + j["description"])
                db.execute(
                    "INSERT INTO jobs(source_id, external_id, first_seen, title, company, data) VALUES(?,?,?,?,?,?) "
                    "ON CONFLICT(source_id, external_id) DO UPDATE SET title=excluded.title, company=excluded.company, data=excluded.data",
                    (source_id, j["external_id"], now, j["title"], j["company"], json.dumps(j)),
                )
            gone = known - seen
            db.executemany("DELETE FROM jobs WHERE source_id=? AND external_id=?", [(source_id, g) for g in gone])
            db.execute("UPDATE sources SET polled_at=?, error='' WHERE id=?", (now, source_id))
        return {"found": len(seen), "new": len(seen - known), "closed": len(gone)}

    def jobs(self) -> list[dict]:
        with closing(self._db()) as db:
            rows = db.execute("SELECT j.id, j.first_seen, j.data, s.ats FROM jobs j JOIN sources s ON s.id=j.source_id").fetchall()
        return [{**json.loads(r["data"]), "id": r["id"], "first_seen": r["first_seen"], "ats": r["ats"]} for r in rows]

    def some(self, ids: list[int]) -> list[dict]:
        want = {i: n for n, i in enumerate(ids)}
        return sorted((j for j in self.jobs() if j["id"] in want), key=lambda j: want[j["id"]])

    def wipe(self) -> None:
        with closing(self._db()) as db, db:
            db.execute("DELETE FROM sources")
