// End-to-end for M4: real backend + real extension. Listings are pre-seeded, so no job board is contacted.
import { execFileSync } from "node:child_process";
import { backendDir, checker, py, start } from "./helpers.mjs";

const { check, finish } = checker();
const prepare = (home) => execFileSync(py, ["-c", `
import sys, time, pathlib
from app.jobstore import JobStore
s = JobStore(pathlib.Path(sys.argv[1]) / "jobs.sqlite3")
J = lambda i, t, loc, d, **k: {"external_id": str(i), "title": t, "company": "Foo", "location": loc, "remote": False, "url": "https://example.com/j", "apply_url": "https://example.com/apply", "posted_at": "2026-12-01T00:00:00Z", "description": d, **k}
s.save_jobs(s.add_source("greenhouse", "foo"), [
  J(1, "Backend Engineer", "Bengaluru, India", "Java, Spring Boot, Docker. 3+ years of experience", salary_min=2000000, salary_max=3000000, currency="INR"),
  J(2, "Frontend Engineer", "Pune, India", "React, TypeScript, Angular. 9+ years of experience"),
  J(3, "Backend Engineer", "Paris", "Java"),
  J(4, "Backend Engineer <img src=x onerror=window.__xss=1>", "Mumbai, India", "Cobol")], time.time())
`, home], { cwd: backendDir });
const profile = { basics: { name: "Ravi", email: "ravi@secret.com", phone: "999" }, skills: [{ name: "Java" }, { name: "Spring Boot" }, { name: "Docker" }], work: [{ position: "Backend Engineer", name: "Acme", summary: "" }], extensions: { yearsExperience: "4", expectedCTC: "28 LPA" } };
const jp = await start({ profile, prepare, connect: false });
const ctx = jp.context;
try {
  const page = await ctx.newPage();
  const sent = [];
  page.on("request", (r) => r.url().endsWith("/jobs/match") && sent.push(r.postData()));
  const url = `${jp.extension}/jobs.html`;
  const status = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector("#status").textContent), re, { timeout: 8000 });
  const titles = () => page.$$eval(".job .t", (e) => e.map((x) => x.firstChild.textContent));
  const go = async () => { await page.click("#go"); await page.waitForFunction(() => !document.querySelector("#go").disabled); };

  await page.goto(url); await status("token");
  check("asks for the backend token", true, true);
  await jp.configure();
  await page.goto(url); await page.waitForSelector(".src");
  check("board is listed with its job count", await page.textContent(".src span"), "foo (greenhouse, 4 jobs)");
  check("role is suggested from your current title", await page.inputValue("#roles"), "Backend Engineer");
  await page.fill("#roles", ""); await page.fill("#locations", "India"); await go();
  check("ranked best first; other countries hidden", (await titles())[0], "Backend Engineer");
  check("summary counts", (await page.textContent("#summary")).trim(), "3 of 4 jobs match. Hidden: 1 location.");
  check("best score is high", Number(await page.textContent(".score")) >= 95, true);
  check("reasons and salary are shown", /3 of the 3 named.*|INR 2,000,000/.test(await page.textContent(".job")), true);
  check("HTML in a job title stays text", [await page.evaluate(() => window.__xss ?? null), (await titles()).some((t) => t.includes("<img"))], [null, true]);
  check("no profile data travels with the request", sent.map((x) => Object.keys(JSON.parse(x))), [["filters"]]);
  await page.fill("#roles", "frontend"); await go();
  check("role filter", await titles(), ["Frontend Engineer"]);
  await page.fill("#board", "https://www.naukri.com/foo"); await page.click("#add"); await status("does not allow automated access");
  check("Naukri is refused with an explanation", true, true);
  await page.fill("#board", "https://jobs.lever.co/bar"); await page.click("#add"); await page.waitForFunction(() => document.querySelectorAll(".src").length === 2);
  check("board added from a link", (await page.$$eval(".src span", (e) => e.map((x) => x.textContent))).includes("bar (lever, 0 jobs)"), true);
  await page.click(".src:has-text('bar') button"); await page.waitForFunction(() => document.querySelectorAll(".src").length === 1);
  check("board removed", true, true);
  await page.reload(); await page.waitForSelector(".src");
  check("filters are remembered", [await page.inputValue("#roles"), await page.inputValue("#locations")], ["frontend", "India"]);
  if (process.env.SHOT) { await page.fill("#roles", ""); await go(); await page.setViewportSize({ width: 960, height: 1050 }); await page.screenshot({ path: process.env.SHOT }); }
} finally {
  await jp.close();
}
finish();
