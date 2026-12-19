// chrome.storage wrappers. Everything stays on this machine (chrome.storage.local).
import { DEFAULT_SETTINGS, withDefaults, type Profile, type ResumeFile, type Settings } from "./profile";

export async function getProfile(): Promise<Profile | null> {
  const { profile } = await chrome.storage.local.get("profile");
  return profile ? withDefaults(profile) : null;
}

export async function saveProfile(p: Profile): Promise<void> {
  await chrome.storage.local.set({ profile: p });
}

export async function getResume(): Promise<ResumeFile | null> {
  const { resume } = await chrome.storage.local.get("resume");
  return resume ?? null;
}

export async function saveResume(r: ResumeFile | null): Promise<void> {
  if (r) await chrome.storage.local.set({ resume: r });
  else await chrome.storage.local.remove("resume");
}

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set({ settings: s });
}

export interface AuditEntry {
  ts: string;
  action: string;
  url: string;
  detail: Record<string, number | string>;
}

const AUDIT_CAP = 500;

/** Append-only-ish audit trail. Records counts and the page URL, never field values or resume text. */
export async function audit(action: string, url: string, detail: Record<string, number | string> = {}): Promise<void> {
  const { auditLog } = await chrome.storage.local.get("auditLog");
  const log: AuditEntry[] = auditLog ?? [];
  log.push({ ts: new Date().toISOString(), action, url, detail });
  await chrome.storage.local.set({ auditLog: log.slice(-AUDIT_CAP) });
}

export async function getAudit(): Promise<AuditEntry[]> {
  const { auditLog } = await chrome.storage.local.get("auditLog");
  return auditLog ?? [];
}

/** "Delete all my data". */
export async function deleteAll(): Promise<void> {
  await chrome.storage.local.clear();
}
