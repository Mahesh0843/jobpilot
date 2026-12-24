// Background worker: the only part that holds your profile. Pages get single field values, never the whole profile,
// the backend token, or the resume (except when you attach it).
import { cityOf, type FieldDescriptor } from "./mapper";
import { ApiError, api } from "./api";
import { classify, resolve } from "./mapper";
import { isDeniedHost } from "./profile";
import { getPrivate, getResume, getSettings } from "./store";

// Keep content scripts (which run inside job pages) out of extension storage.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !tab.url) return;
  let host = "";
  try {
    host = new URL(tab.url).hostname;
  } catch {
    return;
  }
  if (isDeniedHost(host)) {
    await chrome.action.setBadgeText({ tabId: tab.id, text: "NO" });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#dc2626" });
    return; // LinkedIn/Naukri/etc: apply manually
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] });
  } catch {
    /* some frames cannot be injected; ignore */
  }
  await chrome.tabs.sendMessage(tab.id, { type: "jp-fill" }).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === "install") void chrome.runtime.openOptionsPage();
});

// ---------------------------------------------------------------------------------------------
// Writes to the backend, one at a time. If it is not running they wait in memory and are retried.
// ---------------------------------------------------------------------------------------------
type Write = { path: string; body: unknown; tab?: number };
let chain: Promise<unknown> = Promise.resolve();

function write(w: Write): Promise<boolean> {
  const next = chain.then(async () => {
    const { waiting = [] } = (await chrome.storage.session.get("waiting")) as { waiting?: Write[] };
    const queue = [...waiting, w].slice(-300);
    while (queue.length) {
      const { path, body, tab } = queue[0];
      try {
        const r = await api<{ id?: string }>("POST", path, body);
        if (tab !== undefined && r.id) await chrome.storage.session.set({ [`attempt-${tab}`]: { id: r.id, at: Date.now() } });
      } catch (e) {
        if (!(e instanceof ApiError) || e.status === 0 || e.status === 503) break; // not reachable or keychain locked: keep it
      }
      queue.shift();
    }
    await chrome.storage.session.set({ waiting: queue });
    return queue.length === 0;
  });
  chain = next.catch(() => undefined);
  return next;
}

// ---------------------------------------------------------------------------------------------
// Requests from job pages
// ---------------------------------------------------------------------------------------------
const CONFIRM_WITHIN = 10 * 60_000;

const handlers: Record<string, (msg: any, tab: number) => Promise<unknown>> = {
  /** What the page needs to know before filling: no personal values. */
  async "jp-begin"() {
    const s = await getSettings();
    const base = { autofillOnOpen: s.autofillOnOpen, useAiAnswers: s.useAiAnswers, hasProfile: false, error: "" };
    try {
      const { profile } = await getPrivate();
      return { ...base, hasProfile: !!profile?.basics.name };
    } catch (e) {
      return { ...base, error: (e as Error).message };
    }
  },

  /** The value for one field. */
  async "jp-resolve"({ desc }: { desc: FieldDescriptor }) {
    const { profile, resumeName } = await getPrivate();
    return profile ? resolve(desc, classify(desc), profile, { hasResume: !!resumeName }) : null;
  },

  async "jp-city"() {
    return cityOf((await getPrivate()).profile);
  },

  async "jp-resume"() {
    return getResume();
  },

  async "jp-answer"(msg) {
    if (!(await getSettings()).useAiAnswers) return { error: "AI answers are turned off in Options.", stop: true };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 280_000);
    try {
      return { data: await api("POST", "/answer", { question: msg.question, field: msg.field, job: msg.job, model: (await getSettings()).llmModel }, ctl.signal) };
    } catch (e) {
      // One question the backend refuses must not stop the others.
      return { error: (e as Error).message, stop: !(e instanceof ApiError) || e.status !== 422 };
    } finally {
      clearTimeout(timer);
    }
  },

  async "jp-audit"({ action, url, detail }) {
    return write({ path: "/audit", body: { action, url, detail } });
  },

  /** Submit was clicked: keep exactly what was in the form. */
  async "jp-attempt"({ application }, tab) {
    return write({ path: "/applications", body: application, tab });
  },

  /** The page says the application arrived. Only counts right after a Submit in the same tab. */
  async "jp-confirmed"(_msg, tab) {
    const key = `attempt-${tab}`;
    await chain;
    const { [key]: a } = await chrome.storage.session.get(key);
    if (!a || Date.now() - a.at > CONFIRM_WITHIN) return false;
    await api("PATCH", `/applications/${a.id}`, { status: "submitted" });
    await chrome.storage.session.remove(key);
    return true;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  const h = handlers[msg?.type];
  const from = sender.url ? new URL(sender.url).hostname : "";
  if (!h || sender.id !== chrome.runtime.id || sender.tab?.id === undefined || isDeniedHost(from)) return;
  h(msg, sender.tab.id).then(send, (e) => send({ error: (e as Error).message, stop: true }));
  return true; // async response
});
