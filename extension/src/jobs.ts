// Jobs page: boards, filters, ranked matches. Listings come from the local backend; profile and filters stay in this browser.
import { getProfile, getSettings } from "./store";

interface Job {
  id: number; company: string; title: string; location: string; apply_url: string; posted_at: string; first_seen: number;
  salary_min: number | null; salary_max: number | null; currency: string; score: number; reasons: string[]; matched: string[]; missing: string[];
}
interface Source { id: number; ats: string; token: string; jobs: number; error: string }
interface Match { jobs: Job[]; matching: number; total: number; hidden: Record<string, number> }

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const status = (t: string) => ($<HTMLElement>("status").textContent = t);

/** Build elements with textContent only: job ads are untrusted text and must never become HTML. */
function el(tag: string, cls = "", text = "", ...kids: Node[]): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  e.append(...kids);
  return e;
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const s = await getSettings();
  if (!s.backendToken) throw new Error("Paste the backend token in Options first.");
  let r: Response;
  try {
    r = await fetch(s.backendUrl.replace(/\/$/, "") + path, {
      method,
      headers: { Authorization: `Bearer ${s.backendToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Cannot reach the backend. Is it running? (see README)");
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(typeof data?.detail === "string" ? data.detail : `Backend error ${r.status}`);
  return data as T;
}

const lists = () => Array.from(document.querySelectorAll<HTMLInputElement>("[data-f]"));

function readFilters(): Record<string, unknown> {
  const f: Record<string, unknown> = { remote: $("remote").checked, salary_min: $("sal").value ? Number($("sal").value) : null, currency: $("cur").value.trim().toUpperCase() };
  for (const i of lists()) f[i.dataset.f!] = i.value.split(",").map((x) => x.trim()).filter(Boolean);
  return f;
}

function showFilters(f: Record<string, any>): void {
  for (const i of lists()) i.value = (f[i.dataset.f!] ?? []).join(", ");
  $("remote").checked = f.remote ?? true;
  $("sal").value = f.salary_min ?? "";
  $("cur").value = f.currency ?? "";
}

async function showSources(): Promise<Source[]> {
  const src = await api<Source[]>("GET", "/sources");
  $<HTMLElement>("sources").replaceChildren(
    ...src.map((s) => {
      const rm = el("button", "", "Remove") as HTMLButtonElement;
      rm.onclick = () => guard(rm, async () => {
        await api("DELETE", `/sources/${s.id}`);
        await showSources();
      });
      return el("div", "src", "", el("span", "", `${s.token} (${s.ats}, ${s.jobs} jobs)`), ...(s.error ? [el("span", "err", s.error)] : []), rm);
    }),
  );
  return src;
}

function jobCard(j: Job, lastVisit: number): HTMLElement {
  const open = el("button", "", "Open application") as HTMLButtonElement;
  open.onclick = () => /^https:\/\//.test(j.apply_url) && void chrome.tabs.create({ url: j.apply_url });
  const info = el("div", "", "", el("div", "t", j.title), el("div", "", [j.company, j.location, j.posted_at.slice(0, 10)].filter(Boolean).join(" · ")));
  if (lastVisit && j.first_seen > lastVisit) info.firstElementChild!.append(" ", el("span", "tag new", "new"));
  if (j.salary_max) info.append(el("div", "", `${j.currency} ${(j.salary_min ?? 0).toLocaleString()} to ${j.salary_max.toLocaleString()} a year`));
  info.append(el("ul", "", "", ...j.reasons.map((r) => el("li", "", r))));
  info.append(...j.matched.map((t) => el("span", "tag", `✓ ${t}`)), ...j.missing.slice(0, 8).map((t) => el("span", "tag miss", `${t}?`)));
  return el("div", "job", "", el("div", "score", String(j.score)), info, el("div", "", "", open));
}

async function find(): Promise<void> {
  const profile = await getProfile();
  if (!profile) throw new Error("Save your profile in Options first.");
  const filters = readFilters();
  const { jobsSeenAt = 0 } = await chrome.storage.local.get("jobsSeenAt");
  await chrome.storage.local.set({ jobFilters: filters });
  if (!(await showSources()).length) throw new Error("Add at least one company job board first.");
  status("Fetching new listings…");
  await api("POST", "/jobs/refresh");
  await showSources();
  // Only what scoring needs leaves this page, and only to the local backend.
  const slim = { skills: profile.skills, work: profile.work, extensions: { yearsExperience: profile.extensions.yearsExperience } };
  const m = await api<Match>("POST", "/jobs/match", { profile: slim, filters });
  const hidden = Object.entries(m.hidden).map(([k, n]) => `${n} ${k.toLowerCase()}`).join("; ");
  $<HTMLElement>("summary").textContent = `${m.matching} of ${m.total} jobs match${m.matching > m.jobs.length ? ` (best ${m.jobs.length} shown)` : ""}.${hidden ? ` Hidden: ${hidden}.` : ""}`;
  $<HTMLElement>("jobs").replaceChildren(...m.jobs.map((j) => jobCard(j, jobsSeenAt)));
  await chrome.storage.local.set({ jobsSeenAt: Date.now() / 1000 });
  status("");
}

async function guard(btn: HTMLButtonElement, fn: () => Promise<void>): Promise<void> {
  btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    status((e as Error).message);
  } finally {
    btn.disabled = false;
  }
}

async function init(): Promise<void> {
  const { jobFilters } = await chrome.storage.local.get("jobFilters");
  const profile = await getProfile();
  showFilters(jobFilters ?? { roles: [profile?.work[0]?.position].filter(Boolean), remote: true });
  const add = $<HTMLButtonElement>("add"), go = $<HTMLButtonElement>("go");
  add.onclick = () => guard(add, async () => {
    status("");
    await api("POST", "/sources", { board: $("board").value });
    $("board").value = "";
    await showSources();
  });
  go.onclick = () => guard(go, find);
  await guard(go, async () => void (await showSources()));
}
void init();
