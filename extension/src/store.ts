// Where things live:
//  - private data (profile, resume, applications, audit trail): encrypted in the local backend
//  - a copy of the profile: chrome.storage.session, which is memory only and gone when the browser closes
//  - settings: chrome.storage.local
// Content scripts cannot read any of it. They ask the background worker for one field at a time.
import { api } from "./api";
import { DEFAULT_SETTINGS, withDefaults, type Profile, type ResumeFile, type Settings } from "./profile";

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set({ settings: s });
}

export interface Private {
  profile: Profile | null;
  resumeName: string;
  keyStorage: "keychain" | "file";
}

/** Throws ApiError when the backend is needed but not reachable. */
export async function getPrivate(refresh = false): Promise<Private> {
  const { vault } = await chrome.storage.session.get("vault");
  if (vault && !refresh) return { ...vault, profile: vault.profile && withDefaults(vault.profile) };
  let r = await api<{ profile: Profile | null; resume_name: string; key_storage: Private["keyStorage"] }>("GET", "/private");
  if (await moveOldData(r)) r = await api("GET", "/private");
  const v: Private = { profile: r.profile && withDefaults(r.profile), resumeName: r.resume_name, keyStorage: r.key_storage };
  await chrome.storage.session.set({ vault: v });
  return v;
}

/** Early versions kept the profile and resume unencrypted in this browser. Move them, and only then remove the old copy. */
async function moveOldData(now: { profile: Profile | null; resume_name: string }): Promise<boolean> {
  const old = await chrome.storage.local.get(["profile", "resume", "auditLog"]);
  let moved = false;
  if (old.profile && !now.profile) {
    await api("PUT", "/profile", { profile: old.profile });
    await chrome.storage.local.remove("profile");
    moved = true;
  }
  if (old.resume && !now.resume_name) {
    await api("PUT", "/resume", old.resume);
    await chrome.storage.local.remove("resume");
    moved = true;
  }
  if (old.auditLog) await chrome.storage.local.remove("auditLog");
  return moved;
}

/** True if an unencrypted copy is still in this browser because the backend already has a different one. */
export async function hasOldCopy(): Promise<boolean> {
  const old = await chrome.storage.local.get(["profile", "resume"]);
  return !!(old.profile || old.resume);
}

export async function saveProfile(p: Profile): Promise<void> {
  await api("PUT", "/profile", { profile: p });
  await getPrivate(true);
}

export async function saveResume(r: ResumeFile): Promise<void> {
  await api("PUT", "/resume", r);
  await getPrivate(true);
}

export const getResume = (): Promise<ResumeFile> => api("GET", "/resume");

export interface AuditEntry {
  ts: string;
  action: string;
  url: string;
  detail: Record<string, number | string>;
}

export const getAudit = (limit: number): Promise<AuditEntry[]> => api("GET", `/audit?limit=${limit}`);

/** "Delete all my data". Returns a problem to show, or "". */
export async function deleteAll(): Promise<string> {
  let problem = "";
  try {
    await api("DELETE", "/everything");
  } catch (e) {
    problem = (e as Error).message;
  }
  await chrome.storage.local.clear();
  await chrome.storage.session.clear();
  return problem;
}
