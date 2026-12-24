// Profile shape: JSON Resume (basics/work/education/skills) + JobPilot extensions.
// Pure types and helpers only. No chrome.* access here so the mapper stays unit-testable.

import DENIED_HOSTS from "../../shared/denied-hosts.json";

export interface Profile {
  basics: {
    name: string;
    email: string;
    phone: string;
    summary: string;
    location: { city: string; region: string; countryCode: string; postalCode: string; address: string };
    profiles: { network: string; url: string }[];
  };
  work: { name: string; position: string; startDate: string; endDate: string; summary: string }[];
  education: { institution: string; area: string; studyType: string; endDate: string; score: string }[];
  skills: { name: string }[];
  extensions: {
    yearsExperience: string; // as typed, e.g. "4" or "4.5"
    noticePeriodDays: number | null;
    currentCTC: string; // as typed, e.g. "18 LPA"
    expectedCTC: string;
    linkedin: string;
    github: string;
    portfolio: string;
    website: string;
    /** ISO country codes you are legally authorized to work in, e.g. ["IN"]. Only these are ever answered "Yes". */
    authorizedCountries: string[];
    needsSponsorship: "yes" | "no" | "";
    willingToRelocate: "yes" | "no" | "";
    /** EEO answers. "prefer_not_to_say" unless you set something yourself. */
    gender: string;
    race: string;
    veteran: string;
    disability: string;
    savedAnswers: { question: string; answer: string }[];
  };
}

export interface ResumeFile {
  name: string;
  type: string;
  b64: string;
}

export interface Settings {
  autofillOnOpen: boolean;
  backendUrl: string;
  backendToken: string;
  useLlm: boolean;
  /** Draft answers to unmapped screening questions with the local AI (needs the backend). Off by default. */
  useAiAnswers: boolean;
  llmModel: string;
  /** Attach the resume when a job is prepared from the queue. Off by default: many sites upload it at once. */
  attachInQueue: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  autofillOnOpen: true,
  backendUrl: "http://127.0.0.1:8765",
  backendToken: "",
  useLlm: false,
  useAiAnswers: false,
  llmModel: "qwen2.5:7b",
  attachInQueue: false,
};

export function emptyProfile(): Profile {
  return {
    basics: {
      name: "",
      email: "",
      phone: "",
      summary: "",
      location: { city: "", region: "", countryCode: "", postalCode: "", address: "" },
      profiles: [],
    },
    work: [{ name: "", position: "", startDate: "", endDate: "", summary: "" }],
    education: [],
    skills: [],
    extensions: {
      yearsExperience: "",
      noticePeriodDays: null,
      currentCTC: "",
      expectedCTC: "",
      linkedin: "",
      github: "",
      portfolio: "",
      website: "",
      authorizedCountries: [],
      needsSponsorship: "",
      willingToRelocate: "",
      gender: "prefer_not_to_say",
      race: "prefer_not_to_say",
      veteran: "prefer_not_to_say",
      disability: "prefer_not_to_say",
      savedAnswers: [],
    },
  };
}

/** Fill any missing keys from defaults so older/partial saved profiles never crash the mapper. */
export function withDefaults(p: Partial<Profile> | null | undefined): Profile {
  const d = emptyProfile();
  if (!p) return d;
  const basics = { ...d.basics, ...(p.basics ?? {}) };
  basics.location = { ...d.basics.location, ...(p.basics?.location ?? {}) };
  basics.profiles = p.basics?.profiles ?? [];
  return {
    basics,
    work: p.work && p.work.length ? p.work.map((w) => ({ ...d.work[0], ...w })) : d.work,
    education: p.education ?? [],
    skills: p.skills ?? [],
    extensions: { ...d.extensions, ...(p.extensions ?? {}) },
  };
}

/**
 * Sites that forbid automation. The extension refuses to run on them; you apply manually.
 * Same list as the backend. Matched against the hostname (exact or subdomain).
 */

export function isDeniedHost(host: string): boolean {
  const h = host.toLowerCase();
  return DENIED_HOSTS.some((d) => h === d || h.endsWith("." + d));
}
