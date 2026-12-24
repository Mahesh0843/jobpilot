// End-to-end: hostile pages cannot trigger or read anything private, and every submission is recorded exactly.
import { checker, panelSays, start, val } from "./helpers.mjs";

const profile = { basics: { name: "Ravi Kumar", email: "ravi@example.com", phone: "" }, extensions: { expectedCTC: "28 LPA" } };
const resume = { name: "Ravi.pdf", type: "application/pdf", b64: Buffer.from("%PDF fake").toString("base64") };
const { check, finish } = checker();
const jp = await start({ profile, resume });
const apps = () => jp.api("GET", "/applications");
const until = async (fn, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; ) { const r = await fn(); if (r) return r; await new Promise((x) => setTimeout(x, 150)); } return null; };
try {
  console.log("\nA hostile page");
  let page = await jp.context.newPage();
  await page.goto(`${jp.base}/apply.html`);
  await panelSays(page, /Attach resume/);
  await page.waitForFunction(() => window.tries > 10);
  check("page scripts cannot press 'Attach resume'", await page.evaluate(() => [window.stolen.length, document.getElementById("cv").files.length]), [0, 0]);
  const reach = await jp.sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: "http://127.0.0.1/*" });
    const read = () => { try { return Promise.race([chrome.storage.local.get().then((x) => Object.keys(x)), new Promise((r) => setTimeout(() => r("no answer"), 1000))]).catch(() => "denied"); } catch { return "denied"; } };
    return (await chrome.scripting.executeScript({ target: { tabId: t.id }, func: read }))[0].result;
  });
  check("scripts inside job pages cannot read the token or settings", reach, "denied");

  console.log("\nRecording a multi-step application");
  await page.evaluate(() => (window.allowed = true));
  await page.click("[data-jobpilot-ui] #resume");
  await page.waitForFunction(() => document.getElementById("cv").files.length === 1);
  await page.fill("#ctc", "30 LPA"); // you change a filled answer
  await page.click("#next");
  await page.fill("#why", "I like the product."); await page.selectOption("#src", "7"); await page.fill("#pw", "hunter2-secret"); await page.check("#ok");
  check("nothing is recorded before Submit", await apps(), []);
  await page.click("#go"); await page.waitForURL(/thanks/);
  const [a] = (await until(async () => ((await apps())[0]?.status === "submitted" ? apps() : null))) ?? (await apps());
  check("recorded, and confirmed by the thank-you page", [a.status, a.title, a.company], ["submitted", "Engineer", "Initech"]);
  check("exact answers from every step, with who wrote them", a.answers.map((x) => [x.label, x.value, x.source]), [
    ["First Name", "Ravi", "profile"], ["Email", "ravi@example.com", "profile"], ["Expected CTC", "30 LPA", "you"], ["Resume", "Ravi.pdf", "profile"],
    ["Why us?", "I like the product.", "you"], ["How did you hear about us?", "A friend", "you"], ["I agree", "I agree", "you"]]);
  check("passwords are never recorded", JSON.stringify(a).includes("hunter2"), false);

  console.log("\nBackend stopped while you apply");
  await jp.stopBackend();
  await page.goto(`${jp.base}/screening.html`);
  await page.waitForFunction(() => document.getElementById("fn").value === "Ravi");
  check("autofill still works from memory", await val(page, "#em"), "ravi@example.com");
  await page.check("#agree"); for (const id of ["proj", "why", "k8s", "inj"]) await page.fill("#" + id, "x");
  await page.click("#submit"); await panelSays(page, /not saved to your history yet/);
  await jp.startBackend();
  await page.goto(`${jp.base}/apply.html`); // any later activity retries what is waiting
  check("saved once the backend is back", (await until(async () => (await apps()).length === 2 && (await apps())))?.map((x) => x.status).sort(), ["submit_clicked", "submitted"]);

  console.log("\nApplications page");
  page = await jp.context.newPage();
  await page.goto(`${jp.extension}/applications.html`); await page.waitForSelector(".app");
  check("both are listed", await page.$$eval(".app", (e) => e.length), 2);
  const card = page.locator(".app", { hasText: "Initech" }).filter({ has: page.locator("a", { hasText: /^Engineer$/ }) });
  await card.locator("summary").click();
  check("answers can be viewed", await card.locator("td", { hasText: "30 LPA" }).isVisible(), true);
  await card.locator("select").selectOption("interview");
  check("status can be changed", !!(await until(async () => (await apps()).some((x) => x.status === "interview"))), true);
  page.on("dialog", (d) => d.accept()); await card.locator("button").click();
  check("a record can be deleted", !!(await until(async () => (await apps()).length === 1)), true);
} finally {
  await jp.close();
}
finish();
