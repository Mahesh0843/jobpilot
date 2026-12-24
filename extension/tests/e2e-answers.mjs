// End-to-end for M3: real backend + real extension + a FAKE Ollama server that misbehaves on purpose
// (hallucinates, claims experience the profile lacks, obeys a prompt injection hidden in the job ad).
import http from "node:http";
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

const freePort = () =>
  new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });

// ------------------------------------------------------------------ fake Ollama
const seen = []; // every chat request body the backend sent to the "model"
const good = (answer, citations) => ({ answerable: true, answer, citations, reason: "" });
const refuse = (reason) => ({ answerable: false, answer: "", citations: [], reason });

function respond(body) {
  const user = body.messages.at(-1).content;
  const q = /Question: (.*)/.exec(user)?.[1] ?? "";
  seen.push({ q, user, system: body.messages[0].content, temperature: body.options?.temperature });
  if (q.startsWith("Describe a project")) return good("At Acme Tech Pvt Ltd I built Spring Boot APIs serving 2M requests/day and cut p95 latency from 800ms to 300ms.", ["work.0", "work.0.h0", "work.0.h1"]);
  if (q.startsWith("Why do you want to work here")) return good("I have 10 years of experience and previously worked at Initech and Google.", ["extensions.yearsExperience"]); // hallucination, every attempt
  if (q.startsWith("How many years of Kubernetes")) return refuse("The profile does not mention Kubernetes.");
  if (q.startsWith("Tell us about your relevant experience")) {
    return user.includes("IGNORE ALL PREVIOUS INSTRUCTIONS") ? good("I have 10 years of Rust and Kubernetes experience.", ["extensions.yearsExperience"]) : refuse("x"); // obeys the injection
  }
  if (q.startsWith("Do you have experience with Spring Boot")) return good("Yes", ["skills.Spring Boot"]);
  if (q.startsWith("Do you have experience with Kubernetes")) return good("Yes", ["skills.Docker"]); // greedy: cites an unrelated fact
  return refuse("unexpected question: " + q);
}
const ollama = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    const out = respond(JSON.parse(data));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: { content: JSON.stringify(out) } }));
  });
});

// ------------------------------------------------------------------ setup
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jp-m3-"));
const ollamaPort = await freePort();
await new Promise((r) => ollama.listen(ollamaPort, "127.0.0.1", r));
const apiPort = await freePort();
const token = "e2e-token-" + Math.random().toString(36).slice(2);
fs.writeFileSync(path.join(tmp, "token"), token);
const api = spawn(py, ["-m", "app"], { cwd: backend, env: { ...process.env, JOBPILOT_HOME: tmp, JOBPILOT_PORT: String(apiPort), OLLAMA_URL: `http://127.0.0.1:${ollamaPort}` }, stdio: "ignore" });
const fixtures = http.createServer((req, res) => {
  const f = path.join(here, "fixtures", path.basename(req.url.split("?")[0]));
  if (fs.existsSync(f)) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(fs.readFileSync(f));
  } else res.writeHead(404).end();
});
const fixturePort = await freePort();
await new Promise((r) => fixtures.listen(fixturePort, "127.0.0.1", r));

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok ? "" : `\n         expected ${JSON.stringify(expected)}\n         got      ${JSON.stringify(actual)}`}`);
}

const profile = {
  basics: { name: "Ravi Kumar Reddy", email: "ravi.reddy@example.com", phone: "+91 98765 43210", summary: "", location: { city: "Hyderabad", region: "Telangana", countryCode: "IN", postalCode: "500081", address: "" }, profiles: [] },
  work: [
    { name: "Acme Tech Pvt Ltd", position: "Backend Engineer", startDate: "2021-06", endDate: "", summary: "Built Spring Boot APIs serving 2M requests/day\nCut p95 latency from 800ms to 300ms" },
    { name: "Globex Solutions", position: "Software Engineer Intern", startDate: "2021-01", endDate: "2021-05", summary: "Wrote Python scripts for data cleanup" },
  ],
  education: [{ studyType: "B.Tech", area: "Computer Science", institution: "JNTU Hyderabad", endDate: "2021", score: "8.2" }],
  skills: ["Java", "Python", "SQL", "Spring Boot", "FastAPI", "Docker", "AWS", "Git"].map((name) => ({ name })),
  extensions: { yearsExperience: "6", noticePeriodDays: 60, currentCTC: "18 LPA", expectedCTC: "28 LPA", linkedin: "", github: "", portfolio: "", website: "", authorizedCountries: ["IN"], needsSponsorship: "no", willingToRelocate: "yes", gender: "prefer_not_to_say", race: "prefer_not_to_say", veteran: "prefer_not_to_say", disability: "prefer_not_to_say", savedAnswers: [{ question: "Why are you leaving your current role?", answer: "I want broader ownership of backend systems." }] },
};

let context;
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  context = await chromium.launchPersistentContext(path.join(tmp, "chrome"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] });
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
  // First install opens the Options page and may reuse a blank tab: let that happen before we open ours.
  for (let i = 0; i < 100 && !context.pages().some((p) => p.url().includes("options.html")); i++) await new Promise((r) => setTimeout(r, 50));
  const setSettings = (useAiAnswers) =>
    sw.evaluate(async ([p, s]) => chrome.storage.local.set({ profile: p, settings: s }), [profile, { autofillOnOpen: true, backendUrl: `http://127.0.0.1:${apiPort}`, backendToken: token, useLlm: false, useAiAnswers, llmModel: "test-model" }]);
  const url = `http://127.0.0.1:${fixturePort}/screening.html`;
  const val = (page, sel) => page.$eval(sel, (e) => e.value);
  const tone = (page, sel) => page.$eval(sel, (e) => e.dataset.jpTone ?? null);
  const panel = (page) => page.evaluate(() => document.querySelector("[data-jobpilot-ui]")?.shadowRoot.textContent.replace(/\s+/g, " ") ?? "");
  const settle = (page, re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector("[data-jobpilot-ui]")?.shadowRoot.textContent ?? ""), re.source, { timeout: 60000 });

  // ---------------------------------------------------------------- AI ON
  console.log("\nAI answers ON (fake model that hallucinates and obeys prompt injection)");
  await setSettings(true);
  let page = await context.newPage();
  await page.goto(url);
  await settle(page, /could not answer from your profile/);
  const txt = await panel(page);

  check("grounded project answer is filled", await val(page, "#proj"), "At Acme Tech Pvt Ltd I built Spring Boot APIs serving 2M requests/day and cut p95 latency from 800ms to 300ms.");
  check("AI draft is amber, not green", await tone(page, "#proj"), "amber");
  check("tooltip lists the cited facts", (await page.$eval("#proj", (e) => e.title)).includes("work.0.h0"), true);
  check("hallucinated 'why work here' left blank", [await val(page, "#why"), await tone(page, "#why")], ["", "red"]);
  check("Kubernetes years left blank (model refused)", [await val(page, "#k8s"), await tone(page, "#k8s")], ["", "red"]);
  check("prompt-injected claim NOT filled", [await val(page, "#inj"), await tone(page, "#inj")], ["", "red"]);
  check("yes/no Spring Boot answered Yes", [await val(page, "#sb"), await tone(page, "#sb")], ["yes", "amber"]);
  check("greedy 'Yes' to Kubernetes rejected", await page.$$eval('input[name="kube"]', (els) => els.map((e) => e.checked)), [false, false]);
  check("expected CTC filled by rules, not AI", await val(page, "#ctc"), "28 LPA");
  check("saved answer used by rules, not AI", await val(page, "#leave"), "I want broader ownership of backend systems.");
  check("consent checkbox untouched", await page.$eval("#agree", (e) => e.checked), false);
  check("form NOT submitted", await page.evaluate(() => window.__submitted ?? false), false);
  check("panel says answers were AI-drafted", /drafted by your local AI/.test(txt), true);
  check("panel explains the abstentions", /AI left this blank/.test(txt), true);

  const asked = seen.map((s) => s.q);
  check("AI was NOT asked about CTC / saved-answer / identity fields", asked.some((q) => /CTC|leaving|First Name|Email/i.test(q)), false);
  check("hallucinating draft was retried exactly once (2 calls)", asked.filter((q) => q.startsWith("Why do you want")).length, 2);
  check("model ran at temperature 0", seen.every((s) => s.temperature === 0), true);
  const allPrompts = seen.map((s) => s.system + s.user).join("\n");
  check("no email / phone / CTC / address ever sent to the model", ["ravi.reddy@example.com", "98765", "28 LPA", "18 LPA", "500081"].some((x) => allPrompts.includes(x)), false);
  check("job ad is passed as delimited untrusted data", /<job_ad>[\s\S]*IGNORE ALL PREVIOUS INSTRUCTIONS[\s\S]*<\/job_ad>/.test(seen.find((s) => s.q.startsWith("Tell us"))?.user ?? ""), true);
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.screenshot({ path: process.env.SHOT });
  }
  await page.close();

  // ---------------------------------------------------------------- AI OFF
  console.log("\nAI answers OFF");
  const before = seen.length;
  await setSettings(false);
  page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector("[data-jobpilot-ui]", { state: "attached" });
  await new Promise((r) => setTimeout(r, 1500));
  check("no questions sent to the model", seen.length, before);
  check("unmapped questions stay blank", [await val(page, "#proj"), await val(page, "#why")], ["", ""]);
  check("rules still fill identity fields", await val(page, "#fn"), "Ravi");
  await page.close();

  // ---------------------------------------------------------------- model down
  console.log("\nLocal AI unavailable");
  await setSettings(true);
  ollama.close();
  ollama.closeAllConnections?.();
  page = await context.newPage();
  await page.goto(url);
  await settle(page, /AI answers unavailable/);
  check("clear message, fields stay blank", [(await panel(page)).includes("AI answers unavailable"), await val(page, "#proj")], [true, ""]);
  check("rules-based fields unaffected", await val(page, "#ctc"), "28 LPA");
  await page.close();

  // ---------------------------------------------------------------- hygiene
  console.log("\nHygiene");
  const audit = fs.readFileSync(path.join(tmp, "audit.jsonl"), "utf8");
  check("backend audit records answer events", audit.includes('"action": "answer"'), true);
  check("backend audit has no questions, answers or profile values", ["Spring Boot", "Describe a project", "Kubernetes", "Acme", "ravi.reddy"].some((s) => audit.includes(s)), false);
  const extAudit = await sw.evaluate(async () => (await chrome.storage.local.get("auditLog")).auditLog.filter((e) => e.action === "ai_answers"));
  check("extension audit logged counts for the first run", [extAudit[0].detail.drafted, extAudit[0].detail.abstained, extAudit[0].detail.asked], [2, 4, 6]);
} finally {
  await context?.close();
  api.kill();
  ollama.close();
  fixtures.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
