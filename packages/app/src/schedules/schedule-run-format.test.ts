import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { formatRunDuration, formatScheduleMoment, runStatusBadge } from "./schedule-run-format";

function local(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute).toISOString();
}

describe("formatScheduleMoment", () => {
  const now = new Date(2026, 11, 7, 14, 0);

  it("names nearby days", () => {
    expect(formatScheduleMoment(local(2026, 12, 7, 11, 26), now)).toBe("Today at 11:26 AM");
    expect(formatScheduleMoment(local(2026, 12, 8, 9, 0), now)).toBe("Tomorrow at 9:00 AM");
    expect(formatScheduleMoment(local(2026, 12, 6, 21, 5), now)).toBe("Yesterday at 9:05 PM");
  });

  it("uses the date further out, with the year only outside this year", () => {
    expect(formatScheduleMoment(local(2026, 12, 3, 9, 0), now)).toBe("Dec 3 at 9:00 AM");
    expect(formatScheduleMoment(local(2027, 1, 4, 9, 0), now)).toBe("Jan 4, 2027 at 9:00 AM");
  });

  it("returns an empty string for an invalid date", () => {
    expect(formatScheduleMoment("not a date", now)).toBe("");
  });
});

describe("formatRunDuration", () => {
  const startedAt = "2026-12-07T10:00:00.000Z";

  it("is null while running", () => {
    expect(formatRunDuration({ startedAt, endedAt: null })).toBeNull();
  });

  it("formats seconds, minutes and hours", () => {
    expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T10:00:45.000Z" })).toBe("45s");
    expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T10:02:14.000Z" })).toBe("2m 14s");
    expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T10:05:00.000Z" })).toBe("5m");
    expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T11:03:00.000Z" })).toBe("1h 3m");
  });
});

describe("run formatting in Vietnamese", () => {
  const now = new Date(2026, 11, 7, 14, 0);
  const startedAt = "2026-12-07T10:00:00.000Z";

  it("names days, durations and statuses in the app language", async () => {
    const previous = i18n.language;
    try {
      await i18n.changeLanguage("vi");
      expect(formatScheduleMoment(local(2026, 12, 7, 11, 26), now)).toBe("Hôm nay lúc 11:26");
      expect(formatScheduleMoment(local(2026, 12, 8, 9, 0), now)).toBe("Ngày mai lúc 9:00");
      expect(formatScheduleMoment(local(2026, 12, 6, 21, 5), now)).toBe("Hôm qua lúc 21:05");
      expect(formatScheduleMoment(local(2026, 12, 3, 9, 0), now)).toBe("3 thg 12 lúc 9:00");
      expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T10:00:45.000Z" })).toBe("45 giây");
      expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T10:02:14.000Z" })).toBe(
        "2 phút 14 giây",
      );
      expect(formatRunDuration({ startedAt, endedAt: "2026-12-07T11:03:00.000Z" })).toBe(
        "1 giờ 3 phút",
      );
      expect(runStatusBadge("failed").label).toBe("Thất bại");
    } finally {
      await i18n.changeLanguage(previous);
    }
  });
});
