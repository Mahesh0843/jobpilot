import { describe, expect, it } from "vitest";
import { isSubmitButton, saysSubmitted } from "../src/submission";

describe("submit buttons", () => {
  it.each(["Submit", "Submit Application", "Apply", "Apply now", "Send application", " Submit\n application "])("%j submits", (t) => expect(isSubmitButton(t)).toBe(true));
  it.each(["Next", "Save and continue", "Submit and continue", "Apply with LinkedIn", "Attach", "Apply filters", "Sign in", "", "Back", "Toggle flyout"])("%j does not", (t) => expect(isSubmitButton(t)).toBe(false));
});

describe("confirmation messages", () => {
  it.each(["Thank you for applying!", "Thanks for applying to Initech", "Your application has been submitted.", "Application received", "We have received your application", "Your application was successfully submitted"])("%j", (t) => expect(saysSubmitted(t)).toBe(true));
  it.each(["Thank you for your interest in Initech. Apply below.", "Submit your application by Friday", "Please fix the errors before your application can be sent", "Applications are received until May"])("not %j", (t) => expect(saysSubmitted(t)).toBe(false));
});
