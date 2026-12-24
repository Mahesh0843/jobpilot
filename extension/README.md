# JobPilot extension (prototype)

Chrome extension (Manifest V3) that autofills job application forms from a profile stored encrypted **on your own computer**.
It never clicks Submit and never touches password fields. You review and submit yourself.

## Install (about 2 minutes)

```bash
cd extension
npm install
npm run build
```

1. Open `chrome://extensions`, switch on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/dist` folder.
3. Start the backend (`backend/README.md`) and copy the token it prints.
4. The Options page opens. Paste the token, click **Connect**, fill in your profile, upload your resume, click **Save**.

The backend must be running when you first use JobPilot after opening Chrome. After that, autofill works from a copy in memory until you close the browser; attaching your resume, AI answers and job search always need it.

## Import from your resume (M1)

Upload your resume and click **Parse my resume into the form**.
You get a draft with the uncertain parts highlighted. Nothing is saved until you click **Save**. Parsing never touches your CTC, notice period, work authorization, diversity answers, or saved answers.

## Find matching jobs (M4)

In Options, click **Find matching jobs**. Paste a Greenhouse, Lever or Ashby job link for each company you like, set your filters, and click **Find matching jobs**. Each job gets a 0-100 score with its reasons, the skills you have, and the ones the ad names that you don't list. **Open application** opens the form, where autofill takes over.
Scoring is plain code, so it is free and instant. LinkedIn, Naukri, Indeed and similar sites are refused: search and apply there yourself.

## Review queue (M5)

On the Jobs page, add jobs to your queue one by one, or all above a score. In **Review queue**, click **Prepare**: JobPilot opens up to five forms in background tabs, fills them, and shows which are ready and which need you (open questions, sign-in, a CAPTCHA, or a closed job).
Click **Review** to go to a form. The panel lists what is open and what to check; click an item to jump to it. **Go to Submit** scrolls to the site's button, and **you click it**: that click is your approval. After the thank-you page, **Next job** takes you to the next prepared form.
A job you already queued or applied to is never added twice. Your resume is attached during preparation only if you tick the box, because many sites send it at once.

## AI-drafted screening answers (optional, M3)

Turn on **AI-drafted screening answers** in Options (needs the backend and Ollama, see `backend/README.md`). When a form has a question the rules can't map ("Describe a project you are proud of", "Do you have experience with Spring Boot?"), the extension asks your local model, which can use **only facts from your profile**. The backend checks every draft in code and throws away anything not backed by your profile. Drafts are amber: read them before submitting.
Never drafted by AI: salary/CTC, notice period, work authorization, diversity questions, consent checkboxes.

## Use

- **Known job sites** (Greenhouse, Lever, Ashby, Workday, iCIMS, Workable, SmartRecruiters, Recruitee): open the application link and the form fills itself. A panel at the bottom-right shows what happened.
- **Any other company page, Google Forms, Microsoft Forms**: open it and click the JobPilot toolbar icon. Anyone can create a Google or Microsoft form, so those are never filled just by opening them.
- **LinkedIn, Naukri, Indeed, Glassdoor and similar**: the extension refuses to run. Apply there manually.

Colors: green = filled from your profile; amber = filled but please confirm (legal answers, saved answers); red = left blank, needs you.
Existing text you typed is never overwritten. Click **Re-run** in the panel after editing your profile.

## Your resume needs one extra click

Many sites upload a file to the employer the moment it is attached, before you press Submit. So opening a page never attaches your resume: click **Attach resume** in the panel (or the toolbar icon).

## Your application history

When you click Submit, JobPilot saves the job, the time and the exact answers in the form, and marks each as from your profile, a saved answer, an AI draft, or typed by you. Passwords are never saved. See **Your applications** in Options.
If the site shows a thank-you message, the status becomes "Submitted". Otherwise it stays "Submit clicked": check that it went through and set it yourself. Forms spread over several separate pages are saved as separate records.

## Privacy

Code running inside job pages cannot read your profile, resume or token. It asks the background worker for one field's value at a time, and only real clicks work on JobPilot's panel. A site can still read what is typed into its own form, even before you submit. To control that, turn off "Autofill when I open an application page" and click the toolbar icon instead.

## What it will not do

- Submit, tick consent/agreement checkboxes, type passwords, or solve CAPTCHAs.
- Guess. Unknown or skill-specific questions ("years of Kubernetes?") stay blank and red.
- Answer work-authorization with "Yes" except for countries you list. EEO questions default to "prefer not to say".

## Develop

```bash
npm test          # unit tests
npm run typecheck
npm run e2e       # real Chromium + real backend: autofill, Options, AI answers with a misbehaving fake model, jobs, records
```

Layout: `src/mapper.ts` (pure mapping rules), `src/dom.ts` (find/fill fields), `src/content.ts` (page logic and panel),
`src/options.*` (profile editor), `tests/fixtures/` (HTML forms modeled on Greenhouse/Lever markup).

## Known limitations of this prototype

- Checked against live Greenhouse forms (GitLab, Figma, Cloudflare) with nothing submitted. Lever and Ashby forms are only tested on fixtures: their robots.txt rules out automated testing.
- The city search on Greenhouse is only tested on a fixture.
- AI answers are off by default and only tested against fake models, never a real one.
- Google Forms / Microsoft Forms / Workday use the generic filler. Dedicated adapters, custom dropdowns, and file pickers on those sites are untested.
- Frames from other domains are only covered when the frame's own site is in the match list.
