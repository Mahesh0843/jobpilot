// Content script: finds application forms, fills what the profile can answer, flags the rest.
// It NEVER clicks submit and never touches password fields.
import { cleanQuestion, isQuestionLike, jobContext, optionValueFor, yesNoLabels } from "./ai";
import { applyValue, collect, currentValue, isFilledByOthers, labelOf, mark, type Item } from "./dom";
import { comboOptions } from "./combo";
import { classify, type Resolution } from "./mapper";
import { isDeniedHost, type ResumeFile } from "./profile";
import { NOT_SUBMIT, isSubmitButton, saysSubmitted } from "./submission";

/** True only in test builds (see build.mjs). */
declare const __DEV__: boolean;

declare global {
  interface Window {
    __jobpilot?: boolean;
  }
}

interface RedEntry {
  label: string;
  reason: string;
  item?: Item;
}

interface Summary {
  green: number;
  amber: number;
  red: RedEntry[];
}

interface AnswerResult {
  status: "answered" | "abstain" | "unavailable";
  answer: string;
  citations: { id: string; text: string }[];
  reason: string;
}

const handled = new WeakSet<HTMLElement>();
let runs = 0;
let formDetected = false; // once a page looked like an application form, later steps count too
let timer: number | undefined;
let aiBusy = false;
let running = false;

/** Everything personal stays in the background worker; this page-side script asks for one thing at a time. */
const ask = <T>(type: string, data: object = {}): Promise<T> => chrome.runtime.sendMessage({ type, ...data });
const audit = (action: string, detail: Record<string, number>) => ask("jp-audit", { action, url: location.origin + location.pathname, detail });

interface Begin {
  autofillOnOpen: boolean;
  useAiAnswers: boolean;
  hasProfile: boolean;
  error: string;
}

type Source = "profile" | "saved" | "ai";
/** What JobPilot typed where, so the record can tell its answers from yours. */
const filledBy = new WeakMap<HTMLElement, { source: Source; shown: string }>();
let pendingResume: Item | null = null;
let panelRoot: ShadowRoot | null = null;
let unsaved = ""; // stays in the panel until the record is stored
let lastPanel: { summary: Summary; notes: string[] } | null = null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function hasPasswordField(): boolean {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((i) => i.offsetParent !== null);
}

function hasCaptcha(): boolean {
  return !!document.querySelector(
    'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile',
  );
}

/** One pass at a time: opening dropdowns changes the page, which would otherwise trigger an overlapping pass. */
async function run(manual: boolean): Promise<void> {
  if (running) return manual ? undefined : schedule();
  running = true;
  try {
    await pass(manual);
  } finally {
    running = false;
  }
}

async function pass(manual: boolean): Promise<void> {
  if (isDeniedHost(location.hostname)) return;
  const items = collect(document);

  // Only act on pages that look like an application form (unless the user clicked the button).
  const looksLikeForm = items.length >= 3 && items.filter((i) => classify(i.desc).key !== null).length >= 2;
  if (looksLikeForm) formDetected = true;
  if (!manual && !formDetected) return;
  if (manual && items.length === 0) {
    showPanel({ green: 0, amber: 0, red: [] }, ["No form fields found on this page (or they are in a frame JobPilot cannot reach yet)."]);
    return;
  }
  const settings = await ask<Begin>("jp-begin");
  if (settings.error) {
    showPanel({ green: 0, amber: 0, red: [] }, [settings.error]);
    return;
  }
  if (!settings.hasProfile) {
    showPanel({ green: 0, amber: 0, red: [] }, ["Set up your profile first: right-click the JobPilot icon, then Options."]);
    return;
  }

  const aiQueue: Item[] = [];
  const summary: Summary = { green: 0, amber: 0, red: [] };
  const typed: { item: Item; value: string }[] = [];
  const fresh: Item[] = manual ? items : items.filter((i) => !handled.has(i.els[0]));
  if (!fresh.length) return; // nothing new: keep the panel that is already showing

  for (const item of fresh) {
    handled.add(item.els[0]);
    if (isFilledByOthers(item)) continue;
    const m = classify(item.desc);
    if (item.combo && (m.key !== null || (settings.useAiAnswers && isQuestionLike(item.desc)))) {
      if (m.key === "location" || m.key === "city") item.combo.query = await ask<string>("jp-city");
      item.desc.options = await comboOptions(item.els[0] as HTMLInputElement, item.combo.query);
    }
    let r = (await ask<Resolution | null>("jp-resolve", { desc: item.desc })) ?? { status: "blank", tone: "none" };
    if (m.key === "resume" && r.status === "fill" && !manual) {
      // Many sites upload the file the moment it is attached, before Submit. So that needs your click.
      pendingResume = item;
      r = { status: "blank", tone: "red", reason: "Click 'Attach resume' here. This site may upload it to the employer right away" };
    }
    if (r.status === "fill" && r.value !== undefined) {
      const resume = m.key === "resume" ? await ask<ResumeFile>("jp-resume") : null;
      const ok = await applyValue(item, r.value, resume?.b64 ? resume : null);
      if (ok) {
        filledBy.set(item.els[0], { source: r.source ?? "profile", shown: currentValue(item) });
        mark(item, r.tone, r.reason);
        if (!item.combo && (item.desc.kind === "text" || item.desc.kind === "textarea")) typed.push({ item, value: r.value });
        if (m.key === "resume") pendingResume = null;
        if (r.tone === "amber") summary.amber++;
        else summary.green++;
        continue;
      }
      summary.red.push({ label: labelOf(item), reason: "Could not fill this field" });
      mark(item, "red", "Could not fill this field");
      continue;
    }
    // Unmapped questions are the only thing the local AI may draft (never identity, pay, legal or EEO fields).
    if (m.key === null && settings.useAiAnswers && isQuestionLike(item.desc) && (item.desc.kind === "text" || item.desc.kind === "textarea" || yesNoLabels(item.desc))) {
      aiQueue.push(item);
    }
    if (r.tone === "red") {
      mark(item, "red", r.reason);
      summary.red.push({ label: labelOf(item), reason: r.reason ?? "Needs you", item });
    }
  }

  runs++;
  await recheck(typed, summary);
  const notes: string[] = [];
  if (hasPasswordField()) notes.push("Login or sign-up detected: enter your password yourself (Chrome's password manager can help). JobPilot never touches password fields.");
  if (hasCaptcha()) notes.push("CAPTCHA detected: solve it yourself. JobPilot will not interact with it.");

  if (summary.green + summary.amber + summary.red.length > 0 || notes.length > 0 || aiQueue.length > 0) {
    showPanel(summary, notes);
    void audit(manual ? "fill_manual" : "fill_auto", {
      green: summary.green,
      amber: summary.amber,
      red: summary.red.length,
      ai_queue: aiQueue.length,
    });
  }
  if (aiQueue.length) void runAi(aiQueue, summary, notes);
}

/** Pages can wipe early input while they finish loading. Never leave a field green that is actually empty. */
async function recheck(typed: { item: Item; value: string }[], summary: Summary): Promise<void> {
  if (!typed.length) return;
  const lost = () => typed.filter(({ item }) => item.els[0].isConnected && (item.els[0] as HTMLInputElement).value.trim() === "");
  await sleep(600);
  for (const { item, value } of lost()) await applyValue(item, value, null);
  await sleep(400);
  for (const { item } of lost()) {
    const amber = item.els[0].dataset.jpTone === "amber";
    amber ? summary.amber-- : summary.green--;
    delete item.els[0].dataset.jpFilled;
    mark(item, "red", "The page cleared this field. Type it yourself");
    summary.red.push({ label: labelOf(item), reason: "The page cleared this field. Type it yourself", item });
  }
}

async function attachResume(): Promise<void> {
  const item = pendingResume;
  if (!item || !lastPanel) return;
  const resume = await ask<ResumeFile & { error?: string }>("jp-resume");
  if (resume?.b64 && (await applyValue(item, "resume", resume))) {
    pendingResume = null;
    filledBy.set(item.els[0], { source: "profile", shown: currentValue(item) });
    mark(item, "green", "Resume attached");
    lastPanel.summary.red = lastPanel.summary.red.filter((r) => r.item !== item);
    lastPanel.summary.green++;
    void audit("resume_attached", {});
  }
  showPanel(lastPanel.summary, lastPanel.notes);
}

// ---------------------------------------------------------------------------------------------
// AI-drafted answers (local model, grounded in your profile; the backend verifies every draft)
// ---------------------------------------------------------------------------------------------
const MAX_AI_QUESTIONS = 8;

async function runAi(queue: Item[], summary: Summary, notes: string[]): Promise<void> {
  if (aiBusy) return;
  aiBusy = true;
  const job = jobContext(document);
  const list = queue.slice(0, MAX_AI_QUESTIONS);
  const extra: string[] = [];
  let drafted = 0;
  let abstained = 0;
  try {
    for (const [i, item] of list.entries()) {
      showPanel(summary, [...notes, ...extra, `Local AI is drafting answers (${i + 1} of ${list.length})…`]);
      const el = item.els[0] as HTMLInputElement;
      const options = yesNoLabels(item.desc);
      const resp = await ask<{ error?: string; stop?: boolean; data?: AnswerResult } | undefined>("jp-answer", {
        question: cleanQuestion(item.desc.labels[0] ?? ""),
        field: { kind: item.desc.kind, max_length: el.maxLength > 0 ? el.maxLength : null, options: options ?? [] },
        job,
      });

      if (!resp?.data && resp?.stop !== false) {
        extra.push(`AI answers unavailable: ${resp?.error ?? "no response"}`);
        break;
      }
      const res: AnswerResult = resp.data ?? { status: "abstain", answer: "", citations: [], reason: resp.error ?? "" };
      if (res.status === "unavailable") {
        extra.push(`AI answers unavailable: ${res.reason}`);
        break;
      }
      const entry = summary.red.find((r) => r.item === item);
      if (res.status === "answered") {
        const value = options ? optionValueFor(item.desc, res.answer) : res.answer;
        if (value !== null && (await applyValue(item, value, null))) {
          if (entry) summary.red.splice(summary.red.indexOf(entry), 1);
          filledBy.set(item.els[0], { source: "ai", shown: currentValue(item) });
          const cites = res.citations.map((c) => c.id).join(", ");
          mark(item, "amber", `AI draft from your profile (${cites}). Check it before submitting`);
          summary.amber++;
          drafted++;
          continue;
        }
      }
      abstained++;
      const why = `AI left this blank: ${res.reason || "nothing in your profile supports an answer"}`;
      if (entry) entry.reason = why;
      else if ((item.els[0] as HTMLInputElement).required) {
        mark(item, "red", why);
        summary.red.push({ label: labelOf(item), reason: why, item });
      }
    }
  } finally {
    aiBusy = false;
  }
  if (drafted) extra.push(`${drafted} answer${drafted > 1 ? "s were" : " was"} drafted by your local AI from your profile only. Read each amber one: you are responsible for what you submit.`);
  if (abstained) extra.push(`${abstained} question${abstained > 1 ? "s" : ""} the AI could not answer from your profile (left for you).`);
  showPanel(summary, [...notes, ...extra]);
  void audit("ai_answers", { drafted, abstained, asked: list.length });
}

// ---------------------------------------------------------------------------------------------
// Panel (shadow DOM so the page's CSS cannot touch it)
// ---------------------------------------------------------------------------------------------

function showPanel(s: Summary, notes: string[]): void {
  lastPanel = { summary: s, notes };
  let host = document.querySelector<HTMLElement>("[data-jobpilot-ui]");
  if (!host) {
    host = document.createElement("div");
    host.setAttribute("data-jobpilot-ui", "1");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    // Closed: the page must not read which questions you left open. Test builds open it so tests can look inside.
    panelRoot = host.attachShadow({ mode: __DEV__ ? "open" : "closed" });
    document.documentElement.appendChild(host);
  }
  const root = panelRoot!;
  // Only a real click counts. Otherwise the page's own scripts could press "Attach resume" for you.
  const onClick = (id: string, fn: () => void) => root.getElementById(id)?.addEventListener("click", (e) => e.isTrusted && fn());
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  root.innerHTML = `
    <style>
      .p{font:13px/1.4 system-ui,sans-serif;background:#fff;color:#111;border:1px solid #d1d5db;border-radius:10px;
         box-shadow:0 8px 24px rgba(0,0,0,.18);width:300px;max-height:60vh;overflow:auto;padding:12px}
      .h{display:flex;justify-content:space-between;align-items:center;font-weight:600;margin-bottom:6px}
      .c{display:flex;gap:10px;margin:6px 0}.c span{padding:2px 8px;border-radius:999px;color:#fff;font-size:12px}
      .g{background:#16a34a}.a{background:#d97706}.r{background:#dc2626}
      ul{margin:6px 0 0;padding-left:18px}li{margin:3px 0}small{color:#4b5563}
      button{font:inherit;border:1px solid #d1d5db;background:#f9fafb;border-radius:6px;padding:3px 8px;cursor:pointer}
      .n{background:#fef3c7;border-radius:6px;padding:6px;margin-top:6px}
    </style>
    <div class="p">
      <div class="h"><span>JobPilot</span><span><button id="again">Re-run</button> <button id="x">✕</button></span></div>
      <div class="c"><span class="g">${s.green} filled</span><span class="a">${s.amber} check</span><span class="r">${s.red.length} needs you</span></div>
      ${pendingResume ? '<button id="resume">Attach resume</button><br>' : ""}
      <small>Review everything, then submit yourself. JobPilot never clicks Submit.</small>
      ${[unsaved, ...notes].filter(Boolean).map((n) => `<div class="n">${esc(n)}</div>`).join("")}
      ${s.red.length ? `<ul>${s.red.map((r) => `<li><b>${esc(r.label)}</b><br><small>${esc(r.reason)}</small></li>`).join("")}</ul>` : ""}
    </div>`;
  onClick("x", () => host!.remove());
  onClick("resume", () => void attachResume());
  onClick("again", () => void run(true));
}

// ---------------------------------------------------------------------------------------------
// Keeping a record of what you submitted
// ---------------------------------------------------------------------------------------------
interface AnswerRecord {
  label: string;
  value: string;
  source: Source | "you";
}
/** Collected across the steps of a multi-step form. */
const answers = new Map<string, AnswerRecord>();
let lastAttempt = 0;

function snapshot(): void {
  for (const item of collect(document)) {
    const value = currentValue(item).slice(0, 20000);
    const key = `${item.desc.name || item.desc.htmlId}|${labelOf(item)}`;
    const by = filledBy.get(item.els[0]);
    if (value) answers.set(key, { label: labelOf(item).slice(0, 1000), value, source: by && by.shown === value ? by.source : "you" });
    else answers.delete(key);
  }
}

function submitClicked(): void {
  if (!formDetected || Date.now() - lastAttempt < 1500) return;
  lastAttempt = Date.now();
  snapshot();
  if (!answers.size) return;
  const { title, company } = jobContext(document);
  const already = saysSubmitted(document.body.innerText);
  const application = { url: location.href.split("#")[0].slice(0, 2000), title, company, answers: [...answers.values()].slice(0, 300) };
  void ask<boolean | { error: string }>("jp-attempt", { application }).then((saved) => {
    unsaved = saved === true ? "" : "This application is not saved to your history yet: the backend is not running. It will be saved once you start it, if the browser stays open.";
    if (lastPanel) showPanel(lastPanel.summary, lastPanel.notes);
  });
  if (!already) void watchForConfirmation();
}

async function watchForConfirmation(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (saysSubmitted(document.body.innerText)) return void ask("jp-confirmed");
  }
}

function watchSubmit(): void {
  document.addEventListener(
    "click",
    (e) => {
      const b = (e.target as Element | null)?.closest?.<HTMLElement>('button, input[type="submit"], [role="button"]');
      if (!e.isTrusted || !b || b.closest("[data-jobpilot-ui]")) return;
      if (formDetected) snapshot(); // "Next" removes this step from the page
      if (isSubmitButton(b.innerText || (b as HTMLInputElement).value || b.getAttribute("aria-label") || "")) submitClicked();
    },
    true,
  );
  // Pressing Enter in a field submits without a click on the button.
  document.addEventListener("submit", (e) => e.isTrusted && !NOT_SUBMIT.test(((e as SubmitEvent).submitter as HTMLElement | null)?.innerText ?? "") && submitClicked(), true);
}

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------

function schedule(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (runs < 25) void run(false);
  }, 700);
}

/** Wait until the page has loaded and stopped changing (at most 6 s), so its scripts do not overwrite what we fill. */
async function settled(): Promise<void> {
  let last = Date.now();
  const mo = new MutationObserver(() => (last = Date.now()));
  mo.observe(document.documentElement, { childList: true, subtree: true });
  for (const end = Date.now() + 6000; Date.now() < end && (document.readyState !== "complete" || Date.now() - last < 500); ) await sleep(100);
  mo.disconnect();
}

async function boot(): Promise<void> {
  if (window.__jobpilot) return; // already injected (auto + manual injection)
  window.__jobpilot = true;
  if (isDeniedHost(location.hostname)) return;

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "jp-fill") void run(true);
  });

  watchSubmit();
  const settings = await ask<Begin>("jp-begin");
  await settled();
  // Submitting often leads to a new "thank you" page.
  if (saysSubmitted(document.body?.innerText ?? "")) void ask("jp-confirmed");
  if (!settings.autofillOnOpen) return;
  void run(false);
  // Multi-step / SPA forms: new fields appear later. Fill only the new ones.
  new MutationObserver((muts) => {
    const relevant = muts.some((m) => {
      const t = m.target as HTMLElement;
      if (t.closest?.("[data-jobpilot-ui]")) return false;
      if (m.type === "attributes") return !t.dataset?.jpTone; // ignore our own outline styling
      return m.addedNodes.length > 0;
    });
    if (relevant) schedule();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden"],
  });
}

void boot();
