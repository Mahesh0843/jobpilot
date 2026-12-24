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

## Find matching jobs (M4)

In Options, click **Find matching jobs**. Paste a Greenhouse, Lever or Ashby job link for each company you like, set your filters, and click **Find matching jobs**. Each job gets a 0-100 score with its reasons, the skills you have, and the ones the ad names that you don't list. **Open application** opens the form, where autofill takes over.
Scoring is plain code, so it is free and instant. LinkedIn, Naukri, Indeed and similar sites are refused: search and apply there yourself.

## AI-drafted screening answers (optional, M3)

Turn on **AI-drafted screening answers** in Options (needs the backend and Ollama, see `backend/README.md`). When a form has a question the rules can't map ("Describe a project you are proud of", "Do you have experience with Spring Boot?"), the extension asks your local model, which can use **only facts from your profile**. The backend checks every draft in code and throws away anything not backed by your profile. Drafts are amber: read them before submitting.
Never drafted by AI: salary/CTC, notice period, work authorization, diversity questions, consent checkboxes.

## Use

- **Known job sites** (Greenhouse, Lever, Ashby, Workday, iCIMS, Workable, SmartRecruiters, Recruitee, Google Forms, Microsoft Forms): open the application link and the form fills itself. A panel at the bottom-right shows what happened.
- **Any other company page**: open it and click the JobPilot toolbar icon.
- **LinkedIn, Naukri, Indeed, Glassdoor and similar**: the extension refuses to run. Apply there manually.

Colors: green = filled from your profile; amber = filled but please confirm (legal answers, saved answers); red = left blank, needs you.
Existing text you typed is never overwritten. Click **Re-run** in the panel after editing your profile.

## Your resume needs one extra click

Many sites upload a file to the employer the moment it is attached, before you press Submit. So opening a page never attaches your resume: click **Attach resume** in the panel (or the toolbar icon).

## What it will not do

- Submit, tick consent/agreement checkboxes, type passwords, or solve CAPTCHAs.
- Guess. Unknown or skill-specific questions ("years of Kubernetes?") stay blank and red.
- Answer work-authorization with "Yes" except for countries you list. EEO questions default to "prefer not to say".

## Develop

```bash
npm test          # 85 unit tests: field mapper, profile editor, AI-question detection
npm run typecheck
npm run e2e       # real Chromium: autofill on fixture forms (60) + resume parsing (27) + AI answers with a deliberately misbehaving fake model (27) + job search (15)
```

Layout: `src/mapper.ts` (pure mapping rules), `src/dom.ts` (find/fill fields), `src/content.ts` (page logic and panel),
`src/options.*` (profile editor), `tests/fixtures/` (HTML forms modeled on Greenhouse/Lever markup).

## Known limitations of this prototype

- Checked against live Greenhouse forms (GitLab, Figma, Cloudflare) with nothing submitted. Lever and Ashby forms are only tested on fixtures: their robots.txt rules out automated testing.
- The city search on Greenhouse is only tested on a fixture.
- Profile and resume are stored unencrypted in `chrome.storage.local` (encryption is planned, see `docs/PLAN.md`).
- Resume parsing needs the local backend running (see `backend/README.md`); typing the profile by hand still works without it.
- AI answers are off by default and only tested against fake models, never a real one.
- Google Forms / Microsoft Forms / Workday use the generic filler. Dedicated adapters, custom dropdowns, and file pickers on those sites are untested.
- Frames from other domains are only covered when the frame's own site is in the match list.
