// Content script: finds application forms, fills what the profile can answer, flags the rest.
// It NEVER clicks submit and never touches password fields.
import { applyValue, collect, isFilledByOthers, labelOf, mark, type Item } from "./dom";
import { classify, resolve } from "./mapper";
import { isDeniedHost } from "./profile";
import { audit, getProfile, getResume, getSettings } from "./store";

declare global {
  interface Window {
    __jobpilot?: boolean;
  }
}

interface Summary {
  green: number;
  amber: number;
  red: { label: string; reason: string }[];
}

const handled = new WeakSet<HTMLElement>();
let runs = 0;
let formDetected = false; // once a page looked like an application form, later steps count too
let timer: number | undefined;

function hasPasswordField(): boolean {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((i) => i.offsetParent !== null);
}

function hasCaptcha(): boolean {
  return !!document.querySelector(
    'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile',
  );
}

async function run(manual: boolean): Promise<void> {
  if (isDeniedHost(location.hostname)) return;
  const profile = await getProfile();
  const items = collect(document);

  // Only act on pages that look like an application form (unless the user clicked the button).
  const looksLikeForm = items.length >= 3 && items.filter((i) => classify(i.desc).key !== null).length >= 2;
  if (looksLikeForm) formDetected = true;
  if (!manual && !formDetected) return;
  if (manual && items.length === 0) {
    showPanel({ green: 0, amber: 0, red: [] }, ["No form fields found on this page (or they are in a frame JobPilot cannot reach yet)."]);
    return;
  }
  if (!profile || !profile.basics.name) {
    showPanel({ green: 0, amber: 0, red: [] }, ["Set up your profile first: right-click the JobPilot icon, then Options."]);
    return;
  }

  const resume = await getResume();
  const ctx = { hasResume: !!resume };
  const summary: Summary = { green: 0, amber: 0, red: [] };
  const fresh: Item[] = manual ? items : items.filter((i) => !handled.has(i.els[0]));

  for (const item of fresh) {
    handled.add(item.els[0]);
    if (isFilledByOthers(item)) continue;
    const m = classify(item.desc);
    const r = resolve(item.desc, m, profile, ctx);
    if (r.status === "fill" && r.value !== undefined) {
      const ok = applyValue(item, r.value, resume);
      if (ok) {
        mark(item, r.tone, r.reason);
        if (r.tone === "amber") summary.amber++;
        else summary.green++;
        continue;
      }
      summary.red.push({ label: labelOf(item), reason: "Could not fill this field" });
      mark(item, "red", "Could not fill this field");
      continue;
    }
    if (r.tone === "red") {
      mark(item, "red", r.reason);
      summary.red.push({ label: labelOf(item), reason: r.reason ?? "Needs you" });
    }
  }

  runs++;
  const notes: string[] = [];
  if (hasPasswordField()) notes.push("Login or sign-up detected: enter your password yourself (Chrome's password manager can help). JobPilot never touches password fields.");
  if (hasCaptcha()) notes.push("CAPTCHA detected: solve it yourself. JobPilot will not interact with it.");

  if (summary.green + summary.amber + summary.red.length > 0 || notes.length > 0) {
    showPanel(summary, notes);
    void audit(manual ? "fill_manual" : "fill_auto", location.origin + location.pathname, {
      green: summary.green,
      amber: summary.amber,
      red: summary.red.length,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Panel (shadow DOM so the page's CSS cannot touch it)
// ---------------------------------------------------------------------------------------------

function showPanel(s: Summary, notes: string[]): void {
  let host = document.querySelector<HTMLElement>("[data-jobpilot-ui]");
  if (!host) {
    host = document.createElement("div");
    host.setAttribute("data-jobpilot-ui", "1");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);
  }
  const root = host.shadowRoot!;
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
      <small>Review everything, then submit yourself. JobPilot never clicks Submit.</small>
      ${notes.map((n) => `<div class="n">${esc(n)}</div>`).join("")}
      ${s.red.length ? `<ul>${s.red.map((r) => `<li><b>${esc(r.label)}</b><br><small>${esc(r.reason)}</small></li>`).join("")}</ul>` : ""}
    </div>`;
  root.getElementById("x")!.addEventListener("click", () => host!.remove());
  root.getElementById("again")!.addEventListener("click", () => void run(true));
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

async function boot(): Promise<void> {
  if (window.__jobpilot) return; // already injected (auto + manual injection)
  window.__jobpilot = true;
  if (isDeniedHost(location.hostname)) return;

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "jp-fill") void run(true);
  });

  const settings = await getSettings();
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
