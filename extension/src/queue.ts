// Tabs opened from the review queue. Which jobs are queued is stored encrypted in the backend; which tab holds which
// job is only known while the browser runs (chrome.storage.session). Used by the background worker.
import { api } from "./api";
import type { Report } from "./panel";
import { isDeniedHost } from "./profile";

export const MAX_OPEN = 5;
const GAP_MS = 2000; // do not open several forms on one site at the same instant

export interface QueueTab {
  id: string;
  tab: number;
  title: string;
  company: string;
  openedAt: number;
  attachResume: boolean;
  report: Report | null;
  submitted: "" | "clicked" | "confirmed";
}
export interface Application {
  id: string;
  url: string;
  title: string;
  company: string;
  location?: string;
  status: string;
  score?: number;
  created_at: string;
  submitted_at?: string;
}

const chains: Record<string, Promise<unknown>> = {};
/** Run tasks of one kind strictly one after another. */
export function inOrder<T>(kind: string, fn: () => Promise<T>): Promise<T> {
  const p = (chains[kind] ?? Promise.resolve()).then(fn);
  chains[kind] = p.catch(() => undefined);
  return p;
}

const read = async () => ((await chrome.storage.session.get("queueTabs")).queueTabs as QueueTab[] | undefined) ?? [];
/** Waits for a tab that is just being opened, so its page always finds itself here. */
export const tabs = () => inOrder("tabs", read);

const change = (fn: (t: QueueTab[]) => QueueTab[] | Promise<QueueTab[]>) => inOrder("tabs", async () => chrome.storage.session.set({ queueTabs: await fn(await read()) }));
const patch = (tab: number, p: Partial<QueueTab>) => change((t) => t.map((x) => (x.tab === tab ? { ...x, ...p } : x)));

export const entryFor = async (tab: number) => (await tabs()).find((t) => t.tab === tab);
/** The job being reviewed in this tab, if it was not submitted yet. */
export const mine = async (tab: number) => (await tabs()).find((t) => t.tab === tab && !t.submitted);

export async function reported(tab: number, r: Report): Promise<void> {
  const e = await entryFor(tab);
  // Frames report separately: "no form here" from one must not hide the form in another.
  if (e && (r.form || !e.report?.form)) await patch(tab, { report: r });
}

export const submitted = (tab: number, how: "clicked" | "confirmed") => patch(tab, { submitted: how });

chrome.tabs.onRemoved.addListener((id) => void change((t) => t.filter((x) => x.tab !== id)));

export const queued = async (): Promise<Application[]> =>
  (await api<Application[]>("GET", "/applications")).filter((a) => a.status === "queued").sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.created_at.localeCompare(b.created_at));

export async function waitingCount(tab: number): Promise<number> {
  const here = (await entryFor(tab))?.id;
  return (await queued().catch(() => [])).filter((a) => a.id !== here).length;
}

async function openTab(a: Application, attachResume: boolean, active: boolean): Promise<void> {
  const u = new URL(a.url);
  if (u.protocol !== "https:" && !__DEV__) throw new Error("This job has no safe link");
  if (isDeniedHost(u.hostname)) throw new Error("This site does not allow automation. Apply there yourself.");
  // Create and register as one step: a fast page that asks "am I in the queue?" waits for the answer (see tabs()).
  await change(async (x) => {
    const t = await chrome.tabs.create({ url: a.url, active });
    return [...x.filter((y) => y.id !== a.id), { id: a.id, tab: t.id!, title: a.title, company: a.company, openedAt: Date.now(), attachResume, report: null, submitted: "" }];
  });
}
declare const __DEV__: boolean;

async function focus(tab: number): Promise<void> {
  const t = await chrome.tabs.update(tab, { active: true });
  if (t?.windowId !== undefined) await chrome.windows.update(t.windowId, { focused: true });
}

/** Open and pre-fill jobs in background tabs. Nothing is submitted. */
export function prepare(ids: string[], attachResume: boolean): Promise<{ opened: number; full: boolean }> {
  return inOrder("open", async () => {
    const jobs = new Map((await queued()).map((a) => [a.id, a]));
    let opened = 0;
    for (const id of ids) {
      const now = await tabs();
      if (now.filter((t) => !t.submitted).length >= MAX_OPEN) return { opened, full: true };
      const a = jobs.get(id);
      if (!a || now.some((t) => t.id === id)) continue;
      if (opened) await new Promise((r) => setTimeout(r, GAP_MS));
      await openTab(a, attachResume, false);
      opened++;
    }
    return { opened, full: false };
  });
}

export async function show(id: string): Promise<void> {
  const open = (await tabs()).find((t) => t.id === id);
  if (open) return focus(open.tab);
  const a = (await queued()).find((x) => x.id === id);
  if (!a) throw new Error("This job is no longer in the queue");
  await inOrder("open", () => openTab(a, false, true));
}

/** From one reviewed job to the next: prepared tabs first, then the best one still waiting. */
export async function next(from: number): Promise<boolean> {
  const here = (await entryFor(from))?.id;
  const waiting = (await queued()).filter((a) => a.id !== here);
  const open = (await tabs()).filter((t) => t.tab !== from && !t.submitted && waiting.some((a) => a.id === t.id)).sort((a, b) => a.openedAt - b.openedAt)[0];
  if (open) await focus(open.tab);
  else if (waiting[0]) await inOrder("open", () => openTab(waiting[0], false, true));
  return !!(open || waiting[0]);
}
