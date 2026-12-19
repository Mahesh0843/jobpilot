import { describe, expect, it } from "vitest";
import { emptyProfile } from "../src/profile";
import { applyParsed, eduToText, skillsToText, textToEdu, textToSkills, textToWork, warningTarget, workToText } from "../src/profile-text";

describe("text <-> lists", () => {
  it("round-trips work, keeping descriptions of unchanged jobs", () => {
    const work = [
      { position: "Backend Engineer", name: "Acme", startDate: "2021-06", endDate: "", summary: "Built APIs" },
      { position: "Intern", name: "Globex", startDate: "2021-01", endDate: "2021-05", summary: "Scripts" },
    ];
    const text = workToText(work);
    expect(text).toBe("Backend Engineer | Acme | 2021-06 | \nIntern | Globex | 2021-01 | 2021-05");
    expect(textToWork(text, work)).toEqual(work);
    const edited = textToWork(text.replace("Acme", "Acme Tech"), work);
    expect(edited[0].summary).toBe(""); // different job now, so the old description is not reattached
    expect(edited[1].summary).toBe("Scripts");
  });

  it("ignores blank lines and returns one empty job when nothing is left", () => {
    expect(textToWork("\n  \n", [])).toHaveLength(1);
    expect(textToWork("\n  \n", [])[0].name).toBe("");
  });

  it("round-trips education and skills", () => {
    const edu = [{ studyType: "B.Tech", area: "CSE", institution: "JNTU", endDate: "2021", score: "8.2" }];
    expect(textToEdu(eduToText(edu))).toEqual(edu);
    expect(skillsToText(textToSkills("Java, Python; SQL\nGo, java"))).toBe("Java, Python, SQL, Go");
  });
});

describe("applyParsed", () => {
  const parsed = () => {
    const p = emptyProfile();
    p.basics.name = "Ravi Kumar";
    p.basics.email = "r@x.com";
    p.work = [{ name: "Acme", position: "Engineer", startDate: "2021-06", endDate: "", summary: "" }];
    p.skills = [{ name: "Java" }];
    p.extensions.yearsExperience = "6";
    p.extensions.linkedin = "https://linkedin.com/in/r";
    return p;
  };

  it("never touches preferences the resume cannot know", () => {
    const cur = emptyProfile();
    cur.extensions.expectedCTC = "28 LPA";
    cur.extensions.noticePeriodDays = 60;
    cur.extensions.authorizedCountries = ["IN"];
    cur.extensions.gender = "female";
    cur.extensions.savedAnswers = [{ question: "q", answer: "a" }];
    const out = applyParsed(cur, parsed());
    expect(out.extensions.expectedCTC).toBe("28 LPA");
    expect(out.extensions.noticePeriodDays).toBe(60);
    expect(out.extensions.authorizedCountries).toEqual(["IN"]);
    expect(out.extensions.gender).toBe("female");
    expect(out.extensions.savedAnswers).toHaveLength(1);
    expect(out.basics.name).toBe("Ravi Kumar");
    expect(out.work[0].name).toBe("Acme");
  });

  it("does not overwrite links you already entered, and does not blank fields the resume lacks", () => {
    const cur = emptyProfile();
    cur.extensions.linkedin = "https://linkedin.com/in/mine";
    cur.basics.phone = "+91 111";
    const out = applyParsed(cur, parsed());
    expect(out.extensions.linkedin).toBe("https://linkedin.com/in/mine");
    expect(out.basics.phone).toBe("+91 111");
    expect(out.extensions.yearsExperience).toBe("6");
  });

  it("keeps existing work when the parse found none", () => {
    const cur = emptyProfile();
    cur.work = [{ name: "Existing", position: "Dev", startDate: "", endDate: "", summary: "" }];
    const p = parsed();
    p.work = [{ name: "", position: "", startDate: "", endDate: "", summary: "" }];
    expect(applyParsed(cur, p).work[0].name).toBe("Existing");
  });
});

describe("warningTarget", () => {
  it("maps backend paths to form elements", () => {
    expect(warningTarget("work.1")).toBe("#workText");
    expect(warningTarget("education")).toBe("#eduText");
    expect(warningTarget("skills")).toBe("#skillsText");
    expect(warningTarget("basics.location")).toContain("basics.location.city");
    expect(warningTarget("basics.email")).toBe('[data-path="basics.email"]');
  });
});
