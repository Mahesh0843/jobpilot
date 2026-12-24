// End-to-end for M1: real backend + real extension. Uploads a real PDF, clicks Parse, checks the form.
// Requires: backend venv (cd ../backend && python3 -m venv --system-site-packages .venv && .venv/bin/pip install fastapi httpx)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backendDir, checker, py, start } from "./helpers.mjs";

const { check, finish } = checker();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jp-m1-"));
const resumePath = path.join(tmp, "Ravi_Kumar_Resume.pdf");
execFileSync(py, ["-c", `from tests.samples import RESUME_A, make_pdf; open(${JSON.stringify(resumePath)},'wb').write(make_pdf(RESUME_A))`], { cwd: backendDir });

// Pre-existing preferences that parsing must never overwrite.
const profile = {
  basics: { name: "", email: "", phone: "", summary: "", location: { city: "", region: "", countryCode: "", postalCode: "", address: "" }, profiles: [] },
  work: [{ name: "", position: "", startDate: "", endDate: "", summary: "" }],
  education: [], skills: [],
  extensions: { expectedCTC: "28 LPA", noticePeriodDays: 60, authorizedCountries: ["IN"], gender: "female", savedAnswers: [{ question: "Why us?", answer: "Because." }] },
};
const jp = await start({ profile, connect: false });
try {
  const page = await jp.context.newPage();
  await page.goto(`${jp.extension}/options.html`);
  const v = (sel) => page.$eval(sel, (e) => e.value);
  const says = (id, re) => page.waitForFunction(([i, r]) => new RegExp(r).test(document.getElementById(i).textContent), [id, re.source], { timeout: 15000 });
  const stored = () => jp.api("GET", "/private").then((r) => r.profile);

  console.log("\nConnecting");
  await page.fill('[data-path="basics.name"]', "Typed Before Connecting");
  await page.click("#save");
  check("saving is blocked until connected, so an empty form cannot overwrite your data", [/Connect to the backend first/.test(await page.textContent("#status")), (await stored()).extensions.expectedCTC], [true, "28 LPA"]);
  await page.fill("#backendUrl", jp.url);
  await page.click("#connect"); await says("connection", /Paste the backend token/);
  await page.fill("#backendToken", "wrong-token");
  await page.click("#connect"); await says("connection", /Missing or wrong token/);
  check("missing and wrong tokens give clear messages", true, true);
  await page.fill("#backendToken", jp.token);
  await page.click("#connect"); await says("connection", /^Connected/);
  check("warns when no keychain is available", /No keychain was found/.test(await page.textContent("#connection")), true);

  console.log("\nParse");
  await page.setInputFiles("#resume", resumePath); await says("resumeInfo", /Stored: Ravi_Kumar_Resume.pdf/);
  await page.click("#parse"); await says("parseStatus", /^Draft loaded/);
  check("name", await v('[data-path="basics.name"]'), "Ravi Kumar Reddy");
  check("email", await v('[data-path="basics.email"]'), "ravi.reddy@example.com");
  check("phone", (await v('[data-path="basics.phone"]')).replace(/\s/g, ""), "+919876543210");
  check("city / state / country", [await v('[data-path="basics.location.city"]'), await v('[data-path="basics.location.region"]'), await v('[data-path="basics.location.countryCode"]')], ["Hyderabad", "Telangana", "IN"]);
  check("linkedin", await v('[data-path="extensions.linkedin"]'), "https://linkedin.com/in/ravi-reddy");
  check("github", await v('[data-path="extensions.github"]'), "https://github.com/ravireddy");
  check("years of experience estimated", await v('[data-path="extensions.yearsExperience"]'), "6");
  check("work history", (await v("#workText")).split("\n"), ["Backend Engineer | Acme Tech Pvt Ltd | 2021-06 | ", "Software Engineer Intern | Globex Solutions | 2021-01 | 2021-05"]);
  check("education", (await v("#eduText")).replace(/\s+/g, " "), "B.Tech | Computer Science | JNTU Hyderabad | 2021 | 8.2");
  check("skills", await v("#skillsText"), "Java, Python, SQL, Spring Boot, FastAPI, Docker, AWS, Git");
  check("preferences untouched: expected CTC", await v('[data-path="extensions.expectedCTC"]'), "28 LPA");
  check("preferences untouched: notice period", await v('[data-path="extensions.noticePeriodDays"]'), "60");
  check("preferences untouched: authorized countries", await v('[data-path="extensions.authorizedCountries"]'), "IN");
  check("preferences untouched: gender", await v('[data-path="extensions.gender"]'), "female");
  check("years estimate is flagged for review", await page.$eval('[data-path="extensions.yearsExperience"]', (e) => e.classList.contains("check")), true);
  check("warnings list is shown", /Estimated from your job dates/.test(await page.textContent("#warnings")), true);
  const before = (await stored()).basics.name;
  check("draft is NOT saved until you click Save", before, "");
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 900, height: 1500 });
    await page.screenshot({ path: process.env.SHOT, fullPage: true });
  }

  console.log("\nSave, then the autofill pipeline sees the parsed profile");
  await page.click("#save");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Saved");
  const saved = await stored();
  check("saved name", saved.basics.name, "Ravi Kumar Reddy");
  check("saved work[0] is the current job", [saved.work[0].name, saved.work[0].position], ["Acme Tech Pvt Ltd", "Backend Engineer"]);
  check("saved work keeps the job description", /Spring Boot APIs serving 2M requests\/day/.test(saved.work[0].summary), true);
  check("saved education", saved.education[0].institution, "JNTU Hyderabad");
  check("saved skills count", saved.skills.length, 8);
  check("CTC preference survived", saved.extensions.expectedCTC, "28 LPA");

  console.log("\nStorage");
  const trail = await jp.api("GET", "/audit");
  check("audit trail has the parse event, without resume contents", [trail.some((e) => e.action === "parse"), ["ravi.reddy@example.com", "Acme", "Spring Boot"].some((t) => JSON.stringify(trail).includes(t))], [true, false]);
  const onDisk = Buffer.concat(fs.readdirSync(jp.home).filter((f) => fs.statSync(path.join(jp.home, f)).isFile()).map((f) => fs.readFileSync(path.join(jp.home, f)))).toString("latin1");
  check("nothing personal is readable in the backend's files", ["ravi.reddy", "Acme", "28 LPA", "Ravi_Kumar_Resume"].some((t) => onDisk.includes(t)), false);
  check("nothing personal is left in the browser's permanent storage", Object.keys(await jp.sw.evaluate(() => chrome.storage.local.get())), ["settings"]);

  console.log("\nMoving data from the old unencrypted version");
  await jp.api("DELETE", "/everything");
  await jp.sw.evaluate((p) => Promise.all([chrome.storage.session.clear(), chrome.storage.local.set({ profile: p, resume: { name: "old.pdf", type: "application/pdf", b64: "aGk=" }, auditLog: [{}] })]), { ...profile, basics: { ...profile.basics, name: "Old Data" } });
  await page.reload(); await says("resumeInfo", /old.pdf/);
  check("profile and resume moved to the encrypted store", [await v('[data-path="basics.name"]'), (await jp.api("GET", "/resume")).b64], ["Old Data", "aGk="]);
  check("the unencrypted copy is gone", Object.keys(await jp.sw.evaluate(() => chrome.storage.local.get())), ["settings"]);

  console.log("\nDelete all my data");
  page.on("dialog", (d) => d.accept("DELETE"));
  await page.click("#wipe"); await says("status", /All data deleted/);
  const after = await jp.api("GET", "/private");
  check("backend and browser are empty", [after.profile, after.resume_name, await jp.sw.evaluate(async () => Object.keys({ ...(await chrome.storage.local.get()), ...(await chrome.storage.session.get()) }))], [null, "", []]);
} finally {
  await jp.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
finish();
