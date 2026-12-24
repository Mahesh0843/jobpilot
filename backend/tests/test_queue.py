import json
import time

import pytest
from fastapi.testclient import TestClient

from app import main
from app.jobstore import JobStore
from app.vault import Vault, same_job

UU = "34413f8d-26bf-4bbc-8ade-eb309a0e2245"
H = {"Authorization": "Bearer tok"}


@pytest.mark.parametrize("a,b,same", [
    ("https://job-boards.greenhouse.io/gitlab/jobs/8867649002", "https://boards.greenhouse.io/embed/job_app?for=gitlab&token=8867649002", True),
    ("https://stripe.com/jobs/search?gh_jid=8332467", "https://stripe.com/jobs/listing/x/8332467/apply", True),
    (f"https://jobs.lever.co/cred/{UU}/apply", f"https://jobs.lever.co/cred/{UU.upper()}/apply?lever-source=x", True),
    ("https://job-boards.greenhouse.io/gitlab/jobs/8867649002", "https://job-boards.greenhouse.io/gitlab/jobs/8867649003", False),
    ("https://a.co/jobs/88676490021", "https://a.co/jobs/8867649002", False),
    ("https://a.co/apply", "https://a.co/apply", True), ("https://a.co/apply", "https://a.co/apply2", False)])
def test_same_job(a, b, same):
    assert same_job(a, b) is same


@pytest.fixture()
def c(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "HOME", tmp_path)
    s = JobStore(tmp_path / "jobs.sqlite3")
    s.save_jobs(s.add_source("greenhouse", "foo"), [
        {"external_id": str(i), "title": t, "company": "Foo", "location": loc, "remote": False, "description": f"Ad number {i}: we use Docker", "posted_at": "",
         "url": f"https://job-boards.greenhouse.io/foo/jobs/{1000000 + i}", "apply_url": f"https://job-boards.greenhouse.io/foo/jobs/{1000000 + i}"}
        for i, t, loc in ((1, "Backend Engineer", "Pune"), (2, "Data Engineer", "Pune"), (3, "Backend Engineer", "Delhi"), (4, "Backend Engineer", "Pune"))], time.time())
    seen = []
    app = main.create_app("tok", chat_factory=lambda m: lambda msgs, schema: seen.append(msgs[-1]["content"]) or {"answerable": False, "answer": "", "citations": [], "reason": "x"})
    client = TestClient(app)
    client.ids = {j["external_id"]: j["id"] for j in s.jobs()}
    client.seen = seen
    client.put("/profile", json={"profile": {"skills": [{"name": "Docker"}]}}, headers=H)
    return client


def q(c, *ext):
    return c.post("/queue", json={"job_ids": [c.ids[str(e)] for e in ext], "scores": {c.ids[str(e)]: 70 + e for e in ext}}, headers=H).json()


def apps(c):
    return {a["url"][-1]: a for a in c.get("/applications", headers=H).json()}


def test_queue_never_holds_the_same_job_twice(c):
    assert c.post("/queue", json={"job_ids": [1]}).status_code == 401
    assert q(c, 1, 2) == {"added": 2, "already": []}
    r = q(c, 1, 3, 4)  # 3: same title elsewhere is a different job. 4: a repost of job 1
    assert r["added"] == 1 and [x["status"] for x in r["already"]] == ["queued", "queued"]
    assert apps(c)["1"]["score"] == 71 and "description" not in apps(c)["1"]


def test_one_record_from_queue_to_submitted(c):
    q(c, 1, 2)
    i = apps(c)["1"]["id"]
    form = "https://boards.greenhouse.io/embed/job_app?for=foo&token=1000001"
    r = c.post("/applications", json={"url": form, "title": "Job Application for ...", "company": "", "answers": [{"label": "Q", "value": "A"}]}, headers=H).json()
    a = apps(c)["1"]
    assert r["id"] == i == a["id"] and (a["status"], a["title"], a["company"]) == ("submit_clicked", "Backend Engineer", "Foo") and a["submitted_at"] and a["answers"]
    assert apps(c)["2"]["status"] == "queued"  # the other queued job is untouched
    c.patch(f"/applications/{i}", json={"status": "submitted"}, headers=H)
    assert q(c, 1)["already"][0]["status"] == "submitted"  # cannot apply twice by accident
    marks = {j["apply_url"][-1]: j["application"] for j in c.post("/jobs/match", json={}, headers=H).json()["jobs"]}
    assert marks == {"1": "submitted", "2": "queued", "3": "", "4": ""}


def test_skip_and_queue_again_keeps_one_record(c):
    q(c, 2)
    i = apps(c)["2"]["id"]
    c.patch(f"/applications/{i}", json={"status": "skipped"}, headers=H)
    assert q(c, 2) == {"added": 1, "already": []}
    assert apps(c)["2"]["id"] == i and apps(c)["2"]["status"] == "queued" and len(apps(c)) == 1


def test_ai_gets_the_full_ad_of_the_queued_job(c):
    q(c, 2)
    body = {"question": "Describe a project", "field": {"kind": "textarea"}, "job": {"description": "form page text"}}
    c.post("/answer", json={**body, "url": "https://job-boards.greenhouse.io/foo/jobs/1000002"}, headers=H)
    c.post("/answer", json={**body, "url": "https://job-boards.greenhouse.io/foo/jobs/9999999"}, headers=H)
    assert "Ad number 2" in c.seen[0] and "form page text" in c.seen[1] and "Ad number" not in c.seen[1]


def test_queue_is_encrypted(c, tmp_path):
    q(c, 1)
    raw = b"".join(p.read_bytes() for p in tmp_path.glob("vault*"))
    assert b"Backend Engineer" not in raw and b"Ad number" not in raw and "queued" not in json.dumps(c.get("/audit", headers=H).json()[0]["detail"])
    assert Vault(tmp_path).applications()[0]["description"].startswith("Ad number 1")
