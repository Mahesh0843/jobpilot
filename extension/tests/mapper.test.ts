import { describe, expect, it } from "vitest";
import {
  classify,
  matchSavedAnswer,
  optionHasNumber,
  parseDays,
  pickDecline,
  pickOption,
  resolve,
  splitName,
  type FieldDescriptor,
  type Option,
} from "../src/mapper";
import { emptyProfile, withDefaults, type Profile } from "../src/profile";

function field(over: Partial<FieldDescriptor> & { label?: string }): FieldDescriptor {
  const { label, ...rest } = over;
  return {
    kind: "text",
    inputType: "text",
    name: "",
    htmlId: "",
    autocomplete: "",
    placeholder: "",
    labels: label ? [label] : [],
    required: false,
    options: [],
    ...rest,
  };
}

function opts(...labels: string[]): Option[] {
  return labels.map((l) => ({ value: l.toLowerCase().replace(/\W+/g, "_"), label: l }));
}

function profile(): Profile {
  const p = emptyProfile();
  p.basics.name = "Ravi Kumar Reddy";
  p.basics.email = "ravi@example.com";
  p.basics.phone = "+91 9800000010";
  p.basics.location = { city: "Hyderabad", region: "Telangana", countryCode: "IN", postalCode: "500081", address: "" };
  p.work[0] = { name: "Acme Tech", position: "Backend Engineer", startDate: "2021-06", endDate: "", summary: "" };
  p.extensions.yearsExperience = "4";
  p.extensions.noticePeriodDays = 60;
  p.extensions.currentCTC = "18 LPA";
  p.extensions.expectedCTC = "28 LPA";
  p.extensions.linkedin = "https://linkedin.com/in/ravi";
  p.extensions.authorizedCountries = ["IN"];
  p.extensions.needsSponsorship = "no";
  p.extensions.savedAnswers = [{ question: "Why are you leaving your current role?", answer: "I want broader ownership." }];
  return p;
}

const ctx = { hasResume: true };
const run = (d: FieldDescriptor, p = profile(), c = ctx) => resolve(d, classify(d), p, c);

describe("classify", () => {
  it.each([
    ["First Name *", "first_name"],
    ["Last name", "last_name"],
    ["Full name", "full_name"],
    ["Name", "full_name"],
    ["Email address", "email"],
    ["Phone number", "phone"],
    ["LinkedIn Profile", "linkedin"],
    ["GitHub URL", "github"],
    ["Current company", "current_company"],
    ["Current job title", "current_title"],
    ["Total years of experience", "years_experience"],
    ["Notice period (in days)", "notice_period"],
    ["Expected CTC (LPA)", "expected_ctc"],
    ["Current CTC", "current_ctc"],
    ["Are you legally authorized to work in the United States?", "authorized_to_work"],
    ["Will you now or in the future require sponsorship?", "sponsorship"],
    ["Gender", "gender"],
    ["Veteran Status", "veteran"],
    ["Do you have a disability?", "disability"],
    ["City", "city"],
    ["Postal code", "postal_code"],
  ])("label %j -> %s", (label, key) => {
    expect(classify(field({ label })).key).toBe(key);
  });

  it("uses name/id when the label is useless", () => {
    expect(classify(field({ name: "job_application[first_name]" })).key).toBe("first_name");
    expect(classify(field({ name: "urls[LinkedIn]" })).key).toBe("linkedin");
  });

  it("uses autocomplete with highest confidence", () => {
    const m = classify(field({ autocomplete: "given-name", label: "Whatever" }));
    expect(m.key).toBe("first_name");
    expect(m.confidence).toBeGreaterThan(0.9);
  });

  it("falls back to input type", () => {
    expect(classify(field({ inputType: "email" })).key).toBe("email");
    expect(classify(field({ inputType: "tel" })).key).toBe("phone");
  });

  it("does not treat 'email address' as a street address", () => {
    expect(classify(field({ label: "Email address" })).key).toBe("email");
  });

  it("does NOT map skill-specific experience to total experience", () => {
    expect(classify(field({ label: "How many years of experience do you have with Kubernetes?" })).key).toBeNull();
    expect(classify(field({ label: "Years of experience with Java" })).key).toBeNull();
  });

  it("recognizes resume vs cover letter file inputs", () => {
    expect(classify(field({ kind: "file", label: "Resume/CV" })).key).toBe("resume");
    expect(classify(field({ kind: "file", name: "resume" })).key).toBe("resume");
    expect(classify(field({ kind: "file", label: "Cover Letter" })).key).toBeNull();
    expect(classify(field({ kind: "file", label: "Attach any file" })).key).toBeNull();
  });
});

describe("resolve: identity", () => {
  it("splits the name", () => {
    expect(splitName("Ravi Kumar Reddy")).toEqual({ first: "Ravi", last: "Kumar Reddy" });
    expect(run(field({ label: "First name" })).value).toBe("Ravi");
    expect(run(field({ label: "Last name" })).value).toBe("Kumar Reddy");
    expect(run(field({ label: "Full name" })).value).toBe("Ravi Kumar Reddy");
  });

  it("is green for profile facts and red when the profile lacks the value", () => {
    expect(run(field({ label: "Email" })).tone).toBe("green");
    const p = profile();
    p.basics.email = "";
    const r = run(field({ label: "Email" }), p);
    expect(r.status).toBe("blank");
    expect(r.tone).toBe("red");
  });

  it("fills the resume only when one is stored", () => {
    const d = field({ kind: "file", label: "Resume" });
    expect(run(d).value).toBe("resume");
    expect(run(d, profile(), { hasResume: false }).status).toBe("blank");
  });
});

describe("resolve: numbers and India-specific fields", () => {
  it("formats notice period for text and number inputs", () => {
    expect(run(field({ label: "Notice period" })).value).toBe("60 days");
    expect(run(field({ label: "Notice period (days)", inputType: "number" })).value).toBe("60");
  });

  it("picks an exact notice-period option, never the 'closest'", () => {
    const d = field({ kind: "select", label: "Notice period", options: opts("Select", "Immediate", "15 days", "30 days", "60 days", "90 days") });
    expect(run(d).value).toBe("60_days");
    const d2 = field({ kind: "select", label: "Notice period", options: opts("Select", "Immediate", "30 days", "90 days") });
    expect(run(d2).status).toBe("blank");
  });

  it("parses days", () => {
    expect(parseDays("2 months")).toBe(60);
    expect(parseDays("Immediate")).toBe(0);
    expect(parseDays("3 weeks")).toBe(21);
    expect(parseDays("Serving notice")).toBeNull();
  });

  it("uses CTC exactly as typed and never picks a salary band", () => {
    expect(run(field({ label: "Expected CTC" })).value).toBe("28 LPA");
    expect(run(field({ label: "Current CTC" })).value).toBe("18 LPA");
    expect(run(field({ kind: "select", label: "Expected CTC", options: opts("20-25 LPA", "25-30 LPA") })).status).toBe("blank");
  });

  it("matches experience ranges", () => {
    expect(optionHasNumber("3-5 years", 4)).toBe(true);
    expect(optionHasNumber("5+ years", 4)).toBe(false);
    expect(optionHasNumber("5+ years", 7)).toBe(true);
    expect(optionHasNumber("4", 4)).toBe(true);
    const d = field({ kind: "select", label: "Total years of experience", options: opts("0-2 years", "3-5 years", "6-10 years") });
    expect(run(d).value).toBe("3_5_years");
  });
});

describe("resolve: legal and sensitive answers (the trap cases)", () => {
  const yn = (label: string) => field({ kind: "select", label, options: opts("Select", "Yes", "No") });

  it("answers authorization only for countries the user listed, and flags it amber", () => {
    const india = run(yn("Are you legally authorized to work in India?"));
    expect(india.status).toBe("fill");
    expect(india.value).toBe("yes");
    expect(india.tone).toBe("amber");
  });

  it("leaves US authorization blank when only India is listed", () => {
    const us = run(yn("Are you legally authorized to work in the United States?"));
    expect(us.status).toBe("blank");
    expect(us.tone).toBe("red");
  });

  it("leaves authorization blank when no country can be determined", () => {
    expect(run(yn("Are you legally authorized to work?")).status).toBe("blank");
  });

  it("never answers authorization/sponsorship into a free-text box", () => {
    expect(run(field({ label: "Are you authorized to work in India?" })).status).toBe("blank");
  });

  it("answers sponsorship from the profile, amber", () => {
    const r = run(yn("Will you now or in the future require sponsorship?"));
    expect(r.value).toBe("no");
    expect(r.tone).toBe("amber");
    const p = profile();
    p.extensions.needsSponsorship = "";
    expect(run(yn("Will you require visa sponsorship?"), p).status).toBe("blank");
  });

  it("defaults EEO questions to 'prefer not to say'", () => {
    const g = field({ kind: "select", label: "Gender", options: opts("Select", "Male", "Female", "Decline To Self Identify") });
    expect(run(g).value).toBe("decline_to_self_identify");
    const v = field({ kind: "select", label: "Veteran Status", options: opts("I am a veteran", "I am not a veteran", "I don't wish to answer") });
    expect(run(v).value).toBe("i_don_t_wish_to_answer");
    const r = field({ kind: "radio", label: "Race", options: opts("Asian", "White", "Prefer not to say") });
    expect(run(r).value).toBe("prefer_not_to_say");
  });

  it("leaves EEO blank when there is no decline option, instead of guessing", () => {
    const g = field({ kind: "select", label: "Gender", options: opts("Male", "Female") });
    const r = run(g);
    expect(r.status).toBe("blank");
  });

  it("uses a user-set EEO answer", () => {
    const p = profile();
    p.extensions.gender = "female";
    const g = field({ kind: "select", label: "Gender", options: opts("Male", "Female", "Decline To Self Identify") });
    expect(run(g, p).value).toBe("female");
  });

  it("pickDecline finds the decline option", () => {
    expect(pickDecline(opts("Yes", "No", "Choose not to disclose"))?.label).toBe("Choose not to disclose");
    expect(pickDecline(opts("Yes", "No"))).toBeNull();
    expect(pickDecline(opts("Yes, I have a disability", "No", "I do not want to answer"))?.label).toBe("I do not want to answer");
  });

  it("never ticks checkboxes", () => {
    const c = field({ kind: "checkbox", label: "I agree to the privacy policy", required: true });
    const r = run(c);
    expect(r.status).toBe("blank");
    expect(r.tone).toBe("red");
  });

  it("never fills unknown free-text questions", () => {
    const r = run(field({ kind: "textarea", label: "Why do you want to work here?", required: true }));
    expect(r.status).toBe("blank");
    expect(r.tone).toBe("red");
    expect(run(field({ kind: "textarea", label: "Anything else?" })).tone).toBe("none");
  });

  it("does not fill skill-specific experience, even if required", () => {
    const r = run(field({ label: "How many years of experience do you have with Kubernetes?", required: true }));
    expect(r.status).toBe("blank");
    expect(r.tone).toBe("red");
  });
});

describe("saved answers", () => {
  it("matches a near-identical question, amber", () => {
    const r = run(field({ kind: "textarea", label: "Why are you leaving your current role?" }));
    expect(r.status).toBe("fill");
    expect(r.value).toBe("I want broader ownership.");
    expect(r.tone).toBe("amber");
    expect(r.source).toBe("saved");
  });

  it("does not match loosely related questions", () => {
    expect(matchSavedAnswer(["Why do you want to join our company?"], profile().extensions.savedAnswers)).toBeNull();
  });
});

describe("pickOption", () => {
  it("prefers exact, then a unique whole-word match, never ambiguous", () => {
    expect(pickOption(opts("Yes", "No"), "yes")?.label).toBe("Yes");
    expect(pickOption(opts("Yes, I am", "No, I am not"), "no")?.label).toBe("No, I am not");
    expect(pickOption(opts("Yes, I do", "Yes, with a visa"), "yes")).toBeNull();
    expect(pickOption(opts("Select...", "India", "Indonesia"), "India")?.label).toBe("India");
  });
});

describe("found on a real GitLab application form", () => {
  it.each([
    "Are you subject to any employment agreements and/or post-employment restrictions with your current employer?",
    "Do you have a GitHub account?",
    "Have you told your current company you are looking?",
    "Are you currently serving your notice period?",
    "Describe your current position",
    "Optional Assignment: Please share GitHub repo URL for the project here",
    "Legal Name (if different than above)",
    "Manager's email",
  ])("never answers a question with a profile fact: %s", (label) => {
    const r = run(field({ label, required: true }));
    expect(r.status).toBe("blank");
    expect(r.tone).toBe("red");
  });

  it("still fills short questions that do ask for the fact", () => {
    expect(run(field({ label: "What is your notice period?" })).value).toBe("60 days");
    expect(run(field({ label: "What are your salary expectations?" })).value).toBe("28 LPA");
    expect(run(field({ label: "What is your current country of residence?" })).value).toBe("India");
  });

  it("treats Hispanic/Latino as a diversity question", () => {
    expect(run(field({ kind: "select", label: "Are you Hispanic/Latino?", options: opts("Yes", "No", "Decline To Self Identify") })).value).toBe("decline_to_self_identify");
  });

  it("picks the right city, and only when state or country confirms it", () => {
    const d = (...o: string[]) => field({ kind: "select", label: "Location (City)", options: opts(...o) });
    expect(run(d("Hyderabad, Sindh, Pakistan", "Hyderabad, Telangana, India")).value).toBe("hyderabad_telangana_india");
    expect(run(d("Hyderabad, Sindh, Pakistan")).status).toBe("blank");
  });
});

describe("withDefaults", () => {
  it("never crashes on partial stored data", () => {
    const p = withDefaults({ basics: { name: "X" } } as Partial<Profile>);
    expect(p.basics.location.city).toBe("");
    expect(p.extensions.gender).toBe("prefer_not_to_say");
    expect(p.work.length).toBe(1);
  });
});
