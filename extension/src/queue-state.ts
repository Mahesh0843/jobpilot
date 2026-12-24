import type { QueueTab } from "./queue";

const SILENT_MS = 25_000;

/** One plain sentence about a queued job. Pure, unit-tested. */
export function stateOf(t: QueueTab | undefined, now = Date.now()): { kind: "" | "ready" | "you" | "busy"; text: string; ready: boolean } {
  const s = (kind: "" | "ready" | "you" | "busy", text: string) => ({ kind, text, ready: kind === "ready" });
  if (!t) return s("", "Waiting");
  if (t.submitted === "clicked") return s("you", "Submit clicked: check that it went through");
  const r = t.report;
  if (!r) return now - t.openedAt > SILENT_MS ? s("you", "Open it and click the JobPilot icon: this site is not filled automatically") : s("busy", "Opening…");
  if (r.login) return s("you", "Needs you: sign in or create an account");
  if (!r.form) return s("you", "Needs you: no form found. The job may be closed, or the form is behind an Apply button");
  if (r.busy) return s("busy", "Filling…");
  const need = [r.red ? `${r.red} field${r.red > 1 ? "s" : ""}` : "", r.captcha ? "a CAPTCHA" : ""].filter(Boolean).join(" and ");
  const done = `${r.green + r.amber} filled${r.amber ? `, ${r.amber} to check` : ""}`;
  return need ? s("you", `Needs you: ${need} (${done})`) : s("ready", `Ready to review (${done})`);
}
