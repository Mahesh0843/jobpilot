// What you submitted, where and when. Read from the encrypted store in the local backend.
import { api } from "./api";
import { el } from "./ui";

interface Application {
  id: string; created_at: string; submitted_at?: string; url: string; title: string; company: string; status: string;
  answers: { label: string; value: string; source: string }[];
}
const STATUS: Record<string, string> = {
  submit_clicked: "Submit clicked", submitted: "Submitted", interview: "Interview", offer: "Offer", rejected: "Rejected", withdrawn: "Withdrawn", not_submitted: "Did not go through",
};
const SOURCE: Record<string, string> = { profile: "profile", saved: "saved answer", ai: "AI draft", you: "you" };
const say = (t: string) => (document.getElementById("status")!.textContent = t);

function card(a: Application): HTMLElement {
  const pick = el("select");
  pick.setAttribute("aria-label", "Status");
  for (const [v, t] of Object.entries(STATUS)) pick.append(Object.assign(el("option", "", t), { value: v, selected: v === a.status }));
  pick.onchange = () => attempt(() => api("PATCH", `/applications/${a.id}`, { status: pick.value }));
  const del = el("button", "", "Delete");
  del.onclick = () => confirm("Delete this application record?") && attempt(async () => {
    await api("DELETE", `/applications/${a.id}`);
    await load();
  });
  const link = el("a", "t", a.title || a.url);
  if (/^https?:\/\//.test(a.url)) link.href = a.url;
  link.target = "_blank";
  link.rel = "noreferrer";
  const info = el("div", "", "", link, el("br"), el("small", "", [a.company, new Date(a.submitted_at ?? a.created_at).toLocaleString()].filter(Boolean).join(" · ")));
  const rows = a.answers.map((x) => el("tr", "", "", el("td", "", x.label), el("td", "", x.value), el("td", "", SOURCE[x.source] ?? x.source)));
  return el("div", "app", "", el("div", "top", "", info, pick, del), el("details", "", "", el("summary", "", `${a.answers.length} answers sent`), el("table", "", "", ...rows)));
}

async function attempt(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    say("");
  } catch (e) {
    say((e as Error).message);
  }
}

async function load(): Promise<void> {
  const list = (await api<Application[]>("GET", "/applications"))
    .filter((a) => a.status !== "queued" && a.status !== "skipped")
    .sort((a, b) => (b.submitted_at ?? b.created_at).localeCompare(a.submitted_at ?? a.created_at));
  document.getElementById("list")!.replaceChildren(...(list.length ? list.map(card) : [el("p", "", "Nothing yet. Applications appear here after you submit a form.")]));
}
void attempt(load);
