"""Optional LLM refinement through a *local* Ollama server (free, nothing leaves your machine).

Used only to recover resume sections the rules could not parse. Everything the model returns is
grounded: any string that does not literally appear in the resume text is dropped. The model can
fail or hallucinate without ever adding an invented company, school, or skill to the profile.
"""
from __future__ import annotations

import json
import re

import httpx

DEFAULT_URL = "http://127.0.0.1:11434"

SCHEMA = {
    "type": "object",
    "properties": {
        "work": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "company": {"type": "string"},
                    "position": {"type": "string"},
                    "start": {"type": "string"},
                    "end": {"type": "string"},
                    "highlights": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["company", "position", "start", "end", "highlights"],
            },
        },
        "education": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "institution": {"type": "string"},
                    "degree": {"type": "string"},
                    "area": {"type": "string"},
                    "end_year": {"type": "string"},
                    "score": {"type": "string"},
                },
                "required": ["institution", "degree", "area", "end_year", "score"],
            },
        },
        "skills": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["work", "education", "skills"],
}

SYSTEM = (
    "You extract structured data from a resume. Use ONLY text that appears in the resume. "
    "Copy names, titles, dates and skills exactly as written. If something is not present, use an empty "
    "string or empty list. Never infer, guess, or add anything that is not written in the resume."
)


class LLMError(Exception):
    pass


def ollama_structure(
    text: str,
    *,
    base_url: str = DEFAULT_URL,
    model: str = "qwen2.5:7b",
    client: httpx.Client | None = None,
    timeout: float = 180.0,
) -> dict:
    payload = {
        "model": model,
        "stream": False,
        "format": SCHEMA,
        "options": {"temperature": 0},
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": "Resume text:\n\n" + text[:20000]},
        ],
    }
    own = client is None
    c = client or httpx.Client(timeout=timeout)
    try:
        r = c.post(base_url.rstrip("/") + "/api/chat", json=payload)
        r.raise_for_status()
        content = r.json()["message"]["content"]
        data = json.loads(content)
    except (httpx.HTTPError, KeyError, ValueError) as e:
        raise LLMError(f"Local LLM unavailable or returned invalid output ({type(e).__name__})") from e
    finally:
        if own:
            c.close()
    if not isinstance(data, dict):
        raise LLMError("Local LLM returned an unexpected shape")
    return data


def _squash(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def grounded(value: str, text_squashed: str) -> bool:
    v = _squash(value)
    return bool(v) and v in text_squashed


def ground(data: dict, resume_text: str) -> tuple[dict, list[str]]:
    """Keep only values that literally occur in the resume. Returns (clean, dropped)."""
    ts = _squash(resume_text)
    dropped: list[str] = []

    def keep(v: object, what: str) -> str:
        s = v if isinstance(v, str) else ""
        if not s.strip():
            return ""
        if grounded(s, ts):
            return s.strip()
        dropped.append(what)
        return ""

    work = []
    for w in data.get("work") or []:
        if not isinstance(w, dict):
            continue
        company, position = keep(w.get("company"), "company"), keep(w.get("position"), "position")
        if not (company or position):
            continue
        hl = [h.strip() for h in (w.get("highlights") or []) if isinstance(h, str) and grounded(h, ts)]
        work.append({"name": company, "position": position, "startDate": keep(w.get("start"), "start"), "endDate": keep(w.get("end"), "end"), "summary": "\n".join(hl)[:1500]})

    edu = []
    for e in data.get("education") or []:
        if not isinstance(e, dict):
            continue
        inst, deg = keep(e.get("institution"), "institution"), keep(e.get("degree"), "degree")
        if not (inst or deg):
            continue
        edu.append({"institution": inst, "studyType": deg, "area": keep(e.get("area"), "area"), "endDate": keep(e.get("end_year"), "end_year"), "score": keep(e.get("score"), "score")})

    skills = []
    seen: set[str] = set()
    for s in data.get("skills") or []:
        if isinstance(s, str) and grounded(s, ts) and s.lower() not in seen:
            seen.add(s.lower())
            skills.append(s.strip())
        elif isinstance(s, str) and s.strip():
            dropped.append("skill")
    return {"work": work, "education": edu, "skills": skills}, dropped


def merge(result: dict, clean: dict) -> list[str]:
    """Fill gaps only: LLM entries replace a section only if the rules found fewer entries. Returns notes."""
    p = result["profile"]
    notes: list[str] = []
    rule_work = [w for w in p["work"] if w["name"] or w["position"]]
    if len(clean["work"]) > len(rule_work):
        p["work"] = clean["work"]
        result["warnings"] = [w for w in result["warnings"] if not w["path"].startswith("work")]
        for i in range(len(clean["work"])):
            result["warnings"].append({"path": f"work.{i}", "reason": "Filled by the local AI model. Please check it"})
        notes.append("work")
    if len(clean["education"]) > len(p["education"]):
        p["education"] = clean["education"]
        result["warnings"] = [w for w in result["warnings"] if not w["path"].startswith("education")]
        for i in range(len(clean["education"])):
            result["warnings"].append({"path": f"education.{i}", "reason": "Filled by the local AI model. Please check it"})
        notes.append("education")
    have = {s["name"].lower() for s in p["skills"]}
    added = [s for s in clean["skills"] if s.lower() not in have]
    if added:
        p["skills"] += [{"name": s} for s in added]
        notes.append("skills")
    return notes


def ollama_chat_json(
    messages: list[dict],
    schema: dict,
    *,
    base_url: str = DEFAULT_URL,
    model: str = "qwen2.5:7b",
    client: httpx.Client | None = None,
    timeout: float = 180.0,
    temperature: float = 0.0,
) -> dict:
    """One local chat call that must return JSON matching `schema`. Raises LLMError on any failure."""
    payload = {"model": model, "stream": False, "format": schema, "options": {"temperature": temperature}, "messages": messages}
    own = client is None
    c = client or httpx.Client(timeout=timeout)
    try:
        r = c.post(base_url.rstrip("/") + "/api/chat", json=payload)
        r.raise_for_status()
        data = json.loads(r.json()["message"]["content"])
    except (httpx.HTTPError, KeyError, ValueError) as e:
        raise LLMError(f"Local AI unavailable or returned invalid output ({type(e).__name__})") from e
    finally:
        if own:
            c.close()
    if not isinstance(data, dict):
        raise LLMError("Local AI returned an unexpected shape")
    return data
