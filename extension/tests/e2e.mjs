// End-to-end: loads the built extension into real Chromium and fills the fixture forms.
// Run: npm run e2e   (builds with DEV=1 so the extension also runs on http://127.0.0.1)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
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
const fixtures = path.resolve(here, "fixtures");

const server = http.createServer((req, res) => {
  const f = path.join(fixtures, path.basename(req.url.split("?")[0]));
  if (fs.existsSync(f)) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(fs.readFileSync(f));
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = {
  basics: {
    name: "Ravi Kumar Reddy",
    email: "ravi@example.com",
    phone: "+91 9800000010",
    summary: "",
    location: { city: "Hyderabad", region: "Telangana", countryCode: "IN", postalCode: "500081", address: "" },
    profiles: [],
  },
  work: [{ name: "Acme Tech", position: "Backend Engineer", startDate: "2021-06", endDate: "", summary: "" }],
  education: [],
  skills: [],
  extensions: {
    yearsExperience: "4",
    noticePeriodDays: 60,
    currentCTC: "18 LPA",
    expectedCTC: "28 LPA",
    linkedin: "https://linkedin.com/in/ravi",
    github: "",
    portfolio: "",
    website: "",
    authorizedCountries: ["IN"],
    needsSponsorship: "no",
    willingToRelocate: "yes",
    gender: "prefer_not_to_say",
    race: "prefer_not_to_say",
    veteran: "prefer_not_to_say",
    disability: "prefer_not_to_say",
    savedAnswers: [{ question: "Why are you leaving your current role?", answer: "I want broader ownership of backend systems." }],
  },
};
const resume = { name: "Ravi_Kumar.pdf", type: "application/pdf", b64: Buffer.from("%PDF-1.4 fake resume for tests").toString("base64") };

let failed = 0;
let passed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok ? "" : `\n         expected ${JSON.stringify(expected)}\n         got      ${JSON.stringify(actual)}`}`);
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "jp-e2e-"));
const context = await chromium.launchPersistentContext(userData, {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});

try {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(async ([p, r]) => chrome.storage.local.set({ profile: p, resume: r }), [profile, resume]);

  async function open(file) {
    const page = await context.newPage();
    await page.goto(`${base}/${file}`);
    await page.waitForSelector("[data-jobpilot-ui]", { state: "attached", timeout: 10000 });
    return page;
  }
  const val = (page, sel) => page.$eval(sel, (e) => e.value);
  const tone = (page, sel) => page.$eval(sel, (e) => e.dataset.jpTone ?? null);
  const panel = (page) => page.evaluate(() => document.querySelector("[data-jobpilot-ui]").shadowRoot.textContent.replace(/\s+/g, " "));

  // ------------------------------------------------------------------ Greenhouse-style
  console.log("\nGreenhouse-style form");
  {
    const page = await open("greenhouse-like.html");
    check("first name", await val(page, "#first_name"), "Ravi");
    check("last name", await val(page, "#last_name"), "Kumar Reddy");
    check("email", await val(page, "#email"), "ravi@example.com");
    check("phone", await val(page, "#phone"), "+91 9800000010");
    check("resume attached", await page.$eval("#resume", (e) => e.files[0]?.name ?? null), "Ravi_Kumar.pdf");
    check("cover letter NOT attached", await page.$eval("#cover_letter", (e) => e.files.length), 0);
    check("linkedin", await val(page, "#q1"), "https://linkedin.com/in/ravi");
    check("current company", await val(page, "#q2"), "Acme Tech");
    check("expected CTC", await val(page, "#q3"), "28 LPA");
    check("notice period (number input)", await val(page, "#q4"), "60");
    check("authorized in India = Yes", await val(page, "#auth_in"), "1");
    check("authorized in India is amber", await tone(page, "#auth_in"), "amber");
    check("authorized in US left blank", await val(page, "#auth_us"), "");
    check("authorized in US flagged red", await tone(page, "#auth_us"), "red");
    check("sponsorship radio = no", await page.$eval('input[name="sponsor"][value="no"]', (e) => e.checked), true);
    check("sponsorship radio yes untouched", await page.$eval('input[name="sponsor"][value="yes"]', (e) => e.checked), false);
    check("kubernetes years NOT invented", await val(page, "#k8s"), "");
    check("kubernetes flagged red", await tone(page, "#k8s"), "red");
    check("'why here' left blank + red", [await val(page, "#why"), await tone(page, "#why")], ["", "red"]);
    check("saved answer used (amber)", [await val(page, "#leave"), await tone(page, "#leave")], ["I want broader ownership of backend systems.", "amber"]);
    check("gender = decline", await val(page, "#gender"), "3");
    check("veteran = don't wish to answer", await val(page, "#vet"), "3");
    check("disability = do not want to answer", await val(page, "#dis"), "3");
    check("consent checkbox NOT ticked", await page.$eval("#consent", (e) => e.checked), false);
    check("consent flagged red", await tone(page, "#consent"), "red");
    check("form NOT submitted", await page.evaluate(() => window.__submitted ?? false), false);
    const txt = await panel(page);
    check("panel lists Kubernetes under 'needs you'", /Kubernetes/.test(txt), true);
    check("panel says it never clicks Submit", /never clicks Submit/.test(txt), true);
    if (process.env.SHOT) {
      await page.setViewportSize({ width: 1000, height: 1250 });
      await page.screenshot({ path: process.env.SHOT });
    }
    await page.close();
  }

  // ------------------------------------------------------------------ Lever-style
  console.log("\nLever-style form");
  {
    const page = await open("lever-like.html");
    check("resume attached", await page.$eval('input[name="resume"]', (e) => e.files[0]?.name ?? null), "Ravi_Kumar.pdf");
    check("full name", await val(page, 'input[name="name"]'), "Ravi Kumar Reddy");
    check("email", await val(page, 'input[name="email"]'), "ravi@example.com");
    check("current company", await val(page, 'input[name="org"]'), "Acme Tech");
    check("linkedin via urls[LinkedIn]", await val(page, 'input[name="urls[LinkedIn]"]'), "https://linkedin.com/in/ravi");
    check("github empty in profile -> blank + red", [await val(page, 'input[name="urls[GitHub]"]'), await tone(page, 'input[name="urls[GitHub]"]')], ["", "red"]);
    check("notice period custom question", await val(page, 'input[name="cards[a1b2][field0]"]'), "60 days");
    check("salary expectations", await val(page, 'input[name="cards[a1b2][field1]"]'), "28 LPA");
    check("relocate radio = Yes", await page.$eval('input[name="cards[a1b2][field2]"][value="Yes"]', (e) => e.checked), true);
    check("'describe a project' left blank + red", [await val(page, 'textarea[name="cards[a1b2][field3]"]'), await tone(page, 'textarea[name="cards[a1b2][field3]"]')], ["", "red"]);
    check("form NOT submitted", await page.evaluate(() => window.__submitted ?? false), false);
    await page.close();
  }

  // ------------------------------------------------------------------ Multi-step generic form
  console.log("\nMulti-step generic form (step 2 appears later)");
  {
    const page = await open("multistep.html");
    check("step 1 name", await val(page, "#n"), "Ravi Kumar Reddy");
    check("step 1 e-mail", await val(page, "#e"), "ravi@example.com");
    check("step 1 mobile", await val(page, "#p"), "+91 9800000010");
    await page.click("#next");
    await page.waitForSelector("#step2", { state: "visible" });
    await page.waitForFunction(() => document.querySelector("#c").value !== "", null, { timeout: 8000 });
    check("step 2 city filled after reveal", await val(page, "#c"), "Hyderabad");
    check("step 2 notice select", await val(page, "#np"), "60 days");
    check("password field never touched", await val(page, "#pw"), "");
    check("panel tells user to enter password", /password/i.test(await panel(page)), true);
    check("form NOT submitted", await page.evaluate(() => window.__submitted ?? false), false);
    await page.close();
  }
} finally {
  await context.close();
  server.close();
  fs.rmSync(userData, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
