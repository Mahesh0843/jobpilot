"""Local JobPilot API. Binds to 127.0.0.1, requires a per-install bearer token, never logs resume contents."""
from __future__ import annotations

import json
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Literal

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, field_validator

from . import discovery, llm
from .answer import answer_question
from .jobstore import JobStore
from .match import rank
from .extract import MAX_BYTES, ExtractError, extract
from .parser import parse_resume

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


def audit(action: str, **detail: object) -> None:
    """Append-only audit trail. Counts and sizes only; never resume text or personal values."""
    HOME.mkdir(parents=True, exist_ok=True)
    with (HOME / "audit.jsonl").open("a") as f:
        f.write(json.dumps({"ts": datetime.now(timezone.utc).isoformat(), "action": action, **detail}) + "\n")


class FieldIn(BaseModel):
    kind: Literal["text", "textarea", "select", "radio"]
    max_length: int | None = Field(default=None, ge=1, le=10000)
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
    profile: dict
    model: str = Field(default="qwen2.5:7b", max_length=80)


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
    profile: dict
    filters: FiltersIn = Field(default_factory=FiltersIn)
    limit: int = Field(default=100, ge=1, le=500)


class SourceIn(BaseModel):
    board: str = Field(min_length=3, max_length=500)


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
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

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
        result = answer_question(
            question=req.question,
            field_kind=req.field.kind,
            options=req.field.options,
            max_chars=req.field.max_length,
            profile=req.profile,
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
        return rank(store.jobs(), req.profile, req.filters.model_dump(), req.limit)

    @app.delete("/jobs", dependencies=[Depends(auth)])
    def wipe_jobs() -> dict:
        store.wipe()
        return {"ok": True}

    return app


app = None  # created lazily by `python -m app` / tests so importing never writes to disk
