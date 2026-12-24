import base64
import threading

import keyring
import pytest
from fastapi.testclient import TestClient
from keyring.backend import KeyringBackend

from app import main
from app.vault import Vault, VaultError

SECRET = "ravi.reddy@example.com"


class FakeKeychain(KeyringBackend):
    priority = 1
    locked = False

    def __init__(self):
        self.d = {}

    def _check(self):
        if self.locked:
            raise keyring.errors.KeyringLocked("locked")

    def get_password(self, s, u):
        self._check()
        return self.d.get((s, u))

    def set_password(self, s, u, p):
        self._check()
        self.d[(s, u)] = p

    def delete_password(self, s, u):
        self._check()
        del self.d[(s, u)]


@pytest.fixture()
def keychain(monkeypatch):
    monkeypatch.delenv("JOBPILOT_KEY_STORE")
    old, k = keyring.get_keyring(), FakeKeychain()
    keyring.set_keyring(k)
    yield k
    keyring.set_keyring(old)


def disk(home):
    return b"".join(p.read_bytes() for p in home.rglob("*") if p.is_file())


def test_nothing_private_is_readable_on_disk(tmp_path, keychain):
    v = Vault(tmp_path)
    v.put("profile", {"email": SECRET})
    v.put("resume", {"name": "Ravi.pdf", "b64": base64.b64encode(b"my resume").decode()})
    a = v.record("https://jobs.example.com/1", "Engineer", "Initech", [{"label": "Salary", "value": "28 LPA", "source": "profile"}])
    v.audit("fill", {"green": 3}, "https://jobs.example.com/1")
    raw = disk(tmp_path)
    for s in (SECRET, "Ravi.pdf", base64.b64encode(b"my resume").decode(), "jobs.example.com", "Initech", "28 LPA", "green"):
        assert s.encode() not in raw
    again = Vault(tmp_path)  # a new process
    assert again.get("profile") == {"email": SECRET} and again.application(a["id"])["answers"][0]["value"] == "28 LPA"
    assert again.key_storage() == "keychain" and not (tmp_path / "vault.key").exists()
    assert next(iter(keychain.d.values())).encode() not in raw


def test_without_a_keychain_the_key_file_is_private_and_reported(tmp_path):
    v = Vault(tmp_path)
    v.put("profile", {"x": 1})
    assert v.key_storage() == "file" and (tmp_path / "vault.key").stat().st_mode & 0o077 == 0 and (tmp_path / "vault.sqlite3").stat().st_mode & 0o077 == 0


def test_locked_keychain_never_replaces_the_key(tmp_path, keychain):
    Vault(tmp_path).put("profile", {"email": SECRET})
    keychain.locked = True
    with pytest.raises(VaultError, match="locked"):
        Vault(tmp_path).put("profile", {})
    keychain.locked = False
    assert Vault(tmp_path).get("profile") == {"email": SECRET}


def test_lost_or_wrong_key_is_an_error_but_delete_still_works(tmp_path, keychain):
    Vault(tmp_path).put("profile", {"email": SECRET})
    k = next(iter(keychain.d))
    for bad in (None, base64.b64encode(b"0" * 32).decode()):
        keychain.d.clear() if bad is None else keychain.d.update({k: bad})
        with pytest.raises(VaultError, match="missing or has changed"):
            Vault(tmp_path).get("profile")
    v = Vault(tmp_path)
    v.wipe()
    assert v.get("profile") is None and len(keychain.d) == 1


def test_tampering_and_swapping_records_is_detected(tmp_path):
    from cryptography.exceptions import InvalidTag

    v = Vault(tmp_path)
    v.put("profile", {"a": 1})
    v.put("resume", {"b": 2})
    with v._db() as db:
        db.execute("UPDATE docs SET blob=(SELECT blob FROM docs WHERE name='resume') WHERE name='profile'")
    with pytest.raises(InvalidTag):
        v.get("profile")


def test_simultaneous_first_use_creates_one_key(tmp_path):
    v, errors = Vault(tmp_path), []

    def work(i):
        try:
            v.audit("x", {"i": i})
            v.record(f"https://e.com/{i}", "", "", [])
        except Exception as e:
            errors.append(e)

    ts = [threading.Thread(target=work, args=(i,)) for i in range(12)]
    [t.start() for t in ts], [t.join() for t in ts]
    assert not errors and len(v.audit_trail()) == 12 and len(v.applications()) == 12


def test_resubmitting_updates_one_record_and_later_applications_are_separate(tmp_path):
    v = Vault(tmp_path)
    a = v.record("https://e.com/1", "T", "C", [{"label": "Q", "value": "old", "source": "you"}])
    b = v.record("https://e.com/1", "T", "C", [{"label": "Q", "value": "new", "source": "you"}])
    assert a["id"] == b["id"] and [x["value"] for x in v.application(a["id"])["answers"]] == ["new"]
    v.update(a["id"], status="submitted")
    assert v.record("https://e.com/1", "T", "C", [])["id"] != a["id"]


def test_api(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "HOME", tmp_path)
    c, h = TestClient(main.create_app("tok")), {"Authorization": "Bearer tok"}
    for m, u in (("get", "/private"), ("put", "/profile"), ("get", "/resume"), ("put", "/resume"), ("get", "/applications"), ("post", "/applications"), ("patch", "/applications/x"),
                 ("delete", "/applications/x"), ("get", "/audit"), ("post", "/audit"), ("delete", "/everything")):
        assert getattr(c, m)(u).status_code == 401, u
    assert c.get("/private", headers=h).json() == {"profile": None, "resume_name": "", "key_storage": "file"}
    c.put("/profile", json={"profile": {"basics": {"email": SECRET}}}, headers=h)
    assert c.put("/resume", json={"name": "a.pdf", "b64": "!!!"}, headers=h).status_code == 422
    c.put("/resume", json={"name": "a.pdf", "b64": "aGk="}, headers=h)
    assert c.get("/private", headers=h).json()["resume_name"] == "a.pdf" and c.get("/resume", headers=h).json()["b64"] == "aGk="
    assert c.post("/applications", json={"url": "javascript:x"}, headers=h).status_code == 422
    i = c.post("/applications", json={"url": "https://e.com", "answers": [{"label": "Q", "value": "A", "source": "ai"}]}, headers=h).json()["id"]
    assert c.patch(f"/applications/{i}", json={"status": "nonsense"}, headers=h).status_code == 422
    assert c.patch(f"/applications/{i}", json={"status": "interview", "notes": "Tue"}, headers=h).json()["notes"] == "Tue"
    assert c.post("/audit", json={"action": "x", "detail": {"answer": "secret text"}}, headers=h).status_code == 422
    c.post("/sources", json={"board": "greenhouse:foo"}, headers=h)
    (tmp_path / "audit.jsonl").write_text("old")
    assert c.delete("/everything", headers=h).status_code == 200
    assert c.get("/private", headers=h).json()["profile"] is None and c.get("/applications", headers=h).json() == [] and c.get("/sources", headers=h).json() == []
    assert not (tmp_path / "audit.jsonl").exists() and SECRET.encode() not in disk(tmp_path)
