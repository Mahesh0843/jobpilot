import { describe, expect, it } from "vitest";
import { cleanQuestion, isQuestionLike, optionValueFor, yesNoLabels } from "../src/ai";
import type { FieldDescriptor } from "../src/mapper";

function f(over: Partial<FieldDescriptor> & { label?: string }): FieldDescriptor {
  const { label, ...rest } = over;
  return { kind: "textarea", inputType: "", name: "", htmlId: "", autocomplete: "", placeholder: "", labels: label ? [label] : [], required: false, options: [], ...rest };
}
const yn = (...labels: string[]) => labels.map((l) => ({ value: l.toLowerCase(), label: l }));

describe("isQuestionLike", () => {
  it.each([
    "Why do you want to work here?",
    "Describe a project you are proud of",
    "Do you have experience with Spring Boot?",
    "Tell us about a time you improved performance",
  ])("%s", (q) => expect(isQuestionLike(f({ label: q }))).toBe(true));

  it.each(["Address line 2", "Pronouns", "Twitter", "Search jobs", "Create a password", "Referral code", "Confirm email address please"])("not a question: %s", (q) => {
    expect(isQuestionLike(f({ label: q, kind: "text" }))).toBe(false);
  });

  it("ignores typed inputs and unlabelled fields", () => {
    expect(isQuestionLike(f({ label: "How many years of experience do you have?", inputType: "number", kind: "text" }))).toBe(false);
    expect(isQuestionLike(f({}))).toBe(false);
    expect(isQuestionLike(f({ kind: "file", label: "Please attach any additional documents here" }))).toBe(false);
    expect(isQuestionLike(f({ kind: "checkbox", label: "I agree to the terms and conditions of this site" }))).toBe(false);
  });

  it("cleans labels", () => {
    expect(cleanQuestion("  Why us?  *")).toBe("Why us?");
    expect(cleanQuestion("Why us? (required)")).toBe("Why us?");
  });
});

describe("yes/no detection", () => {
  it("accepts simple yes/no choices", () => {
    expect(yesNoLabels(f({ kind: "select", options: yn("Select...", "Yes", "No") }))).toEqual(["Yes", "No"]);
    expect(yesNoLabels(f({ kind: "radio", options: yn("Yes", "No") }))).toEqual(["Yes", "No"]);
  });
  it("rejects anything else, so the user answers it", () => {
    expect(yesNoLabels(f({ kind: "select", options: yn("EMEA", "APAC", "AMER") }))).toBeNull();
    expect(yesNoLabels(f({ kind: "select", options: yn("Yes", "Yes, with sponsorship", "No") }))).toBeNull();
    expect(yesNoLabels(f({ kind: "textarea" }))).toBeNull();
  });
  it("finds the option value for the model's 'Yes'", () => {
    expect(optionValueFor(f({ kind: "radio", options: yn("Yes", "No") }), "Yes")).toBe("yes");
  });
});
