import { describe, expect, it } from "vitest";
import { validateCron } from "@/utils/schedule-format";
import { parseFrequency } from "./schedule-frequency";
import { SCHEDULE_TEMPLATES, scheduleTemplateDraft } from "./schedule-templates";

describe("schedule templates", () => {
  it("use valid crons the frequency picker can show", () => {
    for (const template of SCHEDULE_TEMPLATES) {
      expect(validateCron(template.expression)).toBeNull();
      expect(parseFrequency(template.expression).kind).not.toBe("custom");
    }
  });

  it("have unique ids", () => {
    const ids = SCHEDULE_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("build a form draft in the given timezone", () => {
    const [template] = SCHEDULE_TEMPLATES;
    expect(scheduleTemplateDraft(template, "Asia/Ho_Chi_Minh")).toEqual({
      name: "Daily standup",
      prompt: template.prompt,
      cadence: { type: "cron", expression: template.expression, timezone: "Asia/Ho_Chi_Minh" },
    });
  });
});
