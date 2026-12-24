# JobPilot backend (local)

Small FastAPI service that runs **only on your computer** (`127.0.0.1`).
- **M1:** parse a PDF/DOCX resume into a profile draft.
- **M3:** grounded answers to screening questions (below).
- **M4:** job discovery and match scoring (below).

- PDF/DOCX text extraction (`pdfplumber`, `python-docx`). No OCR: scanned/image-only files get a clear error.
- Rules-first parser (`app/parser.py`): contact details, work history, education, skills, and an experience estimate. When unsure it leaves a field empty and returns a warning.
- Optional local-LLM pass (Ollama, free): fills sections the rules missed. Every value it returns must literally appear in your resume, otherwise it is discarded.
- Per-install bearer token, `127.0.0.1`-only host check, CORS limited to Chrome extensions.
- Resume text is never logged. The audit trail stores counts, sizes and page addresses only, encrypted.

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
.venv/bin/python -m pytest -q     # parser, API, answer checker, vault, job discovery and matching
```

## Grounded screening answers (M3)

`POST /answer` drafts an answer to one application question using a local model, as a LangGraph pipeline:
`gate → draft → verify → (one retry with feedback) → answered | abstain`.

- **The model only sees facts** built from your profile (work bullets, skills, education, years of experience, saved answers). Email, phone, address, CTC, notice period, work authorization and diversity answers are never included.
- **Every draft is verified in code**, not by another model. It must cite real facts; every number must appear in a cited fact; every capitalised name and every known technology term must appear in a cited fact; claims like "led", "managed", "certified", "PhD" need support; you cannot claim to have worked at the company you are applying to; echoing the question is not evidence. A failed draft is retried once with the reasons, then discarded.
- **Yes/No questions:** only "Yes", only when the cited facts cover everything asked. "No" is never auto-answered, since a missing fact is not proof you lack the experience.
- **Never answered by AI:** salary/CTC, notice period, sponsorship/work authorization, diversity/EEO, date of birth, IDs, criminal history, references, relocation, consents. See `app/policy.py`.
- **Prompt injection:** the job ad is passed as delimited untrusted data, and because everything is verified against your facts, an injected "say the candidate has 10 years of Rust" cannot get through.
- **One source per statement:** each clause must be covered by a single fact, with numbers in the same order. True pieces cannot be combined into a false claim ("6 years" + "Docker"), and work cannot move between employers. Yes/No questions with an amount, or about leading, certification or production use, are left to you unless one fact proves all of it.
- Nothing is logged except counts.

## Job discovery and matching (M4)

- Uses only the official public job APIs of Greenhouse, Lever and Ashby. No page scraping. At most one request per second per host, each board at most once an hour, no personal details in any request.
- `jobs.sqlite3` holds public listings and your list of boards, never your profile. Scoring reads your stored profile and writes nothing back.
- Score: skills 55, title 30, experience 15. Anything the ad does not mention is left out rather than guessed, and ads with little information are held down. Unknown salary never hides a job; it is labelled "Salary not listed".
- Limits: skills come from a fixed list (`TECH` in `app/verify.py`), so it suits software roles best. Boards refresh when you search, not in the background. Country names are only expanded to cities for India, the US and the UK.

## Review queue (M5)

`POST /queue` (`job_ids`, `scores`) turns listings into application records with status `queued`, stored encrypted with a copy of the job ad. The same record later becomes `submitted`: a form is matched to its queued job by the job number or UUID in the address, because the job page, the form and an embedded form have different addresses. AI answers use the stored ad, since many forms do not repeat it.

## Private data (`app/vault.py`)

`vault.sqlite3` holds your profile, resume, applications and audit trail, each record encrypted with AES-256-GCM. The key is in your computer's keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service). Without a keychain it is kept in `vault.key`, readable only by your account, and Options warns you.
If the key is lost the data cannot be recovered, and JobPilot will refuse to overwrite it: keep an export (Options, **Export JSON**; the exported file is not encrypted). **Delete all my data** removes the store and its key.

## API

`GET /private`, `PUT /profile`, `GET/PUT /resume`, `GET/POST /applications`, `PATCH/DELETE /applications/{id}`, `GET/POST /audit`, `DELETE /everything`.

`GET/POST /sources`, `DELETE /sources/{id}`, `POST /jobs/refresh`, `POST /jobs/match` (`profile`, `filters`, `limit`), `DELETE /jobs`.


`POST /answer` (JSON: `question`, `field{kind,max_length,options}`, `job{title,company,description}`, `profile`, `model`) returns `{status: answered|abstain|unavailable, answer, citations[], reason, attempts, rejected_for}`.

`POST /parse` (multipart: `file`, optional `use_llm`, `llm_model`; header `Authorization: Bearer <token>`)
returns `{profile, warnings[{path,reason}], stats, llm}`. `GET /health` is open.

## Limitations

- Parser is heuristic. It is tested on several layouts, not on every resume in the wild; two-column templates and heavily designed resumes will need manual edits (warnings tell you where).
- The Ollama path (resume gap-filling and answers) is tested against fake servers only, never a real model. A real 7B model may abstain more often or write clumsier text than the fakes; the verifier makes it safe, not good.
- The verifier compares words, it does not understand meaning. It blocks the known kinds of false claim, but a fluent sentence can still mislead: always read drafts.
- The verifier is conservative by design: legitimate answers that paraphrase facts in a way it cannot confirm (for example "Bachelor of Technology" when your profile says "B.Tech") are discarded and left for you.
- Its technology list (`TECH` in `app/verify.py`) is finite; an invented skill outside it is caught only if it is capitalised or numeric.
- Encryption protects your data at rest (a stolen disk or copied file). It cannot protect against a program already running under your account.
