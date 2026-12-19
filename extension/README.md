# JobPilot extension (prototype)

Chrome extension (Manifest V3) that autofills job application forms from a profile stored **only in your browser**.
It never clicks Submit and never touches password fields. You review and submit yourself.

## Install (about 2 minutes)

```bash
cd extension
npm install
npm run build
```

1. Open `chrome://extensions`, switch on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/dist` folder.
3. The Options page opens. Fill in your profile, upload your resume, click **Save**.

## Import from your resume (optional, M1)

Start the local backend (`backend/README.md`), paste its token into Options, upload your resume, click **Parse my resume into the form**.
You get a draft with the uncertain parts highlighted. Nothing is saved until you click **Save**. Parsing never touches your CTC, notice period, work authorization, diversity answers, or saved answers.

## Use

- **Known job sites** (Greenhouse, Lever, Ashby, Workday, iCIMS, Workable, SmartRecruiters, Recruitee, Google Forms, Microsoft Forms): open the application link and the form fills itself. A panel at the bottom-right shows what happened.
- **Any other company page**: open it and click the JobPilot toolbar icon.
- **LinkedIn, Naukri, Indeed, Glassdoor and similar**: the extension refuses to run. Apply there manually.

Colors: green = filled from your profile; amber = filled but please confirm (legal answers, saved answers); red = left blank, needs you.
Existing text you typed is never overwritten. Click **Re-run** in the panel after editing your profile.

## What it will not do

- Submit, tick consent/agreement checkboxes, type passwords, or solve CAPTCHAs.
- Guess. Unknown or skill-specific questions ("years of Kubernetes?") stay blank and red.
- Answer work-authorization with "Yes" except for countries you list. EEO questions default to "prefer not to say".

## Develop

```bash
npm test          # 58 unit tests: field mapper + profile editor logic
npm run typecheck
npm run e2e       # real Chromium: autofill on fixture forms (47 checks) + resume parsing against the real backend (27 checks)
```

Layout: `src/mapper.ts` (pure mapping rules), `src/dom.ts` (find/fill fields), `src/content.ts` (page logic and panel),
`src/options.*` (profile editor), `tests/fixtures/` (HTML forms modeled on Greenhouse/Lever markup).

## Known limitations of this prototype

- Fixtures are *approximations* of real ATS markup, not captured pages. Real sites will surface mapping gaps; each one becomes a new test.
- Profile and resume are stored unencrypted in `chrome.storage.local` (encryption is planned, see `docs/PLAN.md`).
- Resume parsing needs the local backend running (see `backend/README.md`); typing the profile by hand still works without it.
- No LLM yet. Free-text questions you have not saved an answer for stay blank.
- Google Forms / Microsoft Forms / Workday use the generic filler. Dedicated adapters, custom dropdowns, and file pickers on those sites are untested.
- Frames from other domains are only covered when the frame's own site is in the match list.
