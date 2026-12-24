import { describe, expect, it } from "vitest";
import type { Report } from "../src/panel";
import { stateOf } from "../src/queue-state";
import type { QueueTab } from "../src/queue";

const r = (o: Partial<Report> = {}): Report => ({ form: true, green: 9, amber: 0, red: 0, login: false, captcha: false, busy: false, ...o });
const t = (report: Report | null, o: Partial<QueueTab> = {}): QueueTab => ({ id: "a", tab: 1, title: "", company: "", openedAt: 1000, attachResume: false, submitted: "", report, ...o });

describe("queue state", () => {
  it("is ready only when nothing is left for you to answer", () => {
    expect(stateOf(t(r()))).toMatchObject({ ready: true, text: "Ready to review (9 filled)" });
    expect(stateOf(t(r({ amber: 2 }))).text).toBe("Ready to review (11 filled, 2 to check)");
    for (const x of [r({ red: 1 }), r({ captcha: true }), r({ login: true }), r({ form: false }), r({ busy: true })]) expect(stateOf(t(x)).ready).toBe(false);
  });
  it("says what is needed", () => {
    expect(stateOf(t(r({ red: 2, captcha: true }))).text).toBe("Needs you: 2 fields and a CAPTCHA (9 filled)");
    expect(stateOf(undefined).text).toBe("Waiting");
    expect(stateOf(t(null), 2000).text).toBe("Opening…");
    expect(stateOf(t(null), 60_000).text).toContain("click the JobPilot icon");
    expect(stateOf(t(r(), { submitted: "clicked" })).text).toContain("check that it went through");
  });
});
