import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  changeFrequencyKind,
  describeCadenceFrequency,
  describeFrequency,
  formatScheduleTime,
  formatTime24,
  frequencyToCron,
  parseFrequency,
  parseTime24,
} from "./schedule-frequency";

describe("parseFrequency", () => {
  it("recognizes the five frequencies", () => {
    expect(parseFrequency("17 * * * *")).toEqual({ kind: "hourly", minute: 17 });
    expect(parseFrequency("30 9 * * *")).toEqual({ kind: "daily", hour: 9, minute: 30 });
    expect(parseFrequency("0 8 * * 1-5")).toEqual({ kind: "weekdays", hour: 8, minute: 0 });
    expect(parseFrequency("0 16 * * 5")).toEqual({
      kind: "weekly",
      weekday: 5,
      hour: 16,
      minute: 0,
    });
    expect(parseFrequency("15 9 8 * *")).toEqual({
      kind: "monthly",
      dayOfMonth: 8,
      hour: 9,
      minute: 15,
    });
  });

  it("treats day-of-week 7 as Sunday", () => {
    expect(parseFrequency("0 9 * * 7")).toEqual({ kind: "weekly", weekday: 0, hour: 9, minute: 0 });
  });

  it("keeps anything else as a custom expression", () => {
    for (const expression of [
      "* * * * *",
      "*/5 * * * *",
      "0 9 * * 0,6",
      "0 9 1 1 *",
      "0 9 1 * 1",
    ]) {
      expect(parseFrequency(expression)).toEqual({ kind: "custom", expression });
    }
  });

  it("round-trips through frequencyToCron", () => {
    for (const expression of [
      "5 * * * *",
      "0 9 * * *",
      "0 8 * * 1-5",
      "0 16 * * 5",
      "0 9 28 * *",
    ]) {
      expect(frequencyToCron(parseFrequency(expression))).toBe(expression);
    }
  });
});

describe("changeFrequencyKind", () => {
  it("keeps the time of day across kinds", () => {
    const weekly = changeFrequencyKind({ kind: "daily", hour: 14, minute: 45 }, "weekly");
    expect(weekly).toEqual({ kind: "weekly", weekday: 1, hour: 14, minute: 45 });
    expect(changeFrequencyKind(weekly, "monthly")).toEqual({
      kind: "monthly",
      dayOfMonth: 1,
      hour: 14,
      minute: 45,
    });
    expect(changeFrequencyKind(weekly, "hourly")).toEqual({ kind: "hourly", minute: 45 });
  });

  it("starts custom from the current cron", () => {
    expect(changeFrequencyKind({ kind: "weekdays", hour: 8, minute: 0 }, "custom")).toEqual({
      kind: "custom",
      expression: "0 8 * * 1-5",
    });
  });
});

describe("describeFrequency", () => {
  it("reads like the schedule list", () => {
    expect(describeFrequency({ kind: "hourly", minute: 0 })).toBe("Every hour");
    expect(describeFrequency({ kind: "hourly", minute: 17 })).toBe("Every hour at :17");
    expect(describeFrequency({ kind: "daily", hour: 9, minute: 0 })).toBe("Daily at 9:00 AM");
    expect(describeFrequency({ kind: "weekdays", hour: 8, minute: 0 })).toBe("Weekdays at 8:00 AM");
    expect(describeFrequency({ kind: "weekly", weekday: 5, hour: 16, minute: 0 })).toBe(
      "Every Friday at 4:00 PM",
    );
    expect(describeFrequency({ kind: "monthly", dayOfMonth: 22, hour: 0, minute: 5 })).toBe(
      "Monthly on the 22nd at 12:05 AM",
    );
    expect(describeFrequency({ kind: "custom", expression: "*/5 * * * *" })).toBeNull();
  });

  it("describes only cron cadences", () => {
    expect(describeCadenceFrequency({ type: "cron", expression: "0 12 * * *" })).toBe(
      "Daily at 12:00 PM",
    );
    expect(describeCadenceFrequency({ type: "every", everyMs: 60_000 })).toBeNull();
  });
});

describe("describeFrequency in the app language", () => {
  async function inLanguage(language: string, run: () => void): Promise<void> {
    const previous = i18n.language;
    try {
      await i18n.changeLanguage(language);
      run();
    } finally {
      await i18n.changeLanguage(previous);
    }
  }

  it("reads in Vietnamese with a 24-hour clock", async () => {
    await inLanguage("vi", () => {
      expect(describeFrequency({ kind: "hourly", minute: 0 })).toBe("Mỗi giờ");
      expect(describeFrequency({ kind: "hourly", minute: 17 })).toBe("Mỗi giờ vào phút 17");
      expect(describeFrequency({ kind: "daily", hour: 9, minute: 0 })).toBe("Hằng ngày lúc 9:00");
      expect(describeFrequency({ kind: "weekdays", hour: 8, minute: 0 })).toBe(
        "Từ thứ Hai đến thứ Sáu lúc 8:00",
      );
      expect(describeFrequency({ kind: "weekly", weekday: 5, hour: 16, minute: 0 })).toBe(
        "Thứ Sáu hằng tuần lúc 16:00",
      );
      expect(describeFrequency({ kind: "monthly", dayOfMonth: 22, hour: 0, minute: 5 })).toBe(
        "Ngày 22 hằng tháng lúc 0:05",
      );
    });
  });

  it("reads in Korean", async () => {
    await inLanguage("ko", () => {
      expect(describeFrequency({ kind: "weekdays", hour: 9, minute: 0 })).toBe("평일 오전 9:00");
      expect(describeFrequency({ kind: "weekly", weekday: 5, hour: 16, minute: 0 })).toBe(
        "매주 금요일 오후 4:00",
      );
      expect(describeFrequency({ kind: "monthly", dayOfMonth: 1, hour: 9, minute: 0 })).toBe(
        "매월 1일 오전 9:00",
      );
    });
  });
});

describe("time helpers", () => {
  it("formats and parses 24-hour time", () => {
    expect(formatTime24(9, 5)).toBe("09:05");
    expect(parseTime24("9:05")).toEqual({ hour: 9, minute: 5 });
    expect(parseTime24("0905")).toEqual({ hour: 9, minute: 5 });
    expect(parseTime24("24:00")).toBeNull();
    expect(parseTime24("9:5")).toBeNull();
  });

  it("formats the time of day the way English reads it", () => {
    expect(formatScheduleTime(0, 0)).toBe("12:00 AM");
    expect(formatScheduleTime(12, 30)).toBe("12:30 PM");
    expect(formatScheduleTime(23, 59)).toBe("11:59 PM");
  });
});
