// Pure field-mapping logic: descriptor -> canonical key -> value from the profile.
// No DOM and no chrome.* here, so every decision is unit-testable.
//
// Rule of thumb: when unsure, return a blank resolution. A blank field is flagged for the user;
// a wrong answer is submitted.

import type { Profile } from "./profile";

export type FieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "file";

export interface Option {
  value: string;
  label: string;
}

export interface FieldDescriptor {
  kind: FieldKind;
  inputType: string;
  name: string;
  htmlId: string;
  autocomplete: string;
  placeholder: string;
  /** Label candidates, best first (aria-labelledby, aria-label, <label>, group legend, nearby text). */
  labels: string[];
  required: boolean;
  options: Option[];
}

export type Key =
  | "first_name"
  | "last_name"
  | "full_name"
  | "email"
  | "phone"
  | "linkedin"
  | "github"
  | "portfolio"
  | "website"
  | "current_company"
  | "current_title"
  | "years_experience"
  | "notice_period"
  | "current_ctc"
  | "expected_ctc"
  | "authorized_to_work"
  | "sponsorship"
  | "relocate"
  | "gender"
  | "race"
  | "veteran"
  | "disability"
  | "location"
  | "city"
  | "state"
  | "country"
  | "postal_code"
  | "address"
  | "resume";

export interface Match {
  key: Key | null;
  confidence: number;
  via: "autocomplete" | "label" | "name" | "type" | "none";
}

export type Tone = "green" | "amber" | "red" | "none";

export interface Resolution {
  status: "fill" | "blank";
  /** Text to type, or the option value to select/click, or "resume" for file inputs. */
  value?: string;
  tone: Tone;
  source?: "profile" | "saved";
  reason?: string;
}

export interface Context {
  hasResume: boolean;
}

// ---------------------------------------------------------------------------------------------
// Text normalisation
// ---------------------------------------------------------------------------------------------

export function norm(s: string): string {
  return (s || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[_\-[\]().:*/,?!&|\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------------------------
// Classification: which canonical key is this field asking for?
// ---------------------------------------------------------------------------------------------

// Order matters: more specific rules first. Patterns run on norm()-alised text.
const RULES: [Key, RegExp][] = [
  ["first_name", /\b(first|given|fore) name\b|^fname$/],
  ["last_name", /\b(last|family|sur) name\b|^lname$/],
  ["full_name", /^(your |full |legal |candidate )?(full )?name$|\bfull name\b|\blegal name\b/],
  ["email", /\be ?mail\b/],
  ["phone", /\b(phone|mobile|telephone|contact number|cell)\b/],
  ["linkedin", /linkedin/],
  ["github", /github/],
  ["portfolio", /\bportfolio\b|\bpersonal (web ?site|site|url)\b/],
  ["website", /\b(website|web site|other website|other url)\b|^url$/],
  [
    "current_company",
    /\b(current|present|most recent|latest|last) (company|employer|organi[sz]ation)\b|^(company|employer|organi[sz]ation)( name)?$/,
  ],
  [
    "current_title",
    /\b(current|present|most recent|latest) (job )?(title|position|designation)\b|^(current |present )?(job )?(title|role|designation)$/,
  ],
  // Deliberately narrow: "years of experience with <skill>" must NOT match (that is a skill-specific claim).
  [
    "years_experience",
    /\b(total|overall) (years? of )?(work |professional |relevant |it )?experience\b|\byears? of (total |overall |professional |work |relevant )experience\b|^years? of experience$|\bexperience in years\b|^total (work )?experience\b/,
  ],
  ["notice_period", /\bnotice\b/],
  ["current_ctc", /\b(current|present|existing|fixed) (ctc|salary|compensation|package|annual salary|pay)\b/],
  [
    "expected_ctc",
    /\b(expected|desired|expectation|target) (ctc|salary|compensation|package|pay)\b|\bsalary expectations?\b|\bctc expectations?\b|\bexpected annual\b/,
  ],
  ["authorized_to_work", /\b(authori[sz]ed|eligible|legally permitted|legal right) to work\b|\bwork authori[sz]ation\b/],
  ["sponsorship", /\bsponsor/],
  ["relocate", /\brelocat/],
  ["gender", /\bgender\b/],
  ["race", /\b(race|ethnicity|hispanic|latino|latinx)\b/],
  ["veteran", /\bveteran\b/],
  ["disability", /\bdisabilit/],
  ["location", /^(current )?location( city)?$/],
  ["city", /\bcity\b/],
  ["state", /^(state|province|region)$|\bstate province\b/],
  ["country", /\bcountry\b/],
  ["postal_code", /\b(zip|postal)( code)?\b|\bpin ?code\b/],
  ["address", /\bstreet address\b|^address( line 1)?$|^current address$/],
];

const AUTOCOMPLETE: Record<string, Key> = {
  "given-name": "first_name",
  "family-name": "last_name",
  name: "full_name",
  email: "email",
  tel: "phone",
  "address-level2": "city",
  "address-level1": "state",
  "country-name": "country",
  country: "country",
  "postal-code": "postal_code",
  organization: "current_company",
  "organization-title": "current_title",
  "street-address": "address",
  "address-line1": "address",
};

/** Keys whose rules only ever answer choices (yes/no, EEO). They may match full questions; facts may not. */
const CHOICE_KEYS = new Set<Key>(["authorized_to_work", "sponsorship", "relocate", "gender", "race", "veteran", "disability"]);

/**
 * "Are you subject to any agreement with your current employer?" mentions an employer but does not ask for its name.
 * A profile fact may only go into a field whose label names that fact, never into a yes/no or open question.
 */
function isQuestionAbout(n: string, key: Key): boolean {
  if (/^(are|is|do|does|did|have|has|had|can|could|will|would|were|was|should|if|why|describe|tell|explain|please (describe|tell|explain))\b/.test(n)) return true;
  if (/^how\b/.test(n) && key !== "years_experience" && key !== "notice_period") return true;
  // "Share the GitHub repo URL for the project", "Legal name (if different)": related, but not the profile fact itself.
  if (/\b(repo|repository|assignment|sample|if different|if other|emergency|reference|referrer|managers?|supervisors?)\b/.test(n)) return true;
  return n.split(" ").length > 14;
}

function matchText(text: string): Key | null {
  const n = norm(text);
  if (!n || n.length > 200) return null;
  for (const [key, re] of RULES) if (re.test(n)) return CHOICE_KEYS.has(key) || !isQuestionAbout(n, key) ? key : null;
  return null;
}

export function classify(d: FieldDescriptor): Match {
  if (d.kind === "file") {
    const texts = [...d.labels, d.name, d.htmlId];
    if (texts.some((t) => /cover ?letter/.test(norm(t)))) return { key: null, confidence: 0, via: "none" };
    if (texts.some((t) => /\b(resume|cv|curriculum vitae)\b/.test(norm(t)))) {
      return { key: "resume", confidence: 0.9, via: "label" };
    }
    return { key: null, confidence: 0, via: "none" };
  }
  const ac = AUTOCOMPLETE[(d.autocomplete || "").toLowerCase().split(" ").pop() || ""];
  if (ac) return { key: ac, confidence: 0.95, via: "autocomplete" };
  for (const l of d.labels) {
    const k = matchText(l);
    if (k) return { key: k, confidence: 0.85, via: "label" };
  }
  // A readable question that maps to nothing stays unmapped: do not fall back to its internal name.
  if (d.labels[0] && norm(d.labels[0]).split(" ").length > 6) return { key: null, confidence: 0, via: "none" };
  for (const t of [d.name, d.htmlId, d.placeholder]) {
    const k = matchText(t);
    if (k) return { key: k, confidence: 0.75, via: "name" };
  }
  if (d.inputType === "email") return { key: "email", confidence: 0.7, via: "type" };
  if (d.inputType === "tel") return { key: "phone", confidence: 0.7, via: "type" };
  return { key: null, confidence: 0, via: "none" };
}

// ---------------------------------------------------------------------------------------------
// Option matching (select / radio)
// ---------------------------------------------------------------------------------------------

const PLACEHOLDER = /^(select|choose|please select|pick|none|\W*)$/;

function realOptions(options: Option[]): Option[] {
  return options.filter((o) => o.value !== "" && o.label.trim() !== "" && !PLACEHOLDER.test(norm(o.label)));
}

/** Exact match first, then a unique whole-word match. Ambiguity returns null (leave blank). */
export function pickOption(options: Option[], wanted: string): Option | null {
  const w = norm(wanted);
  if (!w) return null;
  const opts = realOptions(options);
  const exact = opts.filter((o) => norm(o.label) === w || norm(o.value) === w);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const re = new RegExp(`\\b${escapeRe(w)}\\b`);
  const partial = opts.filter((o) => re.test(norm(o.label)));
  return partial.length === 1 ? partial[0] : null;
}

/** A city option must match the city AND the state or country: there is more than one Hyderabad. */
export function pickPlace(options: Option[], city: string, region: string, country: string): Option | null {
  const has = (o: Option, w: string) => !!norm(w) && new RegExp(`\\b${escapeRe(norm(w))}\\b`).test(norm(o.label));
  const inCity = realOptions(options).filter((o) => has(o, city));
  for (const hits of [inCity.filter((o) => has(o, region) && has(o, country)), inCity.filter((o) => has(o, region)), inCity.filter((o) => has(o, country))]) {
    if (hits.length === 1) return hits[0];
  }
  return null;
}

const DECLINE =
  /\b(prefer not|decline|dont wish|do not wish|dont want|choose not|rather not|not to (say|disclose|answer|specify)|wish not|do not want to (answer|say|disclose|specify)|dont want to (answer|say|disclose|specify))\b/;

export function pickDecline(options: Option[]): Option | null {
  const hits = realOptions(options).filter((o) => DECLINE.test(norm(o.label)));
  return hits.length >= 1 ? hits[0] : null;
}

export function parseDays(label: string): number | null {
  const n = norm(label);
  if (/\b(immediate|immediately)\b/.test(n)) return 0;
  const m = n.match(/^(\d+)\s*(day|days|week|weeks|month|months)\b/);
  if (!m) return null;
  const v = parseInt(m[1], 10);
  if (m[2].startsWith("week")) return v * 7;
  if (m[2].startsWith("month")) return v * 30;
  return v;
}

/** Does an option label like "3-5 years", "5+", "4" contain n? */
export function optionHasNumber(label: string, n: number): boolean {
  const s = label.toLowerCase();
  const range = s.match(/(\d+(?:\.\d+)?)\s*(?:to|-|–|—)\s*(\d+(?:\.\d+)?)/);
  if (range) {
    const lo = parseFloat(range[1]);
    const hi = parseFloat(range[2]);
    if (hi >= lo) return n >= lo && n <= hi;
  }
  const plus = s.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (plus) return n >= parseFloat(plus[1]);
  const single = s.match(/^\s*(\d+(?:\.\d+)?)\b/);
  return single ? parseFloat(single[1]) === n : false;
}

// ---------------------------------------------------------------------------------------------
// Value resolution
// ---------------------------------------------------------------------------------------------

const COUNTRY_NAMES: Record<string, string> = {
  IN: "India",
  US: "United States",
  GB: "United Kingdom",
  CA: "Canada",
  AU: "Australia",
  DE: "Germany",
  SG: "Singapore",
  AE: "United Arab Emirates",
};

const COUNTRY_IN_TEXT: [string, RegExp][] = [
  ["IN", /\bindia\b/],
  ["US", /\b(united states|usa|u s a|u s)\b/],
  ["GB", /\b(united kingdom|uk|u k|britain)\b/],
  ["CA", /\bcanada\b/],
  ["AU", /\baustralia\b/],
  ["DE", /\bgermany\b/],
  ["SG", /\bsingapore\b/],
  ["AE", /\b(uae|united arab emirates)\b/],
];

export function countryFromText(text: string): string | null {
  const n = norm(text);
  for (const [code, re] of COUNTRY_IN_TEXT) if (re.test(n)) return code;
  return null;
}

export function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: "", last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

export function cityOf(p: Profile | null): string {
  return p?.basics.location.city ?? "";
}

function isChoice(d: FieldDescriptor): boolean {
  return d.kind === "select" || d.kind === "radio";
}

function blank(reason: string, tone: Tone = "red"): Resolution {
  return { status: "blank", tone, reason };
}

function fillText(value: string, tone: Tone = "green", source: "profile" | "saved" = "profile"): Resolution {
  return { status: "fill", value, tone, source };
}

function fillOption(o: Option, tone: Tone = "green", reason?: string): Resolution {
  return { status: "fill", value: o.value, tone, source: "profile", reason };
}

function yesNo(d: FieldDescriptor, answer: "yes" | "no", reason: string): Resolution {
  const o = pickOption(d.options, answer);
  return o ? fillOption(o, "amber", reason) : blank(`Could not find a clear "${answer}" option`);
}

export function resolve(d: FieldDescriptor, m: Match, p: Profile, ctx: Context): Resolution {
  const e = p.extensions;
  const b = p.basics;
  const key = m.key;

  // Your own saved answers beat heuristics when the question is a near-exact match.
  if (d.kind === "text" || d.kind === "textarea") {
    const exact = matchSavedAnswer(d.labels, e.savedAnswers, 0.8);
    if (exact) {
      return { status: "fill", value: exact, tone: "amber", source: "saved", reason: "Matched one of your saved answers" };
    }
  }

  if (d.kind === "checkbox") {
    // Never tick consents / attestations / terms automatically.
    return d.required ? blank("Checkbox (consent or agreement): tick it yourself") : { status: "blank", tone: "none" };
  }

  if (!key) {
    const saved = matchSavedAnswer(d.labels, e.savedAnswers);
    if (saved && (d.kind === "text" || d.kind === "textarea")) {
      return { status: "fill", value: saved, tone: "amber", source: "saved", reason: "Matched one of your saved answers" };
    }
    return d.required ? blank("Could not map this required field") : { status: "blank", tone: "none" };
  }

  const FACT_TEXT = ["first_name", "last_name", "full_name", "email", "phone", "linkedin", "github", "portfolio", "website", "current_company", "current_title"];
  if (isChoice(d) && FACT_TEXT.includes(key)) return d.required ? blank("Choose this yourself") : { status: "blank", tone: "none" };

  const need = (value: string, what: string): Resolution | null => (value ? null : blank(`No ${what} in your profile`));

  switch (key) {
    case "resume":
      return ctx.hasResume ? { status: "fill", value: "resume", tone: "green", source: "profile" } : blank("No resume uploaded in JobPilot options");

    case "first_name":
    case "last_name":
    case "full_name": {
      const { first, last } = splitName(b.name);
      const v = key === "first_name" ? first : key === "last_name" ? last : b.name.trim();
      return need(v, "name") ?? fillText(v);
    }
    case "email":
      return need(b.email, "email") ?? fillText(b.email);
    case "phone":
      return need(b.phone, "phone") ?? fillText(b.phone);
    case "linkedin": {
      const v = e.linkedin || b.profiles.find((x) => /linkedin/i.test(x.network))?.url || "";
      return need(v, "LinkedIn URL") ?? fillText(v);
    }
    case "github": {
      const v = e.github || b.profiles.find((x) => /github/i.test(x.network))?.url || "";
      return need(v, "GitHub URL") ?? fillText(v);
    }
    case "portfolio":
      return need(e.portfolio || e.website, "portfolio URL") ?? fillText(e.portfolio || e.website);
    case "website":
      return need(e.website || e.portfolio, "website URL") ?? fillText(e.website || e.portfolio);
    case "current_company":
      return need(p.work[0]?.name ?? "", "current company") ?? fillText(p.work[0].name);
    case "current_title":
      return need(p.work[0]?.position ?? "", "current title") ?? fillText(p.work[0].position);

    case "years_experience": {
      if (!e.yearsExperience) return blank("No total years of experience in your profile");
      if (!isChoice(d)) return fillText(e.yearsExperience);
      const n = parseFloat(e.yearsExperience);
      const hits = realOptions(d.options).filter((o) => optionHasNumber(o.label, n));
      return hits.length === 1 ? fillOption(hits[0]) : blank("Could not match your experience to a single option");
    }

    case "notice_period": {
      const n = e.noticePeriodDays;
      if (n === null || n === undefined) return blank("No notice period in your profile");
      if (isChoice(d)) {
        const hits = realOptions(d.options).filter((o) => parseDays(o.label) === n);
        return hits.length === 1 ? fillOption(hits[0]) : blank("No option exactly matches your notice period");
      }
      return fillText(d.inputType === "number" ? String(n) : `${n} days`);
    }

    case "current_ctc":
      if (isChoice(d)) return blank("Choose a salary band yourself");
      return need(e.currentCTC, "current CTC") ?? fillText(e.currentCTC);
    case "expected_ctc":
      if (isChoice(d)) return blank("Choose a salary band yourself");
      return need(e.expectedCTC, "expected CTC") ?? fillText(e.expectedCTC);

    case "authorized_to_work": {
      if (!isChoice(d)) return blank("Work-authorization question: answer it yourself");
      const code = countryFromText(d.labels.join(" "));
      if (!code) return blank("Which country is this asking about? Answer it yourself");
      if (e.authorizedCountries.map((c) => c.toUpperCase()).includes(code)) {
        return yesNo(d, "yes", `You listed ${COUNTRY_NAMES[code] ?? code} as authorized. Please confirm`);
      }
      return blank(`${COUNTRY_NAMES[code] ?? code} is not in your authorized-countries list. Answer it yourself`);
    }
    case "sponsorship":
      if (!isChoice(d)) return blank("Sponsorship question: answer it yourself");
      if (!e.needsSponsorship) return blank("No sponsorship answer in your profile");
      return yesNo(d, e.needsSponsorship, "Sponsorship depends on the country asked about. Please confirm");
    case "relocate":
      if (!isChoice(d)) return blank("Relocation question: answer it yourself");
      if (!e.willingToRelocate) return blank("No relocation answer in your profile");
      return yesNo(d, e.willingToRelocate, "Please confirm");

    case "gender":
    case "race":
    case "veteran":
    case "disability": {
      if (!isChoice(d)) return { status: "blank", tone: "none" };
      const v = (e[key] || "prefer_not_to_say").trim();
      if (v === "prefer_not_to_say") {
        const o = pickDecline(d.options);
        return o ? fillOption(o, "green", "Defaulted to 'prefer not to say'") : blank("No 'prefer not to say' option found; left blank");
      }
      const o = pickOption(d.options, v);
      return o ? fillOption(o) : blank(`No option clearly matches "${v}"`);
    }

    case "location": {
      const v = [b.location.city, COUNTRY_NAMES[b.location.countryCode.toUpperCase()] ?? ""].filter(Boolean).join(", ");
      if (v && isChoice(d)) return placeOption(d, p);
      return need(v, "location") ?? fillText(v);
    }
    case "city":
      if (isChoice(d) && b.location.city && d.options.some((o) => o.label.includes(","))) return placeOption(d, p);
      return choiceOrText(d, b.location.city, "city");
    case "state":
      return choiceOrText(d, b.location.region, "state");
    case "country":
      return choiceOrText(d, COUNTRY_NAMES[b.location.countryCode.toUpperCase()] ?? b.location.countryCode, "country");
    case "postal_code":
      return choiceOrText(d, b.location.postalCode, "postal code");
    case "address":
      return choiceOrText(d, b.location.address, "address");
  }
}

function placeOption(d: FieldDescriptor, p: Profile): Resolution {
  const l = p.basics.location;
  const o = pickPlace(d.options, l.city, l.region, COUNTRY_NAMES[l.countryCode.toUpperCase()] ?? "");
  return o ? fillOption(o) : blank("No option clearly matches your city. Choose it yourself");
}

function choiceOrText(d: FieldDescriptor, value: string, what: string): Resolution {
  if (!value) return blank(`No ${what} in your profile`);
  if (isChoice(d)) {
    const o = pickOption(d.options, value);
    return o ? fillOption(o) : blank(`No option clearly matches "${value}"`);
  }
  return fillText(value);
}

// ---------------------------------------------------------------------------------------------
// Saved answers (fuzzy match on the question text)
// ---------------------------------------------------------------------------------------------

const STOP = new Set(["the", "a", "an", "to", "of", "in", "on", "for", "and", "or", "you", "your", "are", "is", "do", "does", "why", "what", "how", "please", "us", "we", "with", "this", "that", "it", "be"]);

function tokens(s: string): Set<string> {
  return new Set(norm(s).split(" ").filter((t) => t.length > 1 && !STOP.has(t)));
}

export function matchSavedAnswer(
  labels: string[],
  saved: { question: string; answer: string }[],
  threshold = 0.6,
): string | null {
  let best: { score: number; answer: string } | null = null;
  for (const label of labels) {
    const lt = tokens(label);
    if (lt.size < 2) continue;
    for (const s of saved) {
      if (!s.answer.trim()) continue;
      const st = tokens(s.question);
      if (st.size < 2) continue;
      let inter = 0;
      for (const t of lt) if (st.has(t)) inter++;
      const score = inter / (lt.size + st.size - inter);
      if (score >= threshold && (!best || score > best.score)) best = { score, answer: s.answer };
    }
  }
  return best ? best.answer : null;
}
