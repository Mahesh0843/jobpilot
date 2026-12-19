"""Local JobPilot API. Binds to 127.0.0.1, requires a per-install bearer token, never logs resume contents."""
from __future__ import annotations

import json
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware

from . import llm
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


def create_app(token: str | None = None) -> FastAPI:
    tok = token or load_token()
    app = FastAPI(title="JobPilot local API", docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization"],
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

    return app


app = None  # created lazily by `python -m app` / tests so importing never writes to disk
