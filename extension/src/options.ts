import { emptyProfile, withDefaults, type Profile, type ResumeFile, type Settings } from "./profile";
import { applyParsed, eduToText, skillsToText, textToEdu, textToSkills, textToWork, warningTarget, workToText } from "./profile-text";
import { deleteAll, getAudit, getProfile, getResume, getSettings, saveProfile, saveResume, saveSettings } from "./store";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Obj = Record<string, any>;

function getPath(o: Obj, path: string): any {
  return path.split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), o);
}
function setPath(o: Obj, path: string, v: any): void {
  const keys = path.split(".");
  let cur = o;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = v;
    else {
      if (cur[k] == null) cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
      cur = cur[k];
    }
  });
}

const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>("[data-path]"));
const ta = (id: string) => $<HTMLTextAreaElement>(id);

function render(p: Profile): void {
  for (const f of fields()) {
    const v = getPath(p, f.dataset.path!);
    f.value = f.dataset.list ? (v ?? []).join(", ") : v == null ? "" : String(v);
  }
  ta("saved").value = p.extensions.savedAnswers.map((s) => `${s.question} || ${s.answer}`).join("\n");
  ta("workText").value = workToText(p.work);
  ta("eduText").value = eduToText(p.education);
  ta("skillsText").value = skillsToText(p.skills);
}

function collect(base: Profile): Profile {
  const p: Profile = JSON.parse(JSON.stringify(base));
  for (const f of fields()) {
    const path = f.dataset.path!;
    if (f.dataset.list) setPath(p, path, f.value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
    else if (f.type === "number") setPath(p, path, f.value === "" ? null : Number(f.value));
    else setPath(p, path, f.value.trim());
  }
  p.work = textToWork(ta("workText").value, base.work);
  p.education = textToEdu(ta("eduText").value);
  p.skills = textToSkills(ta("skillsText").value);
  p.extensions.savedAnswers = ta("saved")
    .value.split("\n")
    .map((l) => l.split("||"))
    .filter((parts) => parts.length >= 2 && parts[0].trim() && parts.slice(1).join("||").trim())
    .map((parts) => ({ question: parts[0].trim(), answer: parts.slice(1).join("||").trim() }));
  // Empty EEO fields fall back to the safe default.
  for (const k of ["gender", "race", "veteran", "disability"] as const) if (!p.extensions[k]) p.extensions[k] = "prefer_not_to_say";
  return p;
}

function flash(msg: string): void {
  const s = $("status");
  s.textContent = msg;
  setTimeout(() => (s.textContent = ""), 2500);
}

async function renderResume(): Promise<void> {
  const r = await getResume();
  $("resumeInfo").innerHTML = r ? `<small>Stored: <b>${r.name.replace(/[<>&]/g, "")}</b></small>` : "<small>No resume stored yet.</small>";
}

async function renderAudit(): Promise<void> {
  const log = (await getAudit()).slice(-25).reverse();
  $("audit").textContent = log.length
    ? log.map((e) => `${e.ts}  ${e.action}  ${e.url}  ${JSON.stringify(e.detail)}`).join("\n")
    : "(empty)";
}

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readSettings(): Settings {
  return {
    autofillOnOpen: $<HTMLInputElement>("auto").checked,
    backendUrl: $<HTMLInputElement>("backendUrl").value.trim() || "http://127.0.0.1:8765",
    backendToken: $<HTMLInputElement>("backendToken").value.trim(),
    useLlm: $<HTMLInputElement>("useLlm").checked,
    useAiAnswers: $<HTMLInputElement>("useAiAnswers").checked,
    llmModel: $<HTMLInputElement>("llmModel").value.trim() || "qwen2.5:7b",
  };
}

// --------------------------------------------------------------------------------------------
// Resume parsing (talks to the local backend only)
// --------------------------------------------------------------------------------------------
interface Warning {
  path: string;
  reason: string;
}
interface ParseResponse {
  profile: Partial<Profile>;
  warnings: Warning[];
  llm: { requested: boolean; used: boolean; filled: string[]; note: string };
}

function clearChecks(): void {
  document.querySelectorAll(".check").forEach((e) => e.classList.remove("check"));
  $("warnings").innerHTML = "";
}

function showWarnings(warnings: Warning[], extra: string[]): void {
  clearChecks();
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  for (const w of warnings) document.querySelector(warningTarget(w.path))?.classList.add("check");
  const items = [...extra, ...warnings.map((w) => w.reason)];
  $("warnings").innerHTML = items.length ? `<b>Please check:</b><ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "";
}

async function parseResume(current: Profile): Promise<Profile | null> {
  const status = $("parseStatus");
  const resume = await getResume();
  if (!resume) {
    status.textContent = "Upload your resume first (Resume file section below).";
    return null;
  }
  const s = readSettings();
  if (!s.backendToken) {
    status.textContent = "Paste the backend token first.";
    return null;
  }
  await saveSettings({ ...(await getSettings()), ...s });
  status.textContent = "Parsing…";
  const form = new FormData();
  form.append("file", new Blob([fromBase64(resume.b64) as BlobPart], { type: resume.type }), resume.name);
  form.append("use_llm", String(s.useLlm));
  let res: Response;
  try {
    res = await fetch(s.backendUrl.replace(/\/$/, "") + "/parse", {
      method: "POST",
      headers: { Authorization: `Bearer ${s.backendToken}` },
      body: form,
    });
  } catch {
    status.textContent = "Cannot reach the backend. Is it running? (see README)";
    return null;
  }
  if (!res.ok) {
    let detail = `Error ${res.status}`;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      /* not JSON */
    }
    status.textContent = detail;
    return null;
  }
  const data = (await res.json()) as ParseResponse;
  const merged = applyParsed(current, data.profile);
  render(merged);
  const extra: string[] = [];
  if (data.llm.requested && !data.llm.used) extra.push(`Local AI was not used: ${data.llm.note}`);
  else if (data.llm.note) extra.push(data.llm.note);
  showWarnings(data.warnings, extra);
  status.textContent = "Draft loaded. Review the highlighted parts, then click Save.";
  return merged;
}

// --------------------------------------------------------------------------------------------
async function init(): Promise<void> {
  let profile = (await getProfile()) ?? emptyProfile();
  render(profile);
  const settings = await getSettings();
  $<HTMLInputElement>("auto").checked = settings.autofillOnOpen;
  $<HTMLInputElement>("backendUrl").value = settings.backendUrl;
  $<HTMLInputElement>("backendToken").value = settings.backendToken;
  $<HTMLInputElement>("useLlm").checked = settings.useLlm;
  $<HTMLInputElement>("useAiAnswers").checked = settings.useAiAnswers;
  $<HTMLInputElement>("llmModel").value = settings.llmModel;
  await renderResume();
  await renderAudit();

  $("save").addEventListener("click", async () => {
    profile = collect(profile);
    await saveProfile(profile);
    await saveSettings(readSettings());
    clearChecks();
    flash("Saved");
  });

  $("parse").addEventListener("click", async () => {
    const merged = await parseResume(collect(profile));
    if (merged) profile = merged; // still a draft: not saved until you click Save
  });

  $("resume").addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return flash("Resume must be under 10 MB");
    const r: ResumeFile = { name: f.name, type: f.type || "application/pdf", b64: toBase64(await f.arrayBuffer()) };
    await saveResume(r);
    await renderResume();
    flash("Resume stored");
  });

  $("export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(collect(profile), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "jobpilot-profile.json";
    a.click();
  });

  $("import").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      profile = withDefaults(JSON.parse(await f.text()));
      render(profile);
      flash("Imported (click Save to keep it)");
    } catch {
      flash("Not a valid JSON file");
    }
  });

  $("wipe").addEventListener("click", async () => {
    if (prompt("This deletes your profile, resume, settings and audit log from this browser.\nType DELETE to confirm.") !== "DELETE") return;
    const old = await getSettings();
    await deleteAll();
    // Job boards and listings are public data, but the choice of companies is yours: clear that too.
    const cleared = !old.backendToken || (await fetch(old.backendUrl.replace(/\/$/, "") + "/jobs", { method: "DELETE", headers: { Authorization: `Bearer ${old.backendToken}` } }).then((r) => r.ok, () => false));
    profile = emptyProfile();
    render(profile);
    clearChecks();
    await renderResume();
    await renderAudit();
    flash(cleared ? "All data deleted" : "Browser data deleted. Backend was not reachable: delete ~/.jobpilot yourself");
  });
}

void init();
