// End-to-end for M3: real backend + real extension + a FAKE Ollama server that misbehaves on purpose
// (hallucinates, claims experience the profile lacks, obeys a prompt injection hidden in the job ad).
import { checker, panelText as panel, panelSays as settle, serve, start, tone, val } from "./helpers.mjs";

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
const ollama = await serve((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    const out = respond(JSON.parse(data));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: { content: JSON.stringify(out) } }));
  });
});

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

const { check, finish } = checker();
const jp = await start({ profile, env: { OLLAMA_URL: ollama.url }, settings: { llmModel: "test-model" } });
const { context } = jp;
const setSettings = (useAiAnswers) => jp.configure({ useAiAnswers });
const url = `${jp.base}/screening.html`;
try {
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
  page = await context.newPage();
  await page.goto(url);
  await settle(page, /AI answers unavailable/);
  check("clear message, fields stay blank", [(await panel(page)).includes("AI answers unavailable"), await val(page, "#proj")], [true, ""]);
  check("rules-based fields unaffected", await val(page, "#ctc"), "28 LPA");
  await page.close();

  // ---------------------------------------------------------------- hygiene
  console.log("\nHygiene");
  const trail = await jp.api("GET", "/audit?limit=200");
  check("audit trail records answer events", trail.some((e) => e.action === "answer"), true);
  check("audit trail has no questions, answers or profile values", ["Spring Boot", "Describe a project", "Kubernetes", "Acme", "ravi.reddy"].some((t) => JSON.stringify(trail).includes(t)), false);
  const first = trail.filter((e) => e.action === "ai_answers").at(-1);
  check("audit trail has the counts for the first run", [first.detail.drafted, first.detail.abstained, first.detail.asked], [2, 4, 6]);
} finally {
  await jp.close();
  ollama.close();
}
finish();
