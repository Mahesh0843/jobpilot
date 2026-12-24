// End-to-end for M1: real backend + real extension. Uploads a real PDF, clicks Parse, checks the form.
// Requires: backend venv (cd ../backend && python3 -m venv --system-site-packages .venv && .venv/bin/pip install fastapi httpx)
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require("/opt/node-tools/node_modules/playwright");
}
const { chromium } = playwright;

const dist = path.resolve(here, "../dist");
const backend = path.resolve(here, "../../backend");
const py = path.join(backend, ".venv/bin/python");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jp-m1-"));
const resumePath = path.join(tmp, "Ravi_Kumar_Resume.pdf");
execFileSync(py, ["-c", `from tests.samples import RESUME_A, make_pdf; open(${JSON.stringify(resumePath)},'wb').write(make_pdf(RESUME_A))`], { cwd: backend });

const port = await new Promise((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => res(p));
  });
});
const token = "e2e-token-" + Math.random().toString(36).slice(2);
fs.writeFileSync(path.join(tmp, "token"), token);
const server = spawn(py, ["-m", "app"], { cwd: backend, env: { ...process.env, JOBPILOT_HOME: tmp, JOBPILOT_PORT: String(port) }, stdio: "ignore" });

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok ? "" : `\n         expected ${JSON.stringify(expected)}\n         got      ${JSON.stringify(actual)}`}`);
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("backend did not start");
}

const userData = path.join(tmp, "chrome");
let context;
try {
  await waitForServer();
  context = await chromium.launchPersistentContext(userData, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
  // First install opens the Options page and may reuse a blank tab: let that happen before we open ours.
  for (let i = 0; i < 100 && !context.pages().some((p) => p.url().includes("options.html")); i++) await new Promise((r) => setTimeout(r, 50));
  const extId = new URL(sw.url()).host;

  // Pre-existing preferences that parsing must never overwrite.
  await sw.evaluate(async () => {
    await chrome.storage.local.set({
      profile: {
        basics: { name: "", email: "", phone: "", summary: "", location: { city: "", region: "", countryCode: "", postalCode: "", address: "" }, profiles: [] },
        work: [{ name: "", position: "", startDate: "", endDate: "", summary: "" }],
        education: [], skills: [],
        extensions: { expectedCTC: "28 LPA", noticePeriodDays: 60, authorizedCountries: ["IN"], gender: "female", savedAnswers: [{ question: "Why us?", answer: "Because." }] },
      },
    });
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/options.html`);
  const v = (sel) => page.$eval(sel, (e) => e.value);

  console.log("\nParse without a token / backend down");
  await page.setInputFiles("#resume", resumePath);
  await page.waitForFunction(() => document.querySelector("#resumeInfo").textContent.includes("Ravi_Kumar_Resume.pdf"));
  await page.fill("#backendUrl", `http://127.0.0.1:${port}`);
  await page.click("#parse");
  check("asks for the token", await page.textContent("#parseStatus"), "Paste the backend token first.");
  await page.fill("#backendToken", "wrong-token");
  await page.click("#parse");
  await page.waitForFunction(() => /token/i.test(document.querySelector("#parseStatus").textContent) && !/Parsing/.test(document.querySelector("#parseStatus").textContent));
  check("wrong token is rejected with a clear message", /Missing or wrong token/.test(await page.textContent("#parseStatus")), true);

  console.log("\nParse with the right token");
  await page.fill("#backendToken", token);
  await page.click("#parse");
  await page.waitForFunction(() => document.querySelector("#parseStatus").textContent.startsWith("Draft loaded"), null, { timeout: 15000 });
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
  const before = await sw.evaluate(async () => (await chrome.storage.local.get("profile")).profile.basics.name);
  check("draft is NOT saved until you click Save", before, "");
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 900, height: 1500 });
    await page.screenshot({ path: process.env.SHOT, fullPage: true });
  }

  console.log("\nSave, then the autofill pipeline sees the parsed profile");
  await page.click("#save");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Saved");
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get("profile")).profile);
  check("saved name", saved.basics.name, "Ravi Kumar Reddy");
  check("saved work[0] is the current job", [saved.work[0].name, saved.work[0].position], ["Acme Tech Pvt Ltd", "Backend Engineer"]);
  check("saved work keeps the job description", /Spring Boot APIs serving 2M requests\/day/.test(saved.work[0].summary), true);
  check("saved education", saved.education[0].institution, "JNTU Hyderabad");
  check("saved skills count", saved.skills.length, 8);
  check("CTC preference survived", saved.extensions.expectedCTC, "28 LPA");

  console.log("\nBackend hygiene");
  const audit = fs.readFileSync(path.join(tmp, "audit.jsonl"), "utf8");
  check("audit log has the parse event", audit.includes('"action": "parse"'), true);
  check("audit log contains no resume contents", ["ravi.reddy@example.com", "Acme", "Spring Boot"].some((s) => audit.includes(s)), false);
} finally {
  await context?.close();
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
