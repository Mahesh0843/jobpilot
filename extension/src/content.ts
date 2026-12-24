// Content script: finds application forms, fills what the profile can answer, flags the rest.
// It NEVER clicks submit and never touches password fields.
import { cleanQuestion, isQuestionLike, jobContext, optionValueFor, yesNoLabels } from "./ai";
import { applyValue, collect, currentValue, hasValue, labelOf, type Item } from "./dom";
import { comboOptions } from "./combo";
import { classify, type Resolution } from "./mapper";
import { filled, forget, live, needsYou, noticeEdits, panel, render, report, sourceOf, type QueueInfo, type Report, type Source } from "./panel";
import { isDeniedHost, type ResumeFile } from "./profile";
import { NOT_SUBMIT, isSubmitButton, saysSubmitted } from "./submission";

declare global {
  interface Window {
    __jobpilot?: boolean;
  }
}

interface AnswerResult {
  status: "answered" | "abstain" | "unavailable";
  answer: string;
  citations: { id: string; text: string }[];
  reason: string;
}

interface Begin {
  autofillOnOpen: boolean;
  useAiAnswers: boolean;
  hasProfile: boolean;
  /** You asked for the resume to be attached when you prepared this job from the queue. */
  attachResume: boolean;
  queue: QueueInfo | null;
  error: string;
}

const handled = new WeakSet<HTMLElement>();
let runs = 0;
let formDetected = false; // once a page looked like an application form, later steps count too
let timer: number | undefined;
let aiBusy = false;
let running = false;
let pendingResume: Item | null = null;
let failedWhileHidden = false;
const FAILED = "Could not fill this field";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Everything personal stays in the background worker; this page-side script asks for one thing at a time. */
const ask = <T>(type: string, data: object = {}): Promise<T> => chrome.runtime.sendMessage({ type, ...data });
const audit = (action: string, detail: Record<string, number>) => ask("jp-audit", { action, url: location.origin + location.pathname, detail });

panel.canAttach = () => !!pendingResume;
panel.actions = {
  attach: () => void attachResume(),
  rerun: () => void run(true),
  next: () => void ask("jp-next"),
  submitButton,
  report: (r: Report) => void ask("jp-report", { report: r }),
};

function hasPasswordField(): boolean {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((i) => i.offsetParent !== null);
}

/** A CAPTCHA you have to solve. The invisible kind (a small badge) needs nothing from you unless it opens a challenge. */
function hasCaptcha(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile')).some(
    (e) => !e.closest(".grecaptcha-badge") && !/size=invisible/.test((e as HTMLIFrameElement).src ?? "") && e.dataset.size !== "invisible" && e.getClientRects().length > 0,
  );
}

function submitButton(): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>('button, input[type="submit"], [role="button"]')).filter((b) => b.getClientRects().length > 0);
  const text = (b: HTMLElement) => b.innerText || (b as HTMLInputElement).value || b.getAttribute("aria-label") || "";
  return all.filter((b) => isSubmitButton(text(b))).at(-1) ?? null;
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

function say(note: string): void {
  panel.notes = [note];
  render();
}

async function pass(manual: boolean): Promise<void> {
  if (isDeniedHost(location.hostname)) return;
  const items = collect(document);

  // Only act on pages that look like an application form (unless the user clicked the button).
  const looksLikeForm = items.length >= 3 && items.filter((i) => classify(i.desc).key !== null).length >= 2;
  if (looksLikeForm) formDetected = true;
  if (!manual && !formDetected) return report(false);
  if (manual && items.length === 0) return say("No form fields found on this page (or they are in a frame JobPilot cannot reach yet).");
  const settings = await ask<Begin>("jp-begin");
  panel.queue = settings.queue;
  if (settings.error) return say(settings.error);
  if (!settings.hasProfile) return say("Set up your profile first: right-click the JobPilot icon, then Options.");

  const fresh: Item[] = manual ? items : items.filter((i) => !handled.has(i.els[0]));
  if (!fresh.length) return; // nothing new: keep the panel that is already showing
  const aiQueue: Item[] = [];
  const typed: { item: Item; value: string }[] = [];
  panel.busy = true;
  report();

  for (const item of fresh) {
    handled.add(item.els[0]);
    if (hasValue(item)) {
      const by = sourceOf(item);
      if (by === "ai") continue; // a draft you have not changed: do not ask the model again
      if (by === "you") {
        forget(item); // yours, or the page's own: never overwrite it
        continue;
      }
    }
    const m = classify(item.desc);
    if (item.combo && (m.key !== null || (settings.useAiAnswers && isQuestionLike(item.desc)))) {
      if (m.key === "location" || m.key === "city") item.combo.query = await ask<string>("jp-city");
      item.desc.options = await comboOptions(item.els[0] as HTMLInputElement, item.combo.query);
    }
    let r = (await ask<Resolution | null>("jp-resolve", { desc: item.desc })) ?? { status: "blank", tone: "none" };
    if (m.key === "resume" && r.status === "fill" && !manual && !settings.attachResume) {
      // Many sites upload the file the moment it is attached, before Submit. So that needs your click.
      pendingResume = item;
      r = { status: "blank", tone: "red", reason: "Click 'Attach resume' here. This site may upload it to the employer right away" };
    }
    if (r.status === "fill" && r.value !== undefined) {
      const resume = m.key === "resume" ? await ask<ResumeFile>("jp-resume") : null;
      if (await applyValue(item, r.value, resume?.b64 ? resume : null)) {
        filled(item, r.source ?? "profile", r.tone === "amber" ? "amber" : "green", r.reason);
        if (!item.combo && (item.desc.kind === "text" || item.desc.kind === "textarea")) typed.push({ item, value: r.value });
        if (m.key === "resume") pendingResume = null;
      } else {
        needsYou(item, FAILED);
        failedWhileHidden ||= document.hidden;
      }
      continue;
    }
    // Unmapped questions are the only thing the local AI may draft (never identity, pay, legal or EEO fields).
    if (m.key === null && settings.useAiAnswers && isQuestionLike(item.desc) && (item.desc.kind === "text" || item.desc.kind === "textarea" || yesNoLabels(item.desc))) {
      aiQueue.push(item);
    }
    if (r.tone === "red") needsYou(item, r.reason ?? "Needs you");
    else forget(item);
  }

  runs++;
  await recheck(typed);
  panel.notes = [];
  panel.flags = { login: hasPasswordField(), captcha: hasCaptcha() };
  if (panel.flags.login) panel.notes.push("Login or sign-up detected: enter your password yourself (Chrome's password manager can help). JobPilot never touches password fields.");
  if (panel.flags.captcha) panel.notes.push("CAPTCHA detected: solve it yourself. JobPilot will not interact with it.");
  panel.busy = aiQueue.length > 0;

  if (live().length || panel.notes.length || aiQueue.length || panel.queue) {
    render();
    void audit(manual ? "fill_manual" : "fill_auto", { green: live("green").length, amber: live("amber").length, red: live("red").length, ai_queue: aiQueue.length });
  }
  if (aiQueue.length) void runAi(aiQueue);
}

/** Pages can wipe early input while they finish loading. Never leave a field green that is actually empty. */
async function recheck(typed: { item: Item; value: string }[]): Promise<void> {
  if (!typed.length) return;
  const lost = () => typed.filter(({ item }) => item.els[0].isConnected && !hasValue(item));
  await sleep(600);
  for (const { item, value } of lost()) await applyValue(item, value, null);
  await sleep(400);
  for (const { item } of lost()) needsYou(item, "The page cleared this field. Type it yourself");
}

async function attachResume(): Promise<void> {
  const item = pendingResume;
  if (!item) return;
  const resume = await ask<ResumeFile & { error?: string }>("jp-resume");
  if (resume?.b64 && (await applyValue(item, "resume", resume))) {
    pendingResume = null;
    filled(item, "profile", "green", "Resume attached");
    void audit("resume_attached", {});
  } else needsYou(item, resume?.error ?? FAILED);
  render();
}

// ---------------------------------------------------------------------------------------------
// AI-drafted answers (local model, grounded in your profile; the backend verifies every draft)
// ---------------------------------------------------------------------------------------------
const MAX_AI_QUESTIONS = 8;

async function runAi(queue: Item[]): Promise<void> {
  if (aiBusy) return;
  aiBusy = true;
  const job = jobContext(document);
  const list = queue.slice(0, MAX_AI_QUESTIONS);
  let drafted = 0;
  let abstained = 0;
  try {
    for (const [i, item] of list.entries()) {
      if (hasValue(item)) continue; // you answered it while the model was busy
      panel.progress = `Local AI is drafting answers (${i + 1} of ${list.length})…`;
      render();
      const el = item.els[0] as HTMLInputElement;
      const options = yesNoLabels(item.desc);
      const resp = await ask<{ error?: string; stop?: boolean; data?: AnswerResult } | undefined>("jp-answer", {
        question: cleanQuestion(item.desc.labels[0] ?? ""),
        field: { kind: item.desc.kind, max_length: el.maxLength > 0 ? el.maxLength : null, options: options ?? [] },
        job,
        url: location.href.slice(0, 2000),
      });
      if (hasValue(item)) continue; // never overwrite what you typed meanwhile
      if ((!resp?.data && resp?.stop !== false) || resp.data?.status === "unavailable") {
        panel.notes.push(`AI answers unavailable: ${resp?.data?.reason ?? resp?.error ?? "no response"}`);
        break;
      }
      const res: AnswerResult = resp.data ?? { status: "abstain", answer: "", citations: [], reason: resp.error ?? "" };
      if (res.status === "answered") {
        const value = options ? optionValueFor(item.desc, res.answer) : res.answer;
        if (value !== null && (await applyValue(item, value, null))) {
          filled(item, "ai", "amber", `AI draft from your profile (${res.citations.map((c) => c.id).join(", ")}). Check it before submitting`);
          drafted++;
          continue;
        }
      }
      abstained++;
      if (item.desc.required) needsYou(item, `AI left this blank: ${res.reason || "nothing in your profile supports an answer"}`);
    }
  } finally {
    aiBusy = panel.busy = false;
    panel.progress = "";
  }
  if (drafted) panel.notes.push(`${drafted} answer${drafted > 1 ? "s were" : " was"} drafted by your local AI from your profile only. Read each amber one: you are responsible for what you submit.`);
  if (abstained) panel.notes.push(`${abstained} question${abstained > 1 ? "s" : ""} the AI could not answer from your profile (left for you).`);
  render();
  void audit("ai_answers", { drafted, abstained, asked: list.length });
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
    if (value) answers.set(key, { label: labelOf(item).slice(0, 1000), value, source: sourceOf(item) || "you" });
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
    panel.sticky = saved === true ? "" : "This application is not saved to your history yet: the backend is not running. It will be saved once you start it, if the browser stays open.";
    render();
  });
  if (!already) void watchForConfirmation();
}

async function confirmed(): Promise<void> {
  const r = await ask<{ ok: boolean; queue: QueueInfo | null }>("jp-confirmed");
  if (!r?.ok) return;
  panel.queue = r.queue;
  panel.done = true;
  panel.notes = ["Saved to your applications."];
  if (r.queue) render();
}

async function watchForConfirmation(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (saysSubmitted(document.body.innerText)) return confirmed();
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

/** Keep the lists current while you work through them. */
function watchEdits(): void {
  let t = 0;
  const check = (e: Event) => {
    if (!e.isTrusted || (e.target as Element | null)?.closest?.("[data-jobpilot-ui]")) return;
    clearTimeout(t);
    t = window.setTimeout(() => !running && noticeEdits() && !panel.done && render(), 300);
  };
  for (const type of ["change", "focusout", "click"]) document.addEventListener(type, check, true);
  // Some pages do not finish drawing in a background tab. Try what failed once more when you look at it.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !failedWhileHidden) return;
    failedWhileHidden = false;
    void run(true);
  });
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
  watchEdits();
  const settings = await ask<Begin>("jp-begin");
  await settled();
  // Submitting often leads to a new "thank you" page.
  if (saysSubmitted(document.body?.innerText ?? "")) void confirmed();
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
