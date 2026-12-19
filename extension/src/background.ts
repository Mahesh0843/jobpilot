// Service worker: toolbar button = "fill this page" on any site (except sites that forbid automation).
import { isDeniedHost } from "./profile";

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
