import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { formatUpcomingTime } from "./upcoming-time";

describe("formatUpcomingTime", () => {
  const now = new Date(2026, 11, 8, 10, 0);
  const tomorrow = new Date(2026, 11, 9, 8, 0);
  const nextMonth = new Date(2027, 0, 5, 8, 0);

  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("shows only the time for something later today", () => {
    expect(formatUpcomingTime(new Date(2026, 11, 8, 16, 30), now)).not.toMatch(/\d{4}/);
    expect(formatUpcomingTime(new Date(2026, 11, 8, 16, 30), now)).toMatch(/30/);
  });

  it("adds the weekday within a week and the date after that, in the app's language", async () => {
    await i18n.changeLanguage("fr");

    expect(formatUpcomingTime(tomorrow, now)).toContain("mer.");
    expect(formatUpcomingTime(nextMonth, now)).toContain("5 janv.");
  });
});
