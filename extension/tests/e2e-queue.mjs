// End-to-end for M5: find jobs -> queue -> background pre-fill -> review -> submit yourself -> next job.
import { execFileSync } from "node:child_process";
import { backendDir, checker, panelSays, panelText, py, start, val } from "./helpers.mjs";

const profile = { basics: { name: "Ravi Kumar", email: "ravi@example.com", phone: "+91 9800000010", location: { city: "Hyderabad", region: "Telangana", countryCode: "IN" } }, skills: [{ name: "Java" }], work: [{ position: "Engineer", name: "Acme", summary: "" }], extensions: { needsSponsorship: "no" } };
const resume = { name: "Ravi.pdf", type: "application/pdf", b64: Buffer.from("%PDF fake").toString("base64") };
const { check, finish } = checker();
// Autofill on opening is OFF: preparing from the queue must work anyway.
const jp = await start({ profile, resume, settings: { autofillOnOpen: false } });
const seed = (rows) => execFileSync(py, ["-c", `
import json, pathlib, sys, time
from app.jobstore import JobStore
s = JobStore(pathlib.Path(sys.argv[1]) / "jobs.sqlite3")
s.save_jobs(s.add_source("greenhouse", "foo"), [{"external_id": str(i), "title": t, "company": "Foo", "location": "Pune, India", "remote": False, "url": u, "apply_url": u, "posted_at": "", "description": d} for i, t, u, d in json.loads(sys.argv[2])], time.time())
`, jp.home, JSON.stringify(rows)], { cwd: backendDir });
const u = (page, n) => `${jp.base}/${page}?job=${1000000 + n}`;
const J = "Java"; // more matching words = higher score, which fixes the order
seed([
  [1, "Simple Engineer", u("simple.html", 1), `${J}, Docker`], [2, "Dropdown Engineer", u("combobox.html", 2), `${J}, Docker, AWS`], [3, "Login Engineer", u("login.html", 3), `${J}, Docker, AWS, SQL`],
  [4, "Closed Engineer", u("closed.html", 4), `${J}, Docker, AWS, SQL, Go, Kafka`], [5, "Second Engineer", u("simple.html", 5), `${J}, Docker, AWS, SQL, Go, Kafka, Redis`],
  [6, "Sixth Engineer", u("simple.html", 6), `${J}, Docker, AWS, SQL, Go, Kafka, Redis, Azure`], [7, "Unrelated Chef", u("simple.html", 7), "Cooking"]]);
const until = async (fn, ms = 12000) => { let r; for (const t = Date.now(); Date.now() - t < ms; ) { if ((r = await fn().catch(() => null))) return r; await new Promise((x) => setTimeout(x, 150)); } return r; };
const app = async (title) => (await jp.api("GET", "/applications")).find((a) => a.title === title);
const tabOf = (n) => jp.context.pages().find((p) => p.url().includes(`job=${1000000 + n}`));
try {
  console.log("\nAdding jobs");
  const jobs = await jp.context.newPage();
  await jobs.goto(`${jp.extension}/jobs.html`); await jobs.waitForSelector(".src");
  await jobs.fill("#roles", ""); await jobs.click("#go"); await jobs.waitForSelector(".job");
  await jobs.fill("#min", "30"); await jobs.click("#addAll"); await jobs.waitForFunction(() => /added/.test(document.querySelector("#bulkStatus").textContent));
  check("adds every job at or above the score, not the poor match", (await jobs.textContent("#bulkStatus")).trim(), "6 added to your queue.");
  check("queued jobs are marked", await jobs.$$eval(".job", (e) => e.filter((x) => /In your queue/.test(x.textContent)).length), 6);
  await jobs.click("#go"); await jobs.waitForFunction(() => !document.querySelector("#go").disabled); await jobs.click("#addAll");
  check("the same jobs cannot be added twice", (await until(async () => /No new jobs/.test(await jobs.textContent("#bulkStatus")) && "ok")), "ok");

  console.log("\nPreparing in the background");
  const q = await jp.context.newPage();
  await q.goto(`${jp.extension}/queue.html`); await q.waitForSelector(".job");
  const state = (t) => q.evaluate((x) => [...document.querySelectorAll(".job")].find((e) => e.textContent.includes(x))?.querySelector(".state").textContent ?? "gone", t);
  const reach = (t, re) => until(async () => re.test(await state(t)) && (await state(t)));
  check("best matches first", (await q.$$eval(".job .t", (e) => e.map((x) => x.textContent)))[0], "Simple Engineer");
  check("the resume is not attached unless you ask", await q.isChecked("#attach"), false);
  await q.selectOption("#n", "5"); await q.click("#prepare"); await q.waitForFunction(() => !document.querySelector("#prepare").disabled, null, { timeout: 20000 });
  await q.click("#prepare"); await q.waitForFunction(() => /At most 5/.test(document.querySelector("#status").textContent));
  check("never more than five forms open", jp.context.pages().filter((p) => p.url().includes("job=")).length, 5);
  check("one open question left", await reach("Simple Engineer", /1 field/), "Needs you: 1 field (4 filled)");
  check("dropdowns are filled in a background tab", await reach("Dropdown Engineer", /field/), "Needs you: 2 fields (6 filled, 1 to check)");
  check("login page", await reach("Login Engineer", /sign in/), "Needs you: sign in or create an account");
  check("closed job", (await reach("Closed Engineer", /no form/))?.slice(0, 25), "Needs you: no form found.");
  check("the sixth job waits", await state("Sixth Engineer"), "Waiting");
  check("nothing was submitted or recorded as submitted", (await jp.api("GET", "/applications")).every((a) => a.status === "queued"), true);

  console.log("\nReviewing");
  await q.locator(".job", { hasText: "Simple Engineer" }).getByRole("button", { name: "Review" }).click();
  const one = tabOf(1);
  await panelSays(one, /Review: Simple Engineer/);
  check("the panel shows the job and what is left in the queue", /5 more in your queue/.test(await panelText(one)), true);
  await one.locator("[data-jobpilot-ui]").getByRole("button", { name: "Which team interests you" }).click();
  check("clicking an open question jumps to it", await one.evaluate(() => document.activeElement.id), "q");
  await one.keyboard.type("Platform"); await one.fill("#ln", "Kumar R.");
  await panelSays(one, /0 needs you/);
  check("the queue updates as you answer", await reach("Simple Engineer", /Ready/), "Ready to review (3 filled)");
  await one.locator("[data-jobpilot-ui]").getByRole("button", { name: "Re-run" }).click(); await one.waitForTimeout(1800);
  check("Re-run keeps everything you typed", [await val(one, "#ln"), await val(one, "#q"), await val(one, "#fn")], ["Kumar R.", "Platform", "Ravi"]);
  await one.locator("[data-jobpilot-ui]").getByRole("button", { name: "Go to Submit" }).click(); await one.waitForTimeout(500);
  check("'Go to Submit' only points at the button", [one.url().includes("simple.html"), await one.$eval("form button", (e) => e.style.outline.includes("3px"))], [true, true]);

  console.log("\nSubmitting (your click) and moving on");
  await one.click("form button"); await one.waitForURL(/thanks/); await panelSays(one, /Submitted: Simple Engineer/);
  const a = await app("Simple Engineer");
  check("the queued job became the submitted record", [a.status, a.company, a.score > 0], ["submitted", "Foo", true]);
  check("a phone number the site reformatted is still from your profile; your edits are yours", a.answers.filter((x) => /Phone|Last|First/.test(x.label)).map((x) => [x.value, x.source]), [["Ravi", "profile"], ["Kumar R.", "you"], ["+91 98000 00010", "profile"]]);
  check("it left the queue", await until(async () => (await state("Simple Engineer")) === "gone" && "gone"), "gone");
  const active = () => jp.sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id);
  const tabs = () => jp.sw.evaluate(async () => (await chrome.storage.session.get("queueTabs")).queueTabs);
  await one.locator("[data-jobpilot-ui]").getByRole("button", { name: "Next job" }).click();
  const second = (await tabs()).filter((t) => !t.submitted).sort((x, y) => x.openedAt - y.openedAt)[0];
  check("'Next job' goes to the next prepared form", !!(await until(async () => (await active()) === second.tab)), true);
  await q.bringToFront(); await q.locator(".job", { hasText: "Closed Engineer" }).getByRole("button", { name: "Skip" }).click();
  check("Skip removes the job and closes its tab", [await until(async () => (await state("Closed Engineer")) === "gone" && "gone"), await until(async () => !tabOf(4) && "closed"), (await app("Closed Engineer")).status], ["gone", "closed", "skipped"]);

  console.log("\nResume, only when you ask for it");
  check("not attached in any prepared form so far", await tabOf(2).evaluate(() => document.querySelectorAll("input[type=file]").length), 0);
  seed([[8, "Resume Engineer", u("apply.html", 8), J]]);
  const id = await jp.api("POST", "/jobs/match", {}).then((r) => r.jobs.find((j) => j.title === "Resume Engineer").id);
  await jp.api("POST", "/queue", { job_ids: [id], scores: { [id]: 99 } });
  await q.reload(); await q.waitForSelector(".job"); await q.check("#attach"); await q.selectOption("#n", "1"); await q.click("#prepare");
  check("attached when the box is ticked", await until(async () => tabOf(8).evaluate(() => document.getElementById("cv").files[0]?.name)), "Ravi.pdf");

  console.log("\nJob pages cannot control the queue");
  const reply = await jp.sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: "http://127.0.0.1/*combobox*" });
    const go = () => Promise.race([chrome.runtime.sendMessage({ type: "jp-q-prepare", ids: ["x"] }).then((r) => r ?? "ignored", () => "ignored"), new Promise((r) => setTimeout(() => r("ignored"), 1500))]);
    return (await chrome.scripting.executeScript({ target: { tabId: t.id }, func: go }))[0].result;
  });
  check("their requests are ignored", reply, "ignored");
  if (process.env.SHOT) { await q.setViewportSize({ width: 960, height: 720 }); await q.screenshot({ path: process.env.SHOT }); }
} finally {
  await jp.close();
}
finish();
