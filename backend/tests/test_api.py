import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import llm, main
from tests.samples import RESUME_A, make_blank_pdf, make_docx, make_pdf

TOKEN = "test-token-123"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "HOME", tmp_path)
    monkeypatch.setattr(main, "TOKEN_FILE", tmp_path / "token")
    return TestClient(main.create_app(TOKEN))


def post(client, data: bytes, name="resume.pdf", token=TOKEN, **form):
    headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
    return client.post("/parse", files={"file": (name, data, "application/octet-stream")}, data=form, headers=headers)


def test_health_is_open_but_parse_needs_token(client):
    assert client.get("/health").json()["ok"] is True
    assert post(client, make_pdf(RESUME_A), token=None).status_code == 401
    assert post(client, make_pdf(RESUME_A), token="wrong").status_code == 401


def test_parse_pdf_and_docx(client):
    for name, data in (("r.pdf", make_pdf(RESUME_A)), ("r.docx", make_docx(RESUME_A))):
        r = post(client, data, name)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["profile"]["basics"]["email"] == "ravi.reddy@example.com"
        assert len(body["profile"]["work"]) == 2
        assert body["llm"]["used"] is False
        assert body["stats"]["chars"] > 100


def test_error_messages_are_clear(client):
    r = post(client, make_blank_pdf())
    assert r.status_code == 422 and "No readable text" in r.json()["detail"]
    r = post(client, b"hello world, not a resume")
    assert r.status_code == 415


def test_untrusted_host_is_rejected(client):
    r = client.get("/health", headers={"host": "evil.example.com"})
    assert r.status_code == 400


def test_audit_log_never_contains_resume_text(client, tmp_path):
    post(client, make_pdf(RESUME_A))
    trail = client.get("/audit", headers={"Authorization": f"Bearer {TOKEN}"}).json()
    log = json.dumps(trail)
    assert trail[0]["action"] == "parse" and trail[0]["detail"]["work"] == 2
    for secret in ("ravi.reddy@example.com", "Acme", "98765", "Spring Boot"):
        assert secret not in log


# ---------------------------------------------------------------- LLM path (fake Ollama server)
def fake_ollama(payload: dict) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/chat"
        body = json.loads(request.content)
        assert body["options"]["temperature"] == 0 and "format" in body
        return httpx.Response(200, json={"message": {"content": json.dumps(payload)}})

    return httpx.Client(transport=httpx.MockTransport(handler))


TEXT = "Jane Doe\nEXPERIENCE\nStaff Engineer at Initech 2019 - 2022\nBuilt Kafka pipelines\nSKILLS\nKafka, Go"


def test_grounding_drops_invented_values():
    raw = {
        "work": [
            {"company": "Initech", "position": "Staff Engineer", "start": "2019", "end": "2022", "highlights": ["Built Kafka pipelines", "Led a team of 50 engineers"]},
            {"company": "Google", "position": "VP of Everything", "start": "2010", "end": "2015", "highlights": []},
        ],
        "education": [{"institution": "Harvard University", "degree": "PhD", "area": "", "end_year": "2001", "score": ""}],
        "skills": ["Kafka", "Go", "Kubernetes", "Rust"],
    }
    clean, dropped = llm.ground(raw, TEXT)
    assert [w["name"] for w in clean["work"]] == ["Initech"]
    assert clean["work"][0]["summary"] == "Built Kafka pipelines"  # the invented highlight is gone
    assert clean["education"] == []
    assert clean["skills"] == ["Kafka", "Go"]
    assert {"company", "position", "institution"} <= set(dropped) or len(dropped) >= 3


def test_llm_fills_only_gaps_and_flags_them(client, monkeypatch):
    resume_text_pdf = make_pdf([("Jane Doe", ""), ("jane@example.com", ""), ("", ""), ("EXPERIENCE", ""), ("Worked on streaming systems for a fintech startup", ""), ("", ""), ("SKILLS", ""), ("Kafka, Go", "")])

    def fake(text, **kw):
        return {
            "work": [{"company": "fintech startup", "position": "streaming systems", "start": "", "end": "", "highlights": []}, {"company": "Made Up Corp", "position": "CEO", "start": "", "end": "", "highlights": []}],
            "education": [],
            "skills": ["Kafka", "Go", "Haskell"],
        }

    monkeypatch.setattr(llm, "ollama_structure", fake)
    r = post(client, resume_text_pdf, use_llm="true").json()
    assert r["llm"]["used"] is True
    assert r["llm"]["note"].endswith("not in your resume.")
    names = [w["name"] for w in r["profile"]["work"]]
    assert "Made Up Corp" not in names and "Haskell" not in [s["name"] for s in r["profile"]["skills"]]
    assert any(w["path"].startswith("work.") and "AI" in w["reason"] for w in r["warnings"])


def test_llm_down_degrades_gracefully(client, monkeypatch):
    def boom(*a, **k):
        raise llm.LLMError("Local LLM unavailable or returned invalid output (ConnectError)")

    monkeypatch.setattr(llm, "ollama_structure", boom)
    r = post(client, make_pdf(RESUME_A), use_llm="true")
    assert r.status_code == 200
    body = r.json()
    assert body["llm"]["used"] is False and "unavailable" in body["llm"]["note"]
    assert len(body["profile"]["work"]) == 2  # rules result is still returned


def test_ollama_client_request_and_bad_output():
    ok = llm.ollama_structure("x" * 50, client=fake_ollama({"work": [], "education": [], "skills": ["A"]}))
    assert ok["skills"] == ["A"]

    bad = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"message": {"content": "not json"}})))
    with pytest.raises(llm.LLMError):
        llm.ollama_structure("x", client=bad)
    down = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(500)))
    with pytest.raises(llm.LLMError):
        llm.ollama_structure("x", client=down)
