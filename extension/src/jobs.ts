// Jobs page: boards, filters, ranked matches. Listings come from the local backend; scoring uses your stored profile there. Filters are kept in this browser.
import { api } from "./api";
import { getPrivate } from "./store";
import { el } from "./ui";

interface Job {
  id: number; company: string; title: string; location: string; apply_url: string; posted_at: string; first_seen: number;
  salary_min: number | null; salary_max: number | null; currency: string; score: number; reasons: string[]; matched: string[]; missing: string[]; application: string;
}
interface Source { id: number; ats: string; token: string; jobs: number; error: string }
interface Match { jobs: Job[]; matching: number; total: number; hidden: Record<string, number> }

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const status = (t: string) => ($<HTMLElement>("status").textContent = t);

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
      const rm = el("button", "", "Remove");
      rm.onclick = () => guard(rm, async () => {
        await api("DELETE", `/sources/${s.id}`);
        await showSources();
      });
      return el("div", "src", "", el("span", "", `${s.token} (${s.ats}, ${s.jobs} jobs)`), ...(s.error ? [el("span", "err", s.error)] : []), rm);
    }),
  );
  return src;
}

const APPLIED: Record<string, string> = { queued: "In your queue", skipped: "", submit_clicked: "Applied", submitted: "Applied", not_submitted: "Tried before" };
let shown: Job[] = [];

/** Returns what to tell you. Jobs you already queued or applied to are left out by the backend. */
async function enqueue(jobs: Job[]): Promise<string> {
  const scores = Object.fromEntries(jobs.map((j) => [j.id, j.score]));
  const r = await api<{ added: number; already: { title: string; status: string }[] }>("POST", "/queue", { job_ids: jobs.map((j) => j.id), scores });
  for (const j of jobs) j.application = r.already.find((x) => x.title === j.title)?.status ?? "queued";
  draw();
  return `${r.added} added to your queue.${r.already.length ? ` ${r.already.length} left out: already queued or applied (${r.already.slice(0, 3).map((x) => x.title).join(", ")}).` : ""}`;
}

let lastVisit = 0;
const draw = () => $<HTMLElement>("jobs").replaceChildren(...shown.map((j) => jobCard(j, lastVisit)));

function jobCard(j: Job, lastVisit: number): HTMLElement {
  const open = el("button", "", "Open application");
  open.onclick = () => /^https:\/\//.test(j.apply_url) && void chrome.tabs.create({ url: j.apply_url });
  const info = el("div", "", "", el("div", "t", j.title), el("div", "", [j.company, j.location, j.posted_at.slice(0, 10)].filter(Boolean).join(" · ")));
  if (lastVisit && j.first_seen > lastVisit) info.firstElementChild!.append(" ", el("span", "tag new", "new"));
  if (j.salary_max) info.append(el("div", "", `${j.currency} ${(j.salary_min ?? 0).toLocaleString()} to ${j.salary_max.toLocaleString()} a year`));
  info.append(el("ul", "", "", ...j.reasons.map((r) => el("li", "", r))));
  info.append(...j.matched.map((t) => el("span", "tag", `✓ ${t}`)), ...j.missing.slice(0, 8).map((t) => el("span", "tag miss", `${t}?`)));
  const mark = j.application in APPLIED ? APPLIED[j.application] : j.application ? "Applied" : "";
  const add = el("button", "primary", "Add to queue");
  add.onclick = () => guard(add, async () => void ($<HTMLElement>("bulkStatus").textContent = await enqueue([j])));
  return el("div", "job", "", el("div", "score", String(j.score)), info, el("div", "", "", mark ? el("span", "tag", mark) : add, el("br"), open));
}

async function find(): Promise<void> {
  const filters = readFilters();
  const { jobsSeenAt = 0 } = await chrome.storage.local.get("jobsSeenAt");
  await chrome.storage.local.set({ jobFilters: filters });
  if (!(await showSources()).length) throw new Error("Add at least one company job board first.");
  status("Fetching new listings…");
  await api("POST", "/jobs/refresh");
  await showSources();
  const m = await api<Match>("POST", "/jobs/match", { filters });
  const hidden = Object.entries(m.hidden).map(([k, n]) => `${n} ${k.toLowerCase()}`).join("; ");
  $<HTMLElement>("summary").textContent = `${m.matching} of ${m.total} jobs match${m.matching > m.jobs.length ? ` (best ${m.jobs.length} shown)` : ""}.${hidden ? ` Hidden: ${hidden}.` : ""}`;
  shown = m.jobs;
  lastVisit = jobsSeenAt;
  draw();
  $<HTMLElement>("bulk").hidden = !shown.length;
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
  const profile = await getPrivate().then((p) => p.profile, () => null);
  showFilters(jobFilters ?? { roles: [profile?.work[0]?.position].filter(Boolean), remote: true });
  const add = $<HTMLButtonElement>("add"), go = $<HTMLButtonElement>("go");
  add.onclick = () => guard(add, async () => {
    status("");
    await api("POST", "/sources", { board: $("board").value });
    $("board").value = "";
    await showSources();
  });
  go.onclick = () => guard(go, find);
  const all = $<HTMLButtonElement>("addAll");
  all.onclick = () => guard(all, async () => {
    const pick = shown.filter((j) => j.score >= Number($("min").value) && (!j.application || j.application === "skipped")).slice(0, 20);
    $<HTMLElement>("bulkStatus").textContent = pick.length ? await enqueue(pick) : "No new jobs with that score.";
  });
  await guard(go, async () => void (await showSources()));
}
void init();
