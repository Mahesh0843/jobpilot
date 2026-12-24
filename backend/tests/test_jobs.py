import json
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import discovery, main
from app.discovery import SourceError, parse_source, refresh, strip_html
from app.jobstore import JobStore
from app.match import filter_reason, job_terms, location_ok, rank, score, years_required

GH = {"jobs": [{"id": 11, "title": "Backend Engineer", "company_name": "Foo", "location": {"name": "Bengaluru, India"}, "absolute_url": "https://job-boards.greenhouse.io/foo/jobs/11",
                "first_published": "2026-12-01T00:00:00Z", "content": "&lt;p&gt;Java &amp;amp; Spring Boot&lt;/p&gt;&lt;li&gt;5+ years of experience&lt;/li&gt;"},
               {"id": 12, "title": "Bad link", "location": None, "absolute_url": "javascript:alert(1)", "content": None}]}
LV = [{"id": "a-1", "text": "SDE", "createdAt": 1795675777902, "country": "IN", "workplaceType": "remote", "hostedUrl": "https://jobs.lever.co/bar/a-1", "applyUrl": "https://jobs.lever.co/bar/a-1/apply",
       "categories": {"location": "Pune", "allLocations": ["Pune", "Delhi"]}, "descriptionPlain": "Python", "lists": [{"text": "Need", "content": "<li>Docker</li>"}], "salaryRange": {"min": 10, "max": 20, "currency": "INR", "interval": "per-year-salary"}}]
AB = {"jobs": [{"id": "z", "title": "ML Engineer", "location": "London, UK", "secondaryLocations": [{"location": "Remote"}], "isRemote": True, "isListed": True, "jobUrl": "https://jobs.ashbyhq.com/baz/z", "applyUrl": "https://jobs.ashbyhq.com/baz/z/application",
                "descriptionPlain": "PyTorch", "address": {"postalAddress": {"addressCountry": "United Kingdom"}},
                "compensation": {"summaryComponents": [{"compensationType": "Salary", "interval": "1 YEAR", "currencyCode": "GBP", "minValue": 1, "maxValue": 2}]}},
               {"id": "hidden", "title": "x", "isListed": False, "jobUrl": "https://jobs.ashbyhq.com/baz/h"}]}
PROFILE = {"skills": [{"name": n} for n in ["Java", "Python", "Spring Boot", "Docker"]], "work": [{"position": "Backend Engineer", "summary": "Kafka pipelines"}], "extensions": {"yearsExperience": "4"}}


def job(**kw):
    j = {"id": 1, "title": "Backend Engineer", "company": "Foo", "location": "Bengaluru, India", "remote": False, "description": "", "url": "https://x.co"}
    j.update(kw)
    j["terms"] = job_terms(j["title"] + "\n" + j["description"])
    return j


def api(calls=None, override=None):
    def h(req):
        if calls is not None:
            calls.append(req)
        if override:
            return override(req)
        return httpx.Response(200, json={"boards-api.greenhouse.io": GH, "api.lever.co": LV, "api.ashbyhq.com": AB}[req.url.host])
    return httpx.Client(transport=httpx.MockTransport(h))


@pytest.fixture()
def store(tmp_path):
    return JobStore(tmp_path / "j.sqlite3")


class TestSources:
    @pytest.mark.parametrize("text,want", [
        ("https://job-boards.greenhouse.io/gitlab", ("greenhouse", "gitlab")), ("https://boards.greenhouse.io/figma/jobs/5802?gh_jid=1", ("greenhouse", "figma")),
        ("https://boards.greenhouse.io/embed/job_board?for=acme", ("greenhouse", "acme")), ("jobs.lever.co/cred/abc/apply", ("lever", "cred")),
        ("https://jobs.ashbyhq.com/ramp", ("ashby", "ramp")), ("Lever: cred", ("lever", "cred")), ("https://boards-api.greenhouse.io/v1/boards/stripe/jobs", ("greenhouse", "stripe"))])
    def test_links(self, text, want):
        assert parse_source(text) == want

    @pytest.mark.parametrize("text", ["https://www.linkedin.com/jobs/view/1", "https://www.naukri.com/x", "https://in.indeed.com/x"])
    def test_sites_that_forbid_automation_are_refused(self, text):
        with pytest.raises(SourceError, match="does not allow automated access"):
            parse_source(text)

    @pytest.mark.parametrize("text", ["https://evil.com/greenhouse.io/x", "https://greenhouse.io.evil.com/x", "greenhouse:../../etc", "greenhouse:a/b?x", "https://jobs.lever.co/", "hello"])
    def test_anything_else_is_refused(self, text):
        with pytest.raises(SourceError):
            parse_source(text)


class TestRefresh:
    def add_all(self, store):
        for s in (("greenhouse", "foo"), ("lever", "bar"), ("ashby", "baz")):
            store.add_source(*s)

    def test_all_three_apis_are_normalised(self, store):
        self.add_all(store)
        assert {r["status"] for r in refresh(store, client=api(), delay=0)} == {"ok"}
        by = {j["ats"]: j for j in store.jobs()}
        assert len(by) == 3 and len(store.jobs()) == 3  # unlisted jobs and non-https links are dropped
        assert by["greenhouse"]["description"] == "Java & Spring Boot\n- 5+ years of experience" and "spring boot" in by["greenhouse"]["terms"]
        assert by["lever"]["location"] == "Pune; Delhi" and by["lever"]["salary_max"] == 20 and {"docker", "python"} <= set(by["lever"]["terms"])
        assert by["ashby"]["currency"] == "GBP" and by["ashby"]["remote"] is True

    def test_requests_carry_no_personal_details_and_boards_are_not_hammered(self, store):
        self.add_all(store)
        calls = []
        refresh(store, client=api(calls), delay=0)
        assert len(calls) == 3
        assert all(r["status"] == "fresh" for r in refresh(store, client=api(calls), delay=0)) and len(calls) == 3
        assert "personal job search tool" in discovery.USER_AGENT and "@" not in discovery.USER_AGENT

    def test_same_host_is_rate_limited(self, store):
        store.add_source("lever", "a"), store.add_source("lever", "b")
        t = time.time()
        refresh(store, client=api(), delay=0.3)
        assert time.time() - t >= 0.3

    def test_closed_jobs_disappear_and_known_jobs_keep_their_date(self, store):
        store.add_source("greenhouse", "foo")
        refresh(store, client=api(), now=10_000, delay=0)
        more = {"jobs": [GH["jobs"][0], {**GH["jobs"][0], "id": 99}]}
        r = refresh(store, client=api(override=lambda q: httpx.Response(200, json=more)), now=20_000, delay=0)[0]
        assert (r["found"], r["new"], r["closed"]) == (2, 1, 0)
        assert sorted(j["first_seen"] for j in store.jobs()) == [10_000, 20_000]
        r = refresh(store, client=api(override=lambda q: httpx.Response(200, json={"jobs": []})), now=30_000, delay=0)[0]
        assert r["closed"] == 2 and store.jobs() == []

    @pytest.mark.parametrize("resp", [httpx.Response(404), httpx.Response(500), httpx.Response(200, text="<html>"), httpx.Response(200, json=[1]), httpx.Response(302, headers={"location": "http://127.0.0.1/"})])
    def test_failures_keep_the_jobs_we_have(self, store, resp):
        store.add_source("greenhouse", "foo")
        refresh(store, client=api(), now=10_000, delay=0)
        r = refresh(store, client=api(override=lambda q: resp), now=20_000, delay=0)[0]
        assert r["status"] == "error" and r["error"] and len(store.jobs()) == 1
        assert store.sources()[0]["error"]


class TestText:
    def test_terms_ignore_everyday_words(self):
        assert job_terms("You will excel at your work, express ideas, go to market, spark joy and enjoy the rest of the week.") == []
        assert job_terms("We Go to market fast. React quickly.".replace("React", "react")) == []

    def test_terms_and_aliases(self):
        assert {"go", "kubernetes", "postgresql", "node.js", "c++", "rest"} <= set(job_terms("Go, K8s, Postgres, NodeJS, C++ and REST APIs"))
        assert "java" not in job_terms("JavaScript only")

    @pytest.mark.parametrize("t,n", [("5+ years of experience", 5), ("3-5 years experience in Java", 3), ("Experience: 8 to 10 yrs", 8), ("Founded 10 years ago", None), ("4 years of experience. 2 years experience with AWS", 2), ("401k after 1 year", None)])
    def test_years(self, t, n):
        assert years_required(t) == n

    def test_strip_html_drops_scripts(self):
        assert strip_html("<p>a</p><script>x()</script>b") == "a\n b"


class TestFilters:
    @pytest.mark.parametrize("loc,remote,country,ok", [
        ("Bangalore, India", False, "", True), ("Bengaluru", False, "", True), ("Remote, India", True, "", True), ("Remote", True, "", True), ("Remote, APAC", True, "", True),
        ("Remote, Netherlands", True, "", False), ("Remote in Europe", True, "", False), ("Indiana, US", False, "", False), ("Indianapolis", False, "", False), ("multiple", False, "IN", True), ("London", False, "", False)])
    def test_location_india(self, loc, remote, country, ok):
        assert location_ok(job(location=loc, remote=remote, country=country), ["India"], True) is ok

    def test_city_and_remote_off(self):
        assert location_ok(job(location="Bangalore, India"), ["Bengaluru"], True)
        assert not location_ok(job(location="Pune, India"), ["Bengaluru"], True)
        assert not location_ok(job(location="Remote", remote=True), ["India"], False)

    def test_each_filter(self):
        j = job(description="Java role with on-call", salary_max=20, currency="INR")
        assert filter_reason(j, {}) is None
        assert "excluded" in filter_reason(j, {"excluded_companies": ["foo"]})
        assert "Title" in filter_reason(j, {"roles": ["data scientist"]}) and filter_reason(j, {"roles": ["engineer backend"]}) is None
        assert "on-call" in filter_reason(j, {"exclude_keywords": ["on-call"]})
        assert "keywords" in filter_reason(j, {"include_keywords": ["Rust"]})
        assert "Salary" in filter_reason(j, {"salary_min": 30, "currency": "INR"})

    def test_unknown_or_other_currency_salary_never_hides_a_job(self):
        assert filter_reason(job(), {"salary_min": 30, "currency": "INR"}) is None
        assert filter_reason(job(salary_max=1, currency="USD"), {"salary_min": 30, "currency": "INR"}) is None


class TestScore:
    def test_better_fit_scores_higher_with_reasons(self):
        good = score(job(description="Java, Spring Boot, Docker, Kafka. 3+ years of experience"), PROFILE, {})
        bad = score(job(title="iOS Engineer", description="Swift, Flutter, Kotlin. 10+ years of experience"), PROFILE, {})
        assert good["score"] == 100 and bad["score"] < 30
        assert "kafka" in good["matched"]  # proven in a job description, not only in the skills list
        assert set(bad["missing"]) == {"ios", "swift", "flutter", "kotlin"}
        assert any("asks for 10+ years, you have 4" in r for r in bad["reasons"])

    def test_an_empty_ad_cannot_rank_first(self):
        assert score(job(), PROFILE, {})["score"] <= 50

    def test_company_name_is_not_a_missing_skill(self):
        assert "gitlab" not in score(job(company="GitLab", description="GitLab uses Java and Docker"), PROFILE, {})["missing"]

    def test_empty_profile_and_rank_summary(self):
        assert score(job(description="Java, Docker"), {}, {})["score"] == 0
        r = rank([job(id=1), job(id=2, location="Paris"), job(id=3, description="Java and Docker")], PROFILE, {"locations": ["India"]}, 1)
        assert (r["matching"], r["total"], r["hidden"], len(r["jobs"]), r["jobs"][0]["id"]) == (2, 3, {"Location": 1}, 1, 3)
        assert "description" not in r["jobs"][0]


def test_api(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "HOME", tmp_path)
    c = TestClient(main.create_app("tok"))
    h = {"Authorization": "Bearer tok"}
    for m, u in (("get", "/sources"), ("post", "/jobs/refresh"), ("post", "/jobs/match"), ("delete", "/jobs"), ("delete", "/sources/1")):
        assert getattr(c, m)(u).status_code == 401
    assert c.post("/sources", json={"board": "https://linkedin.com/jobs"}, headers=h).status_code == 422
    sid = c.post("/sources", json={"board": "greenhouse:foo"}, headers=h).json()["id"]
    assert c.post("/sources", json={"board": "greenhouse:foo"}, headers=h).json()["id"] == sid
    real = discovery.refresh
    monkeypatch.setattr(discovery, "refresh", lambda s: real(s, client=api(), delay=0))
    assert c.post("/jobs/refresh", headers=h).json()[0]["new"] == 1
    r = c.post("/jobs/match", json={"profile": {**PROFILE, "basics": {"email": "me@secret.com"}}, "filters": {"locations": ["India"]}}, headers=h).json()
    assert r["jobs"][0]["title"] == "Backend Engineer"
    # nothing personal is written to disk by matching
    disk = b"".join(p.read_bytes() for p in tmp_path.iterdir())
    assert b"me@secret.com" not in disk and b"Kafka pipelines" not in disk
    assert c.delete(f"/sources/{sid}", headers=h).status_code == 200 and c.delete(f"/sources/{sid}", headers=h).status_code == 404
    assert c.post("/jobs/match", json={"profile": {}}, headers=h).json()["total"] == 0
    assert json.loads((tmp_path / "audit.jsonl").read_text().splitlines()[-1])["action"] == "jobs_refresh"
