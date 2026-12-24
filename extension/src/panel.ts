// The state of every field JobPilot looked at, and the panel that shows it.
import { currentValue, labelOf, mark, unmark, type Item } from "./dom";

/** True only in test builds (see build.mjs). */
declare const __DEV__: boolean;

export type Source = "profile" | "saved" | "ai";
export interface Entry {
  item: Item;
  tone: "green" | "amber" | "red";
  reason: string;
}
export interface QueueInfo {
  title: string;
  company: string;
  /** Other jobs still waiting. */
  left: number;
}
export interface Report {
  form: boolean;
  green: number;
  amber: number;
  red: number;
  login: boolean;
  captcha: boolean;
  busy: boolean;
}

const entries = new Map<HTMLElement, Entry>();
/** What JobPilot typed where, so records and re-runs can tell its answers from yours. */
export const filledBy = new WeakMap<HTMLElement, { source: Source; shown: string }>();
// Sites reformat what we type ("+91 9800000010" becomes "+91 98000 00010"): that is still our answer.
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Who wrote what is in this field now? */
export function sourceOf(item: Item): Source | "you" | "" {
  const now = currentValue(item);
  const by = filledBy.get(item.els[0]);
  return !now ? "" : by && squash(by.shown) === squash(now) ? by.source : "you";
}

export function filled(item: Item, source: Source, tone: "green" | "amber", reason = ""): void {
  filledBy.set(item.els[0], { source, shown: currentValue(item) });
  mark(item, tone, reason);
  entries.set(item.els[0], { item, tone, reason });
}

export function needsYou(item: Item, reason: string): void {
  mark(item, "red", reason);
  entries.set(item.els[0], { item, tone: "red", reason });
}

export function forget(item: Item): void {
  if (entries.delete(item.els[0])) unmark(item);
}

/** Fields that are still on the page (earlier steps of a form are not). */
export function live(tone?: Entry["tone"]): Entry[] {
  const there = (e: HTMLElement | null) => !!e?.isConnected && e.getClientRects().length > 0;
  return [...entries.values()].filter((e) => (!tone || e.tone === tone) && (there(e.item.els[0]) || there(e.item.els[0].parentElement)));
}

/** You typed something: red fields you answered are done, and answers you changed are now yours. */
export function noticeEdits(): boolean {
  let changed = false;
  for (const e of [...entries.values()]) {
    const src = sourceOf(e.item);
    if (e.tone === "red" ? src !== "" : src === "you") {
      forget(e.item);
      changed = true;
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------
export const panel = {
  notes: [] as string[],
  /** Stays until resolved, whatever else is redrawn. */
  sticky: "",
  progress: "",
  queue: null as QueueInfo | null,
  done: false,
  flags: { login: false, captcha: false },
  busy: false,
  canAttach: () => false,
  actions: {} as { attach: () => void; rerun: () => void; next: () => void; submitButton: () => HTMLElement | null; report: (r: Report) => void },
};

let root: ShadowRoot | null = null;
let host: HTMLElement | null = null;
let lastReport = "";

function go(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}

export function report(form = true): void {
  const r: Report = { form, green: live("green").length, amber: live("amber").length, red: live("red").length, ...panel.flags, busy: panel.busy };
  const key = JSON.stringify(r);
  if (key !== lastReport) panel.actions.report(r);
  lastReport = key;
}

export function render(): void {
  report();
  if (!host?.isConnected) {
    host = document.createElement("div");
    host.setAttribute("data-jobpilot-ui", "1");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    // Closed: the page must not read which questions you left open. Test builds open it so tests can look inside.
    root = host.attachShadow({ mode: __DEV__ ? "open" : "closed" });
    document.documentElement.appendChild(host);
  }
  const box = root!;
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const [red, amber] = [live("red"), live("amber")];
  const q = panel.queue;
  const list = (title: string, es: Entry[], from: number) =>
    es.length ? `<div class="s">${title}</div><ul>${es.map((e, i) => `<li><button class="l" id="f${from + i}">${esc(labelOf(e.item))}</button><br><small>${esc(e.reason)}</small></li>`).join("")}</ul>` : "";
  box.innerHTML = `
    <style>
      .p{font:13px/1.4 system-ui,sans-serif;background:#fff;color:#111;border:1px solid #d1d5db;border-radius:10px;
         box-shadow:0 8px 24px rgba(0,0,0,.18);width:300px;max-height:60vh;overflow:auto;padding:12px}
      .h{display:flex;justify-content:space-between;align-items:center;font-weight:600;margin-bottom:6px}
      .c{display:flex;gap:10px;margin:6px 0}.c span{padding:2px 8px;border-radius:999px;color:#fff;font-size:12px}
      .g{background:#16a34a}.a{background:#b45309}.r{background:#dc2626}.s{font-weight:600;margin-top:8px}
      ul{margin:4px 0 0;padding-left:18px}li{margin:3px 0}small{color:#4b5563}
      button{font:inherit;border:1px solid #d1d5db;background:#f9fafb;border-radius:6px;padding:3px 8px;cursor:pointer;margin:2px 4px 2px 0}
      .l{border:0;background:none;padding:0;margin:0;text-align:left;font-weight:600;text-decoration:underline}
      .n,.q{background:#fef3c7;border-radius:6px;padding:6px;margin-top:6px}.q{background:#e0f2fe;margin:0 0 6px}
    </style>
    <div class="p">
      <div class="h"><span>JobPilot</span><span>${panel.done ? "" : '<button id="again">Re-run</button>'}<button id="x" aria-label="Close">✕</button></span></div>
      ${q ? `<div class="q">${panel.done ? "Submitted: " : "Review: "}<b>${esc(q.title)}</b> ${esc(q.company)}<br>${q.left ? `${q.left} more in your queue <button id="next">Next job</button>` : "Last one in your queue"}</div>` : ""}
      ${panel.done ? "" : `<div class="c"><span class="g">${live("green").length} filled</span><span class="a">${amber.length} check</span><span class="r">${red.length} needs you</span></div>
      ${panel.canAttach() ? '<button id="resume">Attach resume</button>' : ""}${panel.actions.submitButton() ? '<button id="submit">Go to Submit</button>' : ""}
      <br><small>Review everything, then submit yourself. JobPilot never clicks Submit.</small>`}
      ${[panel.sticky, panel.progress, ...panel.notes].filter(Boolean).map((n) => `<div class="n">${esc(n)}</div>`).join("")}
      ${panel.done ? "" : list("Needs you", red, 0) + list("Please check", amber, red.length)}
    </div>`;
  // Only a real click counts. Otherwise the page's own scripts could press "Attach resume" for you.
  const on = (id: string, fn: () => void) => box.getElementById(id)?.addEventListener("click", (e) => e.isTrusted && fn());
  on("x", () => host!.remove());
  on("again", panel.actions.rerun);
  on("next", panel.actions.next);
  on("resume", panel.actions.attach);
  on("submit", () => {
    const b = panel.actions.submitButton();
    if (!b) return;
    go(b);
    b.style.outline = "3px solid #2563eb";
    b.style.outlineOffset = "3px";
  });
  [...red, ...amber].forEach((e, i) => on(`f${i}`, () => go(e.item.els[0])));
}
