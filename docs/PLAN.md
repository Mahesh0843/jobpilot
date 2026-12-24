# JobPilot — Phase 1 Plan (Autofill + Assisted Auto-Apply)

Status: **DRAFT for approval** · Date: 2026-12-02 · Scope: single user (you), local-first, free tiers + ~$5–10/month LLM

## Status and what changed (updated 2026-12-24)

Sections 0 to 11 are the original plan. Where they differ from this section, this section is right.

| Milestone | State |
|---|---|
| M1 resume parser and profile editor | Done, with encryption |
| M2 autofill | Done. Checked on live Greenhouse forms; Lever and Ashby on fixtures only |
| M3 screening answers | Done for questions, tested with fake models only. Cover letters and bullet suggestions are not built |
| M4 discovery and matching | Done |
| Application record | Done early (part of M6), because M5 needs it |
| M5 review queue | Done |
| M6 tracker and reminders, M7 Workday | Next |

**Architecture as built**
- **Backend owns all private data:** `vault.sqlite3` (profile, resume, applications, audit trail), AES-256-GCM per record, key in the system keychain. Public job listings are in a separate, unencrypted `jobs.sqlite3`.
- **Background worker** keeps the profile in memory only (`chrome.storage.session`), so autofill survives a stopped backend. It returns one field value at a time; content scripts cannot read extension storage.
- **Content script** finds fields, types values, shows the panel, and records what was in the form when you click Submit.
- **Pages:** Options, Jobs and Applications are plain TypeScript extension pages. There is no separate React dashboard, and `field-mapper` is `extension/src/mapper.ts`, not a package.
- **LangGraph** is used for screening answers only. Parsing and matching are plain code.
- **Review queue:** jobs are pre-filled in at most five background tabs. There is no "Approve & Submit" button (it was in the plan): your click on the site's own Submit button is the approval. It is one click either way, JobPilot never presses Submit, and a real click works more reliably. Batch submission and full auto are still not built.
- **One list of blocked sites:** `shared/denied-hosts.json`, used by both sides.
- **Not built, on purpose:** profile versions and a hash-chained audit log. Records are authenticated by the encryption instead.

## 0. Decisions locked from your answers, and assumptions I made

| Topic | Decision | Source |
|---|---|---|
| Audience | Just you. No accounts, no multi-tenancy. | your answer |
| Region / sources | India + global ATS. Public ATS APIs get automated; Naukri/LinkedIn/Indeed etc. are manual-open only. | your answer |
| Hosting | Backend on your laptop (`127.0.0.1`), SQLite. Nothing in the cloud. | your answer |
| Backend | Python FastAPI + LangGraph for the LLM workflows. | your answer |
| Extension | TypeScript + React + Vite, Manifest V3 (required; there is no Java/Python option for an extension). | fixed by platform |
| Timeline | No fixed deadline. All 7 milestones, one at a time. | your answer |
| LLM provider | **OPEN.** You chose "Other" without naming one. I'll build a provider-agnostic gateway (LangChain `init_chat_model`), so the choice is a `.env` setting. Requirement: it must support JSON-schema / tool-calling structured output. | gap |
| Target roles / seniority | **OPEN.** Not needed until M4 (filters). Resume-derived defaults until then. | gap |

**Check your provider's free-tier data terms.** Some free tiers train on your prompts. Your resume and answers are PII, so a paid tier at ~$5–10/month, or a provider with a no-training API policy, is safer than a "free" one.

### Decisions that are expensive to reverse (flagged, as you asked)

1. **Field-mapping logic lives in the extension (TypeScript), not the backend.** DOM detection has to run in the page. The backend only supplies profile data and LLM answers. Reversing this later means rewriting the mapper.
2. **Encryption approach: field-level AES-256-GCM with the key in the OS keyring.** The alternative, SQLCipher, is a whole-DB format change later. My pick is simpler to install and easier to test.
3. **Profile stored as a JSON Resume document plus an `extensions` block** (one JSON column, versioned) instead of fully normalized tables. This is easy to evolve now and painful to normalize later. For a single user, one document is the right call.
4. **No Playwright for applying.** See §6.3. This is a change from your suggested stack, and it is cheap to reverse.
5. **No Redis.** See §4. Also a change from your suggested stack, and also cheap to reverse.

---

## 1. One-page PRD

**Problem.** Applying to jobs means retyping the same details into dozens of different ATS forms, writing near-identical screening answers, and tracking what was sent where. It's slow, error-prone, and the answers you gave are rarely recorded.

**Target user.** You: an Indian job seeker, mid-level, applying to Indian and global companies that use Greenhouse, Lever, Ashby, Workday and iCIMS, and comfortable running a local dev tool.

**Goals**
- G1. Cut the time per application from ~15 min to under 3 min of review time.
- G2. Fill every field the profile can answer, accurately; leave the rest blank and flagged.
- G3. Discover and rank matching jobs from public sources, with reasons.
- G4. Never submit anything you haven't explicitly approved.
- G5. Keep a complete, exact record of what was submitted and what the tool did.

**Non-goals**
- Multi-user / SaaS, billing, accounts.
- Scraping or automating LinkedIn, Naukri, Indeed, Glassdoor, Instahyre, Foundit, or any site that forbids it.
- Solving or bypassing CAPTCHAs, logins, or bot detection.
- Mobile app. Email/recruiter outreach. Interview prep.
- "Full auto" submit in the MVP (see §3).

**Success metrics** (measured from the tracker/audit log; targets for the first month of real use)
| Metric | Target |
|---|---|
| Fields correctly filled without edits (Greenhouse/Lever) | ≥ 90% of fields that have a profile answer |
| Fabricated answers submitted | **0** (hard gate; checked by the verifier and the review UI) |
| Median review time per application | ≤ 3 min |
| Unknown fields flagged rather than guessed | 100% |
| Match-score precision: share of top-10 queue jobs you'd actually apply to | ≥ 60% |
| Submissions without explicit approval | **0** |

---

## 2. User stories and acceptance criteria (MVP)

**US1 — Resume → profile.** As a user I upload a PDF/DOCX and get an editable structured profile.
- Given a PDF or DOCX ≤ 10 MB, when I upload it, then a profile draft appears with basics, work, education, skills and projects populated.
- Every extracted field is editable; nothing is saved to the "active" profile until I click Save.
- Fields the parser is unsure of are marked "check this". Resume text is never written to logs.
- Scanned/image-only PDFs show a clear "no text found" error, not an empty profile.

**US2 — Extra profile fields.** As a user I can set work authorization, notice period, current/expected CTC, links, location preferences and saved answers.
- Each saved answer has a question, answer, and optional tags. Salary/CTC answers are only ever taken from what I typed.
- EEO fields default to "Prefer not to say" until I change them.

**US3 — Autofill a form.** As a user, on a Greenhouse or Lever application page, I click "Fill" and the form is populated.
- Text, textarea, select, radio, checkbox, date and file-upload (resume) fields are filled, including inside iframes and across multi-step pages.
- After filling, each field is highlighted: green (from profile), amber (inferred/LLM), red (blank and flagged).
- The extension never clicks Submit during "Fill".
- Fields it can't map confidently stay empty and appear in a "Needs you" list.

**US4 — Grounded screening answers.** As a user I get drafted answers to free-text screening questions.
- Every answer cites the profile facts it used. A claim or number not present in those facts causes the answer to be rejected, leaving the field blank and flagged.
- "Why do you want to work here?" style questions use the job description plus my profile, and are marked amber for review.
- If the profile has no basis (e.g. "years of Kubernetes experience" and none is recorded), the field stays blank with the reason shown.

**US5 — Tailored cover letter and bullets.** As a user, for a given job I get a cover letter and suggested resume bullet rewordings.
- Suggestions only reorder or rephrase facts that exist in my profile. Each suggested bullet links to its source entry.
- I can edit, then approve, before anything is used in a form.

**US6 — Match score.** As a user each job has a 0–100 score with reasons.
- The score is shown with matched skills, missing skills, and location/salary/seniority fit as separate lines.
- Hard-filter failures (excluded company, wrong location, salary below minimum) are shown as "filtered out", with the reason.

**US7 — Job discovery.** As a user I add companies' Greenhouse/Lever/Ashby boards and see new jobs.
- Only documented public endpoints are called, at ≤ 1 request/second per host and cached.
- Jobs are de-duplicated and new ones are flagged since my last visit.

**US8 — Review queue.** As a user I review pre-filled applications one by one.
- Each queue item shows the job, score, cover letter, answers and flagged fields.
- Submission requires my click on "Approve & Submit" in the page. Nothing is submitted otherwise.
- If a CAPTCHA, login or unexpected page appears, the extension stops, shows "Your turn", and does nothing further.

**US9 — Tracker.** As a user I see every application with status, date, link, and the exact answers I submitted.
- A snapshot of submitted field values is stored at the moment I approve.
- I can set follow-up reminders (e.g. +7 days) and update status manually.

**US10 — Privacy and audit.** As a user I can see everything done on my behalf and delete everything.
- Every fill, generation, approval and submit is in an append-only audit log with a timestamp, the target URL and the action.
- "Delete all my data" removes the DB, stored documents and the encryption key after a typed confirmation.

---

## 3. Feature list, ranked

| Feature | MVP | V2 | Later |
|---|:-:|:-:|:-:|
| Resume upload, parse, edit profile (JSON Resume + extras) | ✅ | | |
| Saved answers, EEO defaults, delete-all-data, audit log | ✅ | | |
| Extension autofill: Greenhouse, Lever (text/select/radio/checkbox/file, iframes, multi-step) | ✅ | | |
| Generic heuristic fallback adapter | ✅ | | |
| Grounded LLM screening answers with verifier | ✅ | | |
| Cover letter + bullet suggestions | ✅ | | |
| Job discovery from Greenhouse/Lever/Ashby public APIs | ✅ | | |
| Match score with reasons + filters | ✅ | | |
| Review queue, per-application approval | ✅ | | |
| Tracker with answer snapshots and reminders | ✅ | | |
| Workday adapter | ✅ (M7) | | |
| Ashby adapter | | ✅ | |
| iCIMS adapter | | ✅ | |
| Batch approval (approve N packets, tabs processed sequentially with delays) | | ✅ | |
| "Full auto" opt-in with daily cap + random delays (default off) | | ✅ | |
| Follow-up email drafts | | ✅ | |
| Resume variants per role family | | ✅ | |
| Profile-fact retrieval/RAG (only once the saved-answers set outgrows the context window) | | | ✅ |
| Interview prep, recruiter outreach | | | ✅ |
| Firefox/Safari extension | | | ✅ |

**Recommendation on "Full auto":** keep it out of the MVP. It needs the caps, random delays and an explicit opt-in screen, but the bigger risk is that many employers see bulk automated applications as spam, and wrong answers get submitted with nobody looking. Per-application approval gives you most of the time savings. Batch approval in V2 captures the rest.

---

## 4. Architecture

```mermaid
flowchart LR
  subgraph Browser["Your Chrome (your own logins, your own session)"]
    CS["Content scripts<br/>detector · field extractor · mapper · filler · review overlay"]
    BG["MV3 service worker<br/>message router · token auth · tab control"]
    OPT["Dashboard (React/Vite)<br/>profile · queue · tracker · settings"]
    CS <--> BG
  end

  subgraph Local["Your laptop — 127.0.0.1 only"]
    API["FastAPI<br/>(token-authenticated)"]
    subgraph Svc["Services"]
      PARSE["Resume parser<br/>pdfplumber · python-docx"]
      GW["LLM gateway<br/>(LangChain, provider-agnostic)"]
      G1["LangGraph: parse → structure"]
      G2["LangGraph: answer → verify → abstain"]
      G3["LangGraph: match → explain"]
      DISC["Discovery workers<br/>(APScheduler)"]
      QUEUE["Apply queue<br/>(SQLite-backed)"]
      TRACK["Tracker + reminders"]
      AUDIT["Audit log (append-only)"]
      CRYPTO["Field encryption<br/>AES-GCM · key in OS keyring"]
    end
    DB[("SQLite")]
    FILES[("Encrypted<br/>documents dir")]
    API --> Svc
    Svc --> CRYPTO --> DB
    CRYPTO --> FILES
    GW --> G1 & G2 & G3
  end

  BG <-->|"HTTP + per-install token"| API
  OPT <--> API
  DISC -->|"public APIs only,<br/>≤1 req/s, cached"| ATSAPI["Greenhouse · Lever · Ashby<br/>public job-board APIs"]
  GW -->|"minimal, non-contact facts"| LLM["LLM provider (TBD)"]
```

### Components

| Component | Responsibility | Tech |
|---|---|---|
| Content scripts | Detect application forms, extract field descriptors, map and fill, show review overlay, never submit without approval | TS, run in all frames on ATS host patterns |
| Service worker | Routes messages, calls the backend (content scripts don't talk to localhost directly), opens tabs, keeps the session token in `chrome.storage.session` | TS, MV3 |
| Dashboard | Profile editor, review queue, tracker, filters, settings, delete-all | React + Vite, served by FastAPI as static files |
| FastAPI | CRUD, auth token, orchestration, static hosting | Python 3.12 |
| Resume parser | Extract text, then an LLM structured-output pass into JSON Resume. Parser outputs are drafts until you save. | pdfplumber, python-docx, LangGraph |
| LLM gateway | One place that builds prompts, strips contact PII, enforces JSON schemas, logs token counts (never content) | LangChain `init_chat_model` |
| Answer graph | `retrieve facts → draft → verify → pass / abstain` (see §6.4) | LangGraph |
| Discovery | Poll configured boards on a schedule, normalize, dedupe | httpx + APScheduler |
| Matcher | Hard filters in code, then rubric scoring (rules plus one LLM call for finalists) | Python |
| Queue | `discovered → filtered → ready → prepared → approved → submitted/skipped` states in SQLite | no Redis needed at one user |
| Tracker/Audit | Application records, answer snapshots, reminders, audit log | SQLite |

**Repo layout (monorepo, pnpm workspaces + a Python package):**
`extension/` · `dashboard/` · `packages/field-mapper/` (pure TS, shared by the extension and the tests) · `backend/` · `fixtures/` (saved ATS form HTML for tests).

**Local security model.** FastAPI binds to `127.0.0.1`, requires a random per-install bearer token, and allows CORS only from the extension's origin and the dashboard. This stops a random web page from hitting your local API.

---

## 5. Data model

All sensitive columns are encrypted at the field level (AES-GCM, key in OS keyring). Dates are ISO strings; IDs are ULIDs.

### 5.1 Profile (one row, versioned): JSON Resume + extensions

```jsonc
{
  "basics": {                       // JSON Resume
    "name": "", "label": "", "email": "", "phone": "",
    "url": "", "summary": "",
    "location": { "city": "", "region": "", "countryCode": "IN" },
    "profiles": [{ "network": "LinkedIn", "url": "" }, { "network": "GitHub", "url": "" }]
  },
  "work": [{ "id": "w1", "name": "", "position": "", "startDate": "", "endDate": "",
             "summary": "", "highlights": ["…"] }],
  "education": [{ "institution": "", "area": "", "studyType": "", "startDate": "", "endDate": "", "score": "" }],
  "skills": [{ "name": "Python", "level": "", "keywords": [], "years": null }],
  "projects": [], "certificates": [], "languages": [], "awards": [],

  "extensions": {
    "workAuthorization": [
      { "country": "IN", "status": "citizen", "needsSponsorship": false },
      { "country": "US", "status": "", "needsSponsorship": null }
    ],
    "noticePeriodDays": null,
    "compensation": { "currency": "INR", "currentCTC": null, "expectedCTC": null, "negotiable": null, "unit": "LPA" },
    "links": { "portfolio": "", "github": "", "linkedin": "", "website": "" },
    "relocation": { "willing": null, "preferredLocations": [], "remoteOnly": null },
    "demographics": {               // EEO — defaults to "prefer_not_to_say"
      "gender": "prefer_not_to_say", "race": "prefer_not_to_say",
      "veteran": "prefer_not_to_say", "disability": "prefer_not_to_say"
    },
    "sensitiveIds": { "fillAadhaarPan": false },   // never auto-filled unless toggled
    "savedAnswers": [
      { "id": "a1", "question": "Why are you leaving your current role?", "answer": "", "tags": ["motivation"] }
    ],
    "documents": { "defaultResumeId": "d1" }
  }
}
```

Every leaf that can be quoted by an LLM has a stable **fact ID** (`work.w1.highlights[2]`, `skills.Python`, `extensions.savedAnswers.a1`). Answers must cite these IDs (§6.4).

### 5.2 Other tables

| Table | Key columns |
|---|---|
| `profile_versions` | id, created_at, data (encrypted JSON), source (`parsed`/`edited`) |
| `documents` | id, kind (`resume`/`cover_letter`), filename, mime, path (encrypted blob), sha256, created_at |
| `sources` | id, ats (`greenhouse`/`lever`/`ashby`), board_token, company_name, enabled, last_polled_at |
| `jobs` | id, source_id, external_id, company, title, location, remote, salary_min/max, currency, description (text), url, apply_url, ats, posted_at, first_seen_at, content_hash |
| `job_matches` | job_id, score, reasons (JSON), filtered_out (bool), filter_reason, scored_at, profile_version_id |
| `filters` | id, roles[], locations[], remote_pref, salary_min, keywords_include[], keywords_exclude[], excluded_companies[] |
| `applications` | id, job_id (nullable for manual), url, ats, status, created_at, approved_at, submitted_at, resume_doc_id, cover_letter_doc_id, snapshot_hash |
| `application_answers` | application_id, field_key, label, value (encrypted), source (`profile`/`saved_answer`/`llm`/`user_edit`), fact_ids[], confidence, flagged (bool) |
| `reminders` | id, application_id, due_at, note, done |
| `audit_log` | id, ts, actor (`user`/`extension`/`worker`), action, target_url, application_id, detail (no PII/resume text), prev_hash (hash chain so tampering is detectable) |
| `settings` | key/value: auto-apply mode (`off`/`review`), daily cap, delay range, domain denylist |

Application statuses: `queued → prepared → approved → submitted → (interview | rejected | offer | withdrawn)`, plus `skipped`, `needs_you`.

---

## 6. Form-filling strategy

### 6.1 Pipeline (runs in the content script)

1. **Detect.** The host matches an ATS adapter, or a generic heuristic fires (a visible `<form>` with ≥4 visible inputs and an email field and/or a file input, outside a login/search context). The extension is a no-op on denylisted domains (LinkedIn, Naukri, Indeed, etc.).
2. **Extract descriptors.** For each interactive element: `type`, `required`, `options` (for select/radio/checkbox groups), and `labelCandidates` from, in order: `aria-labelledby` → `aria-label` → `<label for>` / wrapping label → `legend` → `placeholder` → nearest preceding text → `name`/`id`. Descriptors are plain objects, so the mapper can be unit-tested without a browser.
3. **Map to a canonical key** (confidence tiers):
   - **Tier A — adapter map** (exact selectors / known names, e.g. Greenhouse `first_name`, Lever `name`). Confidence 0.95+.
   - **Tier B — heuristic dictionary.** Normalized label text matched against regexes and synonyms for ~80 canonical keys (`first_name`, `email`, `phone`, `linkedin_url`, `notice_period`, `expected_ctc`, `work_auth_us`, `needs_sponsorship`, `eeo_gender`…), including India-specific ones ("CTC", "LPA", "notice period", "serving notice?"). Confidence 0.7–0.9.
   - **Tier C — saved-answer match.** Fuzzy match the question against saved answers. A threshold is required, and below it, the field falls through.
   - **Tier D — LLM fallback.** Only for free-text or unknown fields. Receives the label, field type, options and job context, and goes through the grounded answer graph (§6.4). Never used for identity, compensation, legal or EEO fields. Those are Tier A/B/saved-only, or blank.
4. **Resolve value.** Canonical key → profile value → format for the field (phone with/without +91, date format, "5.5 years" vs `5`). Select/radio: normalize and fuzzy-match the option text, and **leave blank if no option clears the threshold.** Never pick "closest".
5. **Fill** with the framework-safe approach: use the native value setter, then dispatch `input`/`change`/`blur` (needed for React forms like Ashby and Greenhouse's newer boards). File inputs: build a `File` from the resume bytes fetched via the service worker, assign via `DataTransfer`.
6. **Annotate.** Green = profile / adapter, amber = saved answer or LLM-drafted (needs your eye), red = blank and flagged, with the reason ("no notice period in profile").
7. **Multi-step.** Re-run detection when the DOM or URL changes (MutationObserver + SPA navigation listener). Each step gets its own fill and review. The extension never advances to the next step by itself unless that's the approved, in-page "Next" click.
8. **Stop conditions.** Detected CAPTCHA widget (reCAPTCHA/hCaptcha/Turnstile iframes), login wall, or an unrecognized page → stop, show "Your turn", log it. No attempts to interact with it.

### 6.2 ATS adapters

| ATS | Host patterns | Notes |
|---|---|---|
| Greenhouse | `boards.greenhouse.io`, `job-boards.greenhouse.io`, embedded `iframe` on company sites | Standard fields have stable names. Custom questions are `question_<id>`. The public job API's `?questions=true` option exposes the question schema, so answers can be pre-drafted before you open the page (verify at M3). |
| Lever | `jobs.lever.co/*/apply` | Single-page form; custom questions are `cards[...]` fields. |
| Ashby | `jobs.ashbyhq.com` | React-controlled inputs, so the native setter and events matter. V2. |
| Workday | `*.myworkdayjobs.com` | Login required, multi-step wizard, `data-automation-id` attributes, custom dropdowns and virtualized lists. Hardest adapter, so it comes last (M7). |
| iCIMS | `*.icims.com` | Frames and older markup. V2. |
| Generic | anything else | Tier B/C/D only, with extra caution. Every field starts amber until you confirm. |

Each adapter is a small module: `matches(url)`, `findForm()`, `selectors/overrides`, `quirks` (e.g. how to open a custom dropdown), `submitButton()`. The generic fallback is the base class, so a new ATS means overriding only what differs.

### 6.6 Filling any application form (added 2026-12-19)

Requirement: if you receive an application link of any kind (a company's own careers page, Google Forms, Microsoft Forms, or another ATS), the extension must be able to fill it.

**How "any page" works**
- **On-demand injection.** Click the extension icon (or press a shortcut) on any page, and it scans that page and fills it. This uses `activeTab` plus `scripting`, so the extension does not need permission to read every site all the time. Known ATS hosts can still auto-offer "Fill" because they are listed explicitly.
- **Generic adapter** (the fallback for everything else): detects visible form controls, including those inside same-origin iframes, shadow DOM, and multi-step pages, and runs the same label-heuristic, saved-answer and grounded-LLM pipeline from 6.1. Every field it fills starts amber until you confirm it, because there is no site-specific map to trust.
- **Cross-origin iframes** (for example an embedded form from another domain): the content script is injected into the frame itself; this needs host access to that frame's domain, which the extension requests on demand.

**Extra named adapters**

| Form type | Notes | Milestone |
|---|---|---|
| Google Forms | Stable markup (`role` attributes and `aria-label`s), dropdowns and radio groups; usually asks you to sign in to Google, which you already are. File-upload questions open Google's own picker and cannot be filled programmatically, so those are flagged "attach manually". | M2 stretch, otherwise V2 |
| Microsoft Forms | React-based, same event-dispatch approach as Ashby; file upload may need a sign-in. | V2 |
| Other ATS (Workable, SmartRecruiters, Recruitee, BambooHR, Zoho Recruit, Naukri-hosted company pages) | Start on the generic adapter, add a dedicated adapter only if a form's quirks justify it. | V2 |

**What it cannot do (and will say so)**
- **A Google Doc or Word document is not a form.** There are no fields to detect. If an employer sends you a document to fill in, JobPilot can show your profile answers in a side panel to copy and paste, but it won't edit the document itself. A fixed PDF form can be filled from the dashboard (PDF AcroForm fields) as a V2 item.
- **Native file pickers, CAPTCHAs, and login walls** are handed back to you.
- **Fields it can't confidently map** stay blank and red; it never guesses.

### 6.3 Why the extension and not Playwright for applying

Your brief suggested Playwright with a visible browser. I recommend against it for the apply step:
- Your real Chrome already has your logins, so Workday and others work without storing credentials anywhere.
- A scripted browser is exactly what bot-detection looks for. Your own browser driven by an extension you click is much less likely to trigger it, and is easier to defend under a site's ToS.
- One fewer system to build and maintain.

"Assisted auto-apply" becomes: the dashboard opens the next job in a tab in your Chrome, the extension fills it, you review and click Approve & Submit. **Playwright stays in the project for tests only**, running the extension against saved ATS fixtures.

### 6.4 Grounded screening answers (LangGraph)

`facts → draft → verify → pass | abstain`

1. **Facts.** Build the context from the profile's fact list (with IDs) plus the job description. Contact info (email, phone, address) is stripped from the LLM context, since those fields are filled deterministically. At this profile size, include all facts. Retrieval/RAG is a later optimization.
2. **Draft.** The model returns JSON: `{answer, citations: [fact_ids], unanswerable: bool, reason}`. The prompt says: use only the supplied facts; if they don't support an answer, set `unanswerable: true`.
3. **Verify (mostly code, not LLM).**
   - All cited IDs must exist.
   - Every number, year, and proper noun (company, tool, certification) in the answer must appear in the cited facts or the job description.
   - Length and tone limits.
   - Optionally a cheap second LLM "entailment check" for free-text, rejecting any sentence not entailed by the cited facts.
4. **Abstain.** On failure or `unanswerable`, return an empty value with `flagged=true` and the reason. The field stays blank and red. Nothing is guessed.
5. **Never LLM-generated:** salary/CTC, notice period, work authorization, EEO, legal attestations, dates of birth, government IDs.

### 6.5 Login and account friction (added 2026-12-19)

Problem: many ATS sites want "Sign in with Google" or a new account before you can apply. The hard rule stands: the tool never bypasses or automates a login. The goal is to cut the number of logins and make the remaining ones take seconds.

1. **Prefer no-account ATS.** Greenhouse, Lever and Ashby need no account. The queue ranks these first and shows an "Account required" badge on Workday, iCIMS and company portals, so you can do those in one sitting.
2. **Detect the login wall and hand over cleanly.** The extension recognizes sign-in, sign-up and Google-OAuth pages and shows "Your turn: sign in". It highlights the right button but does not click it. When you return to the form, it resumes the fill by itself.
3. **Make "Sign in with Google" one click.** Because the extension runs in your real Chrome, you stay signed in to Google, so the account chooser needs one click and no password. Use one dedicated job-search Google account and email for every site.
4. **Fill sign-up forms, not secrets.** On a create-account page, the extension fills name and email (from your profile). Passwords go through Chrome's password manager or a passkey, and **JobPilot never stores or generates site passwords**. This avoids a second store of credentials.
5. **One-time account setup per Workday tenant.** Workday needs a separate account per employer. The tracker remembers which tenants you already have an account on (domain only, never credentials), and the queue groups first-time tenants into an "Account setup" batch you do once.
6. **Skip-and-return.** If a job needs a login you don't want to do now, mark it "later". It stays in the queue and doesn't block the others.

Not planned: storing site passwords, auto-clicking OAuth buttons, headless logins, or any CAPTCHA/2FA bypass.

---

## 7. Job discovery strategy

### Allowed (automated)
| Source | How | Notes |
|---|---|---|
| Greenhouse job-board API | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | Public, documented for job boards. |
| Lever postings API | `api.lever.co/v0/postings/{site}?mode=json` | Public, documented. |
| Ashby job-board API | `api.ashbyhq.com/posting-api/job-board/{board}` | Public, documented. |
| Other ATS public feeds (SmartRecruiters, Workable, Recruitee) | their public posting APIs | V2. Check each one's terms first. |
| Company career pages that expose `JobPosting` JSON-LD or RSS | fetch only if `robots.txt` allows | Per-company opt-in. |
| Hacker News "Who is hiring" | public Algolia/HN API | Good for startups. |

I'll re-verify each endpoint against current official docs at M4, before relying on it.

**Politeness rules:** identify with a generic client name (no personal details in headers), ≤ 1 request/second per host, cache with ETag/`If-Modified-Since`, poll at most every few hours, back off on 429/5xx, honor `robots.txt` where it applies.

### Not allowed (never fetched or automated)
LinkedIn, Naukri, Indeed, Glassdoor, Instahyre, Foundit/Monster, Wellfound and any site whose ToS forbids scraping or automation. For these, the tool only offers an "Open in browser" link. The extension is disabled on those domains (denylist), so applying there is fully manual.

### Gray area, handled conservatively
- **Workday** has no public jobs API. The JSON endpoints behind career sites are undocumented, so I won't poll them. You paste a Workday job URL, and the extension autofills the page you're on, with your approval, like a password-manager-style assist.

---

## 8. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **ToS violations** | Account flags, employer blacklisting | Extension acts only in your own browser on your click. Denylist for sites that forbid automation. Public APIs only for discovery. No full-auto in MVP. |
| **Account bans / bot detection** | Lost access | No headless browsers or fingerprint tricks; per-application human approval; rate limits and delays in any future batch mode. |
| **CAPTCHAs** | Stuck or banned | Detect and stop. Never solve or bypass. Hand control to you. |
| **Wrong answer submitted** | Embarrassment, lost job | Every field color-coded; blank beats guessed; approval screen shows flagged fields first; answer snapshot stored; submit blocked while any required field is red. |
| **LLM hallucination** | Invented experience | Closed-world prompt, fact-ID citations, code-level verification of numbers/names, abstain on failure, never-LLM list (§6.4). A regression test set of "trap" questions must pass before each release. |
| **PII leakage** | Privacy harm | Local-first; field encryption; key in OS keyring; contact PII stripped from LLM prompts; no resume text or answers in logs; token counts only; localhost bind + bearer token; delete-all button. |
| **LLM provider retention/training** | Resume used for training | Choose a provider and tier with a no-training API policy; this is an open decision. |
| **ATS layout changes** | Silent mis-fills | Adapters have fixture-based tests; heuristic fallback; every fill is reviewed; "unmapped" fields are reported rather than guessed. Re-save fixtures when forms change. |
| **Local API exposed to web pages** | Data theft | `127.0.0.1` only, per-install token, strict CORS, no wildcard origins. |
| **Extension over-permissioned** | Security/store review issues | Host permissions limited to ATS patterns, plus localhost. Optional permission request for new domains. |
| **Duplicate or accidental repeated applications** | Looks sloppy | De-dupe by company + title + URL. Tracker warns before re-applying. |
| **Encryption key loss** | Data unreadable | Key export during setup (user-held). Backup is optional and documented. |
| **Scope creep** | Never finishing | Hard milestone gates; V2 list is parked. |

---

## 9. Milestone plan

Estimates are focused build hours. At ~10 hrs/week, double-check the calendar column; with no deadline, I'd gate each milestone on your testing.

| # | Milestone | Done when | Hours | ~Weeks at 10 h/wk |
|---|---|---|---|---|
| M0 | Repo, tooling, CI, token-auth skeleton | `make dev` starts API + dashboard + extension build | 6–8 | 1 |
| M1 | Resume parser + profile editor + encryption + delete-all + audit log | Upload a PDF → edit → save → data encrypted on disk | 16–22 | 2 |
| M2 | Extension autofill on Greenhouse + Lever, with the field-mapper package and tests | Fills real fixtures green/amber/red; passes mapper unit tests | 30–38 | 3–4 |
| M3 | LLM screening answers + cover letter + bullet suggestions, with verifier | Trap-question suite passes; blanks flagged | 16–22 | 2 |
| M4 | Discovery + match scoring + filters | New jobs from 3 ATS APIs ranked with reasons | 16–22 | 2 |
| M5 | Review queue + assisted apply (per-application approval) | End-to-end: queue → open → fill → approve → submit-with-click | 22–30 | 2–3 |
| M6 | Tracker + dashboard + reminders | Every submitted answer visible; reminders fire | 14–18 | 1–2 |
| M7 | Workday adapter + hardening (+ Ashby/iCIMS if time) | Workday multi-step fills on a real tenant; fixtures green | 24–32 | 2–3 |
| | **Total** | | **~145–190 h** | **~14–19 weeks** |

You'll have something useful after M2 + M3 (~65–90 h, roughly 7–9 weeks at 10 h/wk): autofill with grounded answers, even before discovery exists.

---

## 10. Monthly cost estimate

**Hosting: $0.** Everything runs locally. No Redis, no Postgres, no cloud. (If you later want AWS, a small instance would cost more than this whole budget, and it would put your PII in the cloud.)

**LLM tokens.** Provider isn't chosen, so these are token counts, with illustrative dollar ranges at small-model pricing of roughly $0.25–$1.00 per 1M input tokens and $1–$5 per 1M output tokens (check your provider's actual rates).

| Operation | Frequency | In tokens | Out tokens |
|---|---|---|---|
| Resume parse | once (plus re-uploads) | ~4k | ~2k |
| Match scoring (LLM only for jobs passing hard filters and a keyword/embedding prefilter) | ~100 jobs/month | ~3k | ~0.5k |
| Cover letter + bullet suggestions | per application | ~3.5k | ~1k |
| Screening answers (~5 free-text questions, each draft + verify) | per application | ~7.5k | ~1.5k |
| **Per application (letter + answers)** | | **~11k** | **~2.5k** |

| Scenario | Tokens/month (in / out) | Cost, low rates | Cost, high rates |
|---|---|---|---|
| 40 applications + 100 scored jobs | ~0.8M / ~0.15M | ~$0.35 | ~$1.60 |
| 100 applications + 300 scored jobs | ~2.0M / ~0.4M | ~$0.90 | ~$4.00 |

Even the heavy case fits inside your $5–10 budget, with room for retries. Levers if it grows: cache the static profile prefix (provider prompt caching), prefilter jobs with rules before any LLM call, and use the cheapest model for field-mapping fallbacks.


### 10.1 Free-only LLM strategy (added 2026-12-19)

Constraint: no paid API. Total budget is $0.

**Default: a local model through Ollama.** It is free with no usage limits, works offline, and your resume never leaves your laptop. It fits the local-first design. LangChain's Ollama integration supports JSON-schema structured output, so the answer graph in 6.4 works unchanged. A small instruct model (roughly 7-8B parameters, for example a Qwen, Llama or Gemma variant) is the target; I'll pick and test one at M1 once I know your hardware.

**Optional free cloud fallback** (for example Gemini's free tier, Groq, or OpenRouter's free models). Use it only for tasks with no personal data, such as scoring a public job description. Free tiers have rate limits that change, and some use your prompts to improve their products, so I will check each provider's current terms before enabling one. Resume text and answers never go to a free cloud tier by default.

**Because small models make more mistakes, the design leans on code, not the model:**
1. Rules and regexes first: 90%+ of fields (name, email, phone, links, notice period, CTC, EEO) never touch an LLM.
2. The verifier from 6.4 is mandatory: numbers, names and years in any draft answer must appear in the cited facts, or the field stays blank and red. A weaker model just means more blanks, not more fabrications.
3. Resume parsing = text extraction + simple section rules + one structured LLM pass, with every field editable and unsure fields marked "check this".
4. Cover letters are templated from profile facts plus job keywords, with the LLM only polishing wording, and you edit before use.
5. Match scoring is mostly deterministic (skills overlap, filters, location, salary), with an LLM only for the short "reasons" text.

**Requirements and tradeoffs**
- Needs roughly 8 GB of free RAM for a 7-8B model (quantized), faster with a GPU; on a weaker laptop we drop to a ~3-4B model or the free cloud fallback for non-personal tasks.
- A local model is slower (seconds to tens of seconds per answer) and writes less polished text than a large hosted one. Quality of free-text answers is the main thing you give up; the factual fields are unaffected.

Revised cost: hosting $0, LLM $0.

---

## 11. Open items for you to approve or answer

1. **LLM provider/model** — decided: free only, local Ollama by default (see 10.1). Still need your laptop RAM/GPU and OS to pick the model size.
2. **Target roles, seniority, locations, salary floor** — needed by M4; can wait.
3. **Approve the two stack deviations:** Playwright for tests only (not for applying), and SQLite-backed queue instead of Redis.
4. **Approve deferring "full auto" and batch approval to V2.**
5. **Browser/OS** — I assume Chrome on your laptop (which OS? it affects keyring setup and `make` scripts).
