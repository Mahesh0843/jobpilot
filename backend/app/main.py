"""Local JobPilot API. Binds to 127.0.0.1, requires a per-install bearer token, never logs resume contents."""
from __future__ import annotations

import base64
import binascii
import os
import secrets
from pathlib import Path
from typing import Callable, Literal

from cryptography.exceptions import InvalidTag
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from . import discovery, llm
from .answer import answer_question
from .jobstore import JobStore
from .match import rank
from .extract import MAX_BYTES, ExtractError, extract
from .parser import parse_resume
from .vault import STATUSES, Vault, VaultError, same_job

HOME = Path(os.environ.get("JOBPILOT_HOME", Path.home() / ".jobpilot"))
TOKEN_FILE = HOME / "token"


def load_token() -> str:
    HOME.mkdir(parents=True, exist_ok=True)
    try:
        HOME.chmod(0o700)
    except OSError:
        pass
    if TOKEN_FILE.exists():
        return TOKEN_FILE.read_text().strip()
    tok = secrets.token_urlsafe(32)
    TOKEN_FILE.write_text(tok)
    try:
        TOKEN_FILE.chmod(0o600)
    except OSError:
        pass
    return tok


class FieldIn(BaseModel):
    kind: Literal["text", "textarea", "select", "radio"]
    max_length: int | None = Field(default=None, ge=1)
    options: list[str] = Field(default_factory=list, max_length=40)

    @field_validator("options")
    @classmethod
    def _short_options(cls, v: list[str]) -> list[str]:
        return [o[:120] for o in v]


class JobIn(BaseModel):
    title: str = Field(default="", max_length=300)
    company: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=60000)


class AnswerIn(BaseModel):
    question: str = Field(min_length=3, max_length=800)
    field: FieldIn
    job: JobIn = Field(default_factory=JobIn)
    profile: dict | None = None  # default: the stored profile
    model: str = Field(default="qwen2.5:7b", max_length=80)
    url: str = Field(default="", max_length=2000)  # the form's address: finds the queued job, whose ad is complete


Words = list[str]


class FiltersIn(BaseModel):
    roles: Words = Field(default_factory=list, max_length=30)
    locations: Words = Field(default_factory=list, max_length=30)
    remote: bool = True
    include_keywords: Words = Field(default_factory=list, max_length=50)
    exclude_keywords: Words = Field(default_factory=list, max_length=50)
    excluded_companies: Words = Field(default_factory=list, max_length=200)
    salary_min: float | None = Field(default=None, ge=0)
    currency: str = Field(default="", max_length=3)


class MatchIn(BaseModel):
    profile: dict | None = None  # default: the stored profile
    filters: FiltersIn = Field(default_factory=FiltersIn)
    limit: int = Field(default=100, ge=1, le=500)


class SourceIn(BaseModel):
    board: str = Field(min_length=3, max_length=500)


class ProfileIn(BaseModel):
    profile: dict


class ResumeIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    type: str = Field(default="application/pdf", max_length=120)
    b64: str = Field(min_length=1, max_length=MAX_BYTES * 4 // 3 + 8)


class AnswerRecord(BaseModel):
    label: str = Field(max_length=1000)
    value: str = Field(max_length=20000)
    source: Literal["profile", "saved", "ai", "you"] = "you"


class ApplicationIn(BaseModel):
    url: str = Field(max_length=2000, pattern=r"^https?://")
    title: str = Field(default="", max_length=300)
    company: str = Field(default="", max_length=200)
    answers: list[AnswerRecord] = Field(default_factory=list, max_length=300)


class QueueIn(BaseModel):
    job_ids: list[int] = Field(min_length=1, max_length=50)
    scores: dict[int, int] = Field(default_factory=dict, max_length=50)


class ApplicationPatch(BaseModel):
    status: Literal[STATUSES] | None = None  # type: ignore[valid-type]
    notes: str | None = Field(default=None, max_length=5000)


class AuditIn(BaseModel):
    action: str = Field(max_length=60)
    url: str = Field(default="", max_length=2000)
    detail: dict[str, int] = Field(default_factory=dict, max_length=20)  # counts only, never text


ChatFactory = Callable[[str], Callable[[list[dict], dict], dict]]


def default_chat(model: str):
    base = os.environ.get("OLLAMA_URL", llm.DEFAULT_URL)
    return lambda messages, schema: llm.ollama_chat_json(messages, schema, base_url=base, model=model)


def create_app(token: str | None = None, chat_factory: ChatFactory | None = None) -> FastAPI:
    tok = token or load_token()
    app = FastAPI(title="JobPilot local API", docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

    vault = Vault(HOME)

    def audit(action: str, **detail: object) -> None:
        """Counts and sizes only; never resume text, questions, answers or personal values."""
        vault.audit(action, detail)

    @app.exception_handler(VaultError)
    def vault_error(_: Request, e: VaultError) -> JSONResponse:
        return JSONResponse({"detail": str(e)}, status_code=503)

    @app.exception_handler(InvalidTag)
    def damaged(_: Request, e: InvalidTag) -> JSONResponse:
        return JSONResponse({"detail": "A stored record is damaged and cannot be decrypted."}, status_code=503)

    def stored_profile(given: dict | None) -> dict:
        p = given if given is not None else vault.get("profile")
        if p is None:
            raise HTTPException(409, "No profile saved yet. Fill it in on the Options page.")
        return p

    def auth(authorization: str = Header(default="")) -> None:
        sent = authorization.removeprefix("Bearer ").strip()
        if not secrets.compare_digest(sent, tok):
            raise HTTPException(401, "Missing or wrong token. Copy it from ~/.jobpilot/token")

    @app.get("/health")
    def health() -> dict:
        return {"ok": True, "version": "0.1.0"}

    @app.post("/parse", dependencies=[Depends(auth)])
    async def parse(
        file: UploadFile = File(...),
        use_llm: bool = Form(False),
        llm_model: str = Form("qwen2.5:7b"),
    ) -> dict:
        data = await file.read(MAX_BYTES + 1)
        try:
            ex = extract(data)
        except ExtractError as e:
            audit("parse_failed", bytes=len(data), status=e.status)
            raise HTTPException(e.status, str(e)) from e

        result = parse_resume(ex.text, ex.links)
        llm_used, llm_note, llm_filled = False, "", []
        if use_llm:
            try:
                raw = llm.ollama_structure(ex.text, model=llm_model, base_url=os.environ.get("OLLAMA_URL", llm.DEFAULT_URL))
                clean, dropped = llm.ground(raw, ex.text)
                llm_filled = llm.merge(result, clean)
                llm_used = True
                if dropped:
                    llm_note = f"{len(dropped)} AI-suggested values were discarded because they are not in your resume."
            except llm.LLMError as e:
                llm_note = str(e)

        p = result["profile"]
        audit(
            "parse",
            kind=ex.kind,
            bytes=len(data),
            chars=len(ex.text),
            work=len(p["work"]),
            education=len(p["education"]),
            skills=len(p["skills"]),
            llm=llm_used,
        )
        return {
            **result,
            "stats": {"kind": ex.kind, "chars": len(ex.text), "pages": ex.pages},
            "llm": {"requested": use_llm, "used": llm_used, "filled": llm_filled, "note": llm_note},
        }

    @app.post("/answer", dependencies=[Depends(auth)])
    def answer(req: AnswerIn) -> dict:
        chat = (chat_factory or default_chat)(req.model)
        queued = vault.find(req.url) if req.url else None  # many forms do not repeat the job ad
        if queued and queued.get("description"):
            req.job = JobIn(title=queued["title"][:300], company=queued["company"][:200], description=queued["description"])
        result = answer_question(
            question=req.question,
            field_kind=req.field.kind,
            options=req.field.options,
            max_chars=req.field.max_length,
            profile=stored_profile(req.profile),
            company=req.job.company,
            title=req.job.title,
            description=req.job.description,
            chat=chat,
        )
        # Counts only: never the question, the answer, or any profile value.
        audit("answer", status=result["status"], kind=req.field.kind, attempts=result["attempts"], cited=len(result["citations"]))
        return result

    store = JobStore(HOME / "jobs.sqlite3")

    @app.get("/sources", dependencies=[Depends(auth)])
    def sources() -> list[dict]:
        return store.sources()

    @app.post("/sources", dependencies=[Depends(auth)])
    def add_source(req: SourceIn) -> dict:
        try:
            ats, token = discovery.parse_source(req.board)
        except discovery.SourceError as e:
            raise HTTPException(422, str(e)) from e
        return {"id": store.add_source(ats, token), "ats": ats, "token": token}

    @app.delete("/sources/{source_id}", dependencies=[Depends(auth)])
    def remove_source(source_id: int) -> dict:
        if not store.remove_source(source_id):
            raise HTTPException(404, "No such job board")
        return {"ok": True}

    @app.post("/jobs/refresh", dependencies=[Depends(auth)])
    def refresh_jobs() -> list[dict]:
        try:
            res = discovery.refresh(store)
        except discovery.SourceError as e:
            raise HTTPException(409, str(e)) from e
        audit("jobs_refresh", boards=len(res), polled=sum(r["status"] == "ok" for r in res), errors=sum(r["status"] == "error" for r in res))
        return res

    @app.post("/jobs/match", dependencies=[Depends(auth)])
    def match_jobs(req: MatchIn) -> dict:
        res = rank(store.jobs(), stored_profile(req.profile), req.filters.model_dump(), req.limit)
        apps = vault.applications()
        for j in res["jobs"]:
            j["application"] = next((a["status"] for a in apps if same_job(a["url"], j["apply_url"] or j["url"])), "")
        return res

    @app.post("/queue", dependencies=[Depends(auth)])
    def enqueue(req: QueueIn) -> dict:
        jobs = [{"url": j["apply_url"] or j["url"], "title": j["title"], "company": j["company"], "location": j["location"], "score": req.scores.get(j["id"], 0),
                 "description": j["description"][:12000]} for j in store.some(req.job_ids)]
        res = vault.enqueue(jobs)
        audit("queued", added=res["added"], already=len(res["already"]))
        return res

    @app.delete("/jobs", dependencies=[Depends(auth)])
    def wipe_jobs() -> dict:
        store.wipe()
        return {"ok": True}

    # ------------------------------------------------------------------ private data (encrypted, see vault.py)
    @app.get("/private", dependencies=[Depends(auth)])
    def private() -> dict:
        r = vault.get("resume")
        return {"profile": vault.get("profile"), "resume_name": r["name"] if r else "", "key_storage": vault.key_storage()}

    @app.put("/profile", dependencies=[Depends(auth)])
    def put_profile(req: ProfileIn) -> dict:
        vault.put("profile", req.profile)
        audit("profile_saved")
        return {"ok": True}

    @app.get("/resume", dependencies=[Depends(auth)])
    def get_resume() -> dict:
        r = vault.get("resume")
        if not r:
            raise HTTPException(404, "No resume stored")
        return r

    @app.put("/resume", dependencies=[Depends(auth)])
    def put_resume(req: ResumeIn) -> dict:
        try:
            size = len(base64.b64decode(req.b64, validate=True))
        except binascii.Error as e:
            raise HTTPException(422, "The resume file is damaged") from e
        if size > MAX_BYTES:
            raise HTTPException(413, "Resume must be under 10 MB")
        vault.put("resume", req.model_dump())
        audit("resume_saved", bytes=size)
        return {"ok": True}

    @app.get("/applications", dependencies=[Depends(auth)])
    def applications() -> list[dict]:
        return [{k: v for k, v in a.items() if k != "description"} for a in vault.applications()]

    @app.post("/applications", dependencies=[Depends(auth)])
    def add_application(req: ApplicationIn) -> dict:
        a = vault.record(req.url, req.title, req.company, [x.model_dump() for x in req.answers])
        audit("application_recorded", answers=len(req.answers))
        return {"id": a["id"], "status": a["status"]}

    @app.patch("/applications/{app_id}", dependencies=[Depends(auth)])
    def change_application(app_id: str, req: ApplicationPatch) -> dict:
        a = vault.update(app_id, **req.model_dump(exclude_none=True))
        if not a:
            raise HTTPException(404, "No such application")
        audit("application_" + (req.status or "note"))
        return {k: v for k, v in a.items() if k != "description"}

    @app.delete("/applications/{app_id}", dependencies=[Depends(auth)])
    def delete_application(app_id: str) -> dict:
        if not vault.forget(app_id):
            raise HTTPException(404, "No such application")
        audit("application_deleted")
        return {"ok": True}

    @app.get("/audit", dependencies=[Depends(auth)])
    def audit_trail(limit: int = 100) -> list[dict]:
        return vault.audit_trail(max(1, min(limit, 1000)))

    @app.post("/audit", dependencies=[Depends(auth)])
    def add_audit(req: AuditIn) -> dict:
        vault.audit(req.action, req.detail, req.url)
        return {"ok": True}

    @app.delete("/everything", dependencies=[Depends(auth)])
    def delete_everything() -> dict:
        """'Delete all my data': private store, its key, job boards and the old log. The access token stays, it is not personal."""
        store.wipe()
        (HOME / "audit.jsonl").unlink(missing_ok=True)  # written by versions before the encrypted trail
        vault.wipe()
        return {"ok": True}

    return app


app = None  # created lazily by `python -m app` / tests so importing never writes to disk
