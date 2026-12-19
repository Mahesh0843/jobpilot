import { emptyProfile, withDefaults, type Profile } from "./profile";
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

function render(p: Profile): void {
  for (const f of fields()) {
    const v = getPath(p, f.dataset.path!);
    f.value = f.dataset.list ? (v ?? []).join(", ") : v == null ? "" : String(v);
  }
  $<HTMLTextAreaElement>("saved").value = p.extensions.savedAnswers.map((s) => `${s.question} || ${s.answer}`).join("\n");
}

function collect(base: Profile): Profile {
  const p: Profile = JSON.parse(JSON.stringify(base));
  for (const f of fields()) {
    const path = f.dataset.path!;
    if (f.dataset.list) setPath(p, path, f.value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
    else if (f.type === "number") setPath(p, path, f.value === "" ? null : Number(f.value));
    else setPath(p, path, f.value.trim());
  }
  p.extensions.savedAnswers = $<HTMLTextAreaElement>("saved")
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

async function init(): Promise<void> {
  let profile = (await getProfile()) ?? emptyProfile();
  render(profile);
  $<HTMLInputElement>("auto").checked = (await getSettings()).autofillOnOpen;
  await renderResume();
  await renderAudit();

  $("save").addEventListener("click", async () => {
    profile = collect(profile);
    await saveProfile(profile);
    await saveSettings({ autofillOnOpen: $<HTMLInputElement>("auto").checked });
    flash("Saved");
  });

  $("resume").addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return flash("Resume must be under 10 MB");
    await saveResume({ name: f.name, type: f.type || "application/pdf", b64: toBase64(await f.arrayBuffer()) });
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
    if (prompt('This deletes your profile, resume, settings and audit log from this browser.\nType DELETE to confirm.') !== "DELETE") return;
    await deleteAll();
    profile = emptyProfile();
    render(profile);
    await renderResume();
    await renderAudit();
    flash("All data deleted");
  });
}

void init();
