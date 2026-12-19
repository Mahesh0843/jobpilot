# JobPilot backend (local)

Small FastAPI service that runs **only on your computer** (`127.0.0.1`). Milestone M1: parse a PDF/DOCX resume into a profile draft.

- PDF/DOCX text extraction (`pdfplumber`, `python-docx`). No OCR: scanned/image-only files get a clear error.
- Rules-first parser (`app/parser.py`): contact details, work history, education, skills, and an experience estimate. When unsure it leaves a field empty and returns a warning.
- Optional local-LLM pass (Ollama, free): fills sections the rules missed. Every value it returns must literally appear in your resume, otherwise it is discarded.
- Per-install bearer token, `127.0.0.1`-only host check, CORS limited to Chrome extensions.
- Resume text is never logged. The audit log (`~/.jobpilot/audit.jsonl`) stores counts and sizes only.

## Run

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m app
```

It prints a **token**. Paste it into the extension's Options page (also saved in `~/.jobpilot/token`).
Change the port with `JOBPILOT_PORT`, the data folder with `JOBPILOT_HOME`.

## Optional: local AI model

Install [Ollama](https://ollama.com), then `ollama pull qwen2.5:7b` (about 5 GB; needs roughly 8 GB free RAM). Tick "Also use a local AI model" in Options.
The model is only asked to fill gaps; the rules result is always returned if Ollama is off or fails.

## Test

```bash
.venv/bin/python -m pytest -q     # 55 tests: parser layouts, API auth/errors, LLM grounding
```

## API

`POST /parse` (multipart: `file`, optional `use_llm`, `llm_model`; header `Authorization: Bearer <token>`)
returns `{profile, warnings[{path,reason}], stats, llm}`. `GET /health` is open.

## Limitations

- Parser is heuristic. It is tested on several layouts, not on every resume in the wild; two-column templates and heavily designed resumes will need manual edits (warnings tell you where).
- The Ollama path is tested against a fake server only, not a real model yet.
- Profile storage is still in the browser, unencrypted (planned).
