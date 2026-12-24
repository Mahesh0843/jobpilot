// The review queue: what is waiting, which forms are filled, and which need you.
import { api } from "./api";
import { MAX_OPEN, queued, tabs, type Application, type QueueTab } from "./queue";
import { getSettings, saveSettings } from "./store";
import { stateOf } from "./queue-state";
import { el } from "./ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (t: string) => ($("status").textContent = t);

async function ask<T>(type: string, data: object): Promise<T> {
  const r = await chrome.runtime.sendMessage({ type, ...data });
  if (r?.error) throw new Error(r.error);
  return r as T;
}

async function guard(b: HTMLButtonElement, fn: () => Promise<void>): Promise<void> {
  b.disabled = true;
  try {
    say("");
    await fn();
  } catch (e) {
    say((e as Error).message);
  } finally {
    b.disabled = false;
  }
}

function card(a: Application, t: QueueTab | undefined): HTMLElement {
  const s = stateOf(t);
  const review = el("button", s.ready ? "primary" : "", t ? "Review" : "Open now");
  review.onclick = () => guard(review, () => ask("jp-q-show", { id: a.id }));
  const skip = el("button", "", "Skip");
  skip.onclick = () => guard(skip, async () => {
    await api("PATCH", `/applications/${a.id}`, { status: "skipped" });
    if (t) await chrome.tabs.remove(t.tab).catch(() => undefined);
    await load();
  });
  const info = el("div", "", "", el("div", "t", a.title), el("div", "", [a.company, a.location].filter(Boolean).join(" · ")), el("span", `state ${s.kind}`, s.text));
  return el("div", "job", "", el("div", "score", a.score ? String(a.score) : ""), info, el("div", "", "", review, skip));
}

let list: Application[] = [];
async function load(): Promise<void> {
  const [apps, open] = await Promise.all([queued(), tabs()]);
  list = apps;
  $("count").textContent = `(${apps.length})`;
  $("list").replaceChildren(...(apps.length ? apps.map((a) => card(a, open.find((t) => t.id === a.id))) : [el("p", "", "Your queue is empty. Add jobs on the Find jobs page.")]));
}

let timer = 0;
chrome.storage.session.onChanged.addListener((c) => {
  if (!c.queueTabs) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => void load().catch((e) => say(e.message)), 150);
});
window.addEventListener("focus", () => void load().catch((e) => say(e.message)));

async function init(): Promise<void> {
  const attach = $<HTMLInputElement>("attach");
  attach.checked = (await getSettings()).attachInQueue;
  attach.onchange = async () => saveSettings({ ...(await getSettings()), attachInQueue: attach.checked });
  const go = $<HTMLButtonElement>("prepare");
  go.onclick = () => guard(go, async () => {
    const open = await tabs();
    const ids = list.filter((a) => !open.some((t) => t.id === a.id)).slice(0, Number($<HTMLSelectElement>("n").value)).map((a) => a.id);
    if (!ids.length) return void say(list.length ? "Every job in your queue is already open." : "Your queue is empty.");
    say("Opening…");
    const r = await ask<{ opened: number; full: boolean }>("jp-q-prepare", { ids, attachResume: attach.checked });
    say(r.full ? `At most ${MAX_OPEN} forms are open at once. Finish or skip some first.` : "");
  });
  await load().catch((e) => say(e.message));
}
void init();
