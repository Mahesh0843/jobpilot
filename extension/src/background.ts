// Service worker: toolbar button = "fill this page" on any site (except sites that forbid automation).
import { isDeniedHost } from "./profile";
import { getProfile, getSettings } from "./store";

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

// Content scripts cannot call http://127.0.0.1 from an https page, so they ask us. We read the profile ourselves
// (it never travels through the page) and talk only to the local backend.
chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (msg?.type !== "jp-answer" || sender.id !== chrome.runtime.id) return;
  void (async () => {
    const settings = await getSettings();
    if (!settings.useAiAnswers) return send({ ok: false, error: "AI answers are turned off in Options." });
    if (!settings.backendToken) return send({ ok: false, error: "Paste the backend token in Options first." });
    const profile = await getProfile();
    if (!profile) return send({ ok: false, error: "No profile saved yet." });
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 150_000);
    try {
      const r = await fetch(settings.backendUrl.replace(/\/$/, "") + "/answer", {
        method: "POST",
        headers: { Authorization: `Bearer ${settings.backendToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ question: msg.question, field: msg.field, job: msg.job, profile, model: settings.llmModel }),
        signal: ctl.signal,
      });
      if (!r.ok) {
        let detail = `Backend error ${r.status}`;
        try {
          const j = await r.json();
          if (typeof j.detail === "string") detail = j.detail;
        } catch {
          /* not JSON */
        }
        return send({ ok: false, error: detail });
      }
      send({ ok: true, data: await r.json() });
    } catch {
      send({ ok: false, error: "Cannot reach the local backend. Is it running?" });
    } finally {
      clearTimeout(timer);
    }
  })();
  return true; // async response
});
