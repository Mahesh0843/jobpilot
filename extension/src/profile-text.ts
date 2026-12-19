// Pure helpers for the profile editor: text <-> structured lists, and merging a parsed resume into a profile.
import type { Profile } from "./profile";

type Work = Profile["work"][number];
type Edu = Profile["education"][number];

const cells = (line: string): string[] => line.split("|").map((c) => c.trim());

export function skillsToText(skills: Profile["skills"]): string {
  return skills.map((s) => s.name).join(", ");
}

export function textToSkills(text: string): Profile["skills"] {
  const seen = new Set<string>();
  const out: Profile["skills"] = [];
  for (const raw of text.split(/[,;\n]/)) {
    const name = raw.trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      out.push({ name });
    }
  }
  return out;
}

/** One job per line: Position | Company | Start | End   (blank End = present). First line = current/most recent. */
export function workToText(work: Profile["work"]): string {
  return work
    .filter((w) => w.name || w.position)
    .map((w) => [w.position, w.name, w.startDate, w.endDate].join(" | "))
    .join("\n");
}

export function textToWork(text: string, prev: Profile["work"]): Profile["work"] {
  const out: Work[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [position = "", name = "", startDate = "", endDate = ""] = cells(line);
    // Keep the job description (bullets) if this is the same job as before.
    const old = prev.find((w) => w.position === position && w.name === name);
    out.push({ position, name, startDate, endDate, summary: old?.summary ?? "" });
  }
  return out.length ? out : [{ name: "", position: "", startDate: "", endDate: "", summary: "" }];
}

/** One school per line: Degree | Field | Institution | Year | Score */
export function eduToText(edu: Profile["education"]): string {
  return edu.map((e) => [e.studyType, e.area, e.institution, e.endDate, e.score].join(" | ")).join("\n");
}

export function textToEdu(text: string): Profile["education"] {
  const out: Edu[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [studyType = "", area = "", institution = "", endDate = "", score = ""] = cells(line);
    out.push({ studyType, area, institution, endDate, score });
  }
  return out;
}

const hasWork = (w: Profile["work"] | undefined) => !!w?.some((x) => x.name || x.position);

/**
 * Merge a parsed resume into the current profile.
 * - Facts that come from the resume (contact, work, education, skills) replace the current values when the resume had them.
 * - Preferences the resume cannot know (CTC, notice period, authorization, EEO, saved answers) are never touched.
 * - Link fields are only filled if you have not already entered one.
 */
export function applyParsed(current: Profile, parsed: Partial<Profile>): Profile {
  const p: Profile = JSON.parse(JSON.stringify(current));
  const b = parsed.basics;
  if (b) {
    for (const k of ["name", "email", "phone"] as const) if (b[k]) p.basics[k] = b[k];
    if (b.summary && !p.basics.summary) p.basics.summary = b.summary;
    for (const k of ["city", "region", "countryCode"] as const) if (b.location?.[k]) p.basics.location[k] = b.location[k];
    if (b.profiles?.length) p.basics.profiles = b.profiles;
  }
  if (hasWork(parsed.work)) p.work = parsed.work!;
  if (parsed.education?.length) p.education = parsed.education;
  if (parsed.skills?.length) p.skills = parsed.skills;
  const e = parsed.extensions;
  if (e) {
    for (const k of ["yearsExperience", "linkedin", "github", "website", "portfolio"] as const) {
      if (e[k] && !p.extensions[k]) p.extensions[k] = e[k] as string;
    }
  }
  return p;
}

/** Which form element should a backend warning path highlight? */
export function warningTarget(path: string): string {
  if (path === "work" || path.startsWith("work.")) return "#workText";
  if (path === "education" || path.startsWith("education.")) return "#eduText";
  if (path === "skills") return "#skillsText";
  if (path === "basics.location") return '[data-path="basics.location.city"]';
  return `[data-path="${path}"]`;
}
