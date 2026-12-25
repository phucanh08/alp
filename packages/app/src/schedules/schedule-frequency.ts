import type { ScheduleCadence } from "@alp/protocol/schedule/types";
import { i18n } from "@/i18n/i18next";

/**
 * The schedule form's Trigger row speaks in frequencies — Hourly, Daily,
 * Weekdays, Weekly, Monthly — and the daemon speaks cron. This module is the
 * two-way mapping. Any cron the five frequencies cannot express parses as
 * `custom` and keeps its expression, so editing an existing schedule never
 * rewrites a cadence the user did not touch.
 */

export type ScheduleFrequencyKind =
  | "hourly"
  | "daily"
  | "weekdays"
  | "weekly"
  | "monthly"
  | "custom";

export type ScheduleFrequency =
  | { kind: "hourly"; minute: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekdays"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
  | { kind: "monthly"; dayOfMonth: number; hour: number; minute: number }
  | { kind: "custom"; expression: string };

export const FREQUENCY_KINDS: readonly ScheduleFrequencyKind[] = [
  "hourly",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "custom",
];

const DEFAULT_HOUR = 9;
const DEFAULT_MINUTE = 0;
const DEFAULT_WEEKDAY = 1;
const DEFAULT_DAY_OF_MONTH = 1;

function parseIntInRange(value: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(value)) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return parsed >= min && parsed <= max ? parsed : null;
}

export function parseFrequency(expression: string): ScheduleFrequency {
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return { kind: "custom", expression: trimmed };
  }
  const [minuteField, hourField, domField, monthField, dowField] = fields;
  const minute = parseIntInRange(minuteField, 0, 59);
  if (minute === null || monthField !== "*") {
    return { kind: "custom", expression: trimmed };
  }
  if (hourField === "*") {
    return domField === "*" && dowField === "*"
      ? { kind: "hourly", minute }
      : { kind: "custom", expression: trimmed };
  }
  const hour = parseIntInRange(hourField, 0, 23);
  if (hour === null) {
    return { kind: "custom", expression: trimmed };
  }
  if (domField === "*") {
    if (dowField === "*") {
      return { kind: "daily", hour, minute };
    }
    if (dowField === "1-5") {
      return { kind: "weekdays", hour, minute };
    }
    const weekday = parseIntInRange(dowField, 0, 7);
    if (weekday !== null) {
      return { kind: "weekly", weekday: weekday % 7, hour, minute };
    }
    return { kind: "custom", expression: trimmed };
  }
  const dayOfMonth = parseIntInRange(domField, 1, 31);
  if (dayOfMonth !== null && dowField === "*") {
    return { kind: "monthly", dayOfMonth, hour, minute };
  }
  return { kind: "custom", expression: trimmed };
}

export function frequencyToCron(frequency: ScheduleFrequency): string {
  switch (frequency.kind) {
    case "hourly":
      return `${frequency.minute} * * * *`;
    case "daily":
      return `${frequency.minute} ${frequency.hour} * * *`;
    case "weekdays":
      return `${frequency.minute} ${frequency.hour} * * 1-5`;
    case "weekly":
      return `${frequency.minute} ${frequency.hour} * * ${frequency.weekday}`;
    case "monthly":
      return `${frequency.minute} ${frequency.hour} ${frequency.dayOfMonth} * *`;
    case "custom":
      return frequency.expression;
  }
}

function timeOf(frequency: ScheduleFrequency): { hour: number; minute: number } {
  switch (frequency.kind) {
    case "hourly":
      return { hour: DEFAULT_HOUR, minute: frequency.minute };
    case "custom":
      return { hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE };
    default:
      return { hour: frequency.hour, minute: frequency.minute };
  }
}

/**
 * Switch frequency kind while keeping what carries over: the time of day, the
 * weekday, the day of month. Custom starts from the current cron so the user
 * edits what they had, not a blank field.
 */
export function changeFrequencyKind(
  current: ScheduleFrequency,
  kind: ScheduleFrequencyKind,
): ScheduleFrequency {
  if (current.kind === kind) {
    return current;
  }
  const { hour, minute } = timeOf(current);
  switch (kind) {
    case "hourly":
      return { kind, minute };
    case "daily":
    case "weekdays":
      return { kind, hour, minute };
    case "weekly":
      return { kind, weekday: DEFAULT_WEEKDAY, hour, minute };
    case "monthly":
      return { kind, dayOfMonth: DEFAULT_DAY_OF_MONTH, hour, minute };
    case "custom":
      return { kind, expression: frequencyToCron(current) };
  }
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 24-hour "HH:MM", the value shown in the time field. */
export function formatTime24(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Parse "9:05", "09:05" or "0905" into hour and minute; null when invalid. */
export function parseTime24(text: string): { hour: number; minute: number } | null {
  const match = /^\s*(\d{1,2}):?(\d{2})\s*$/.exec(text);
  if (!match) {
    return null;
  }
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour > 23 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function appLocale(): string | undefined {
  return i18n.resolvedLanguage ?? i18n.language;
}

/**
 * The time of day as the list, the templates and the detail page read it, in the app language:
 * "9:00 AM" in English, "9:00" in Vietnamese, "오전 9:00" in Korean.
 */
export function formatScheduleTime(hour: number, minute: number): string {
  return new Intl.DateTimeFormat(appLocale(), { hour: "numeric", minute: "2-digit" }).format(
    new Date(2000, 0, 1, hour, minute),
  );
}

/** The weekday's name in the app language, 0 for Sunday. */
function weekdayName(weekday: number): string {
  // 7 January 2024 was a Sunday.
  return new Date(2024, 0, 7 + weekday).toLocaleDateString(appLocale(), { weekday: "long" });
}

const DAY_ORDINAL_KEYS = {
  one: "schedules.dayOrdinal.one",
  two: "schedules.dayOrdinal.two",
  few: "schedules.dayOrdinal.few",
  other: "schedules.dayOrdinal.other",
} as const;

/** The `schedules.dayOrdinal` key that words this day of the month in the app language. */
export function dayOfMonthKey(
  day: number,
): (typeof DAY_ORDINAL_KEYS)[keyof typeof DAY_ORDINAL_KEYS] {
  const category = new Intl.PluralRules(appLocale(), { type: "ordinal" }).select(day);
  return category in DAY_ORDINAL_KEYS
    ? DAY_ORDINAL_KEYS[category as keyof typeof DAY_ORDINAL_KEYS]
    : DAY_ORDINAL_KEYS.other;
}

/** A day of the month the way the app language counts it: "22nd", "1er", "1일", "22". */
export function formatDayOfMonth(day: number): string {
  return i18n.t(dayOfMonthKey(day), { day });
}

/** One-line description, e.g. "Weekdays at 8:00 AM" or "Every Friday at 4:00 PM". */
export function describeFrequency(frequency: ScheduleFrequency): string | null {
  switch (frequency.kind) {
    case "hourly":
      return frequency.minute === 0
        ? i18n.t("schedules.hour")
        : i18n.t("schedules.hourAt", { minute: pad2(frequency.minute) });
    case "daily":
      return i18n.t("schedules.dayAt", {
        day: i18n.t("schedules.daily"),
        time: formatScheduleTime(frequency.hour, frequency.minute),
      });
    case "weekdays":
      return i18n.t("schedules.dayAt", {
        day: i18n.t("schedules.weekdays"),
        time: formatScheduleTime(frequency.hour, frequency.minute),
      });
    case "weekly":
      return i18n.t("schedules.weeklyAt", {
        day: weekdayName(frequency.weekday),
        time: formatScheduleTime(frequency.hour, frequency.minute),
      });
    case "monthly":
      return i18n.t("schedules.monthlyAt", {
        day: formatDayOfMonth(frequency.dayOfMonth),
        time: formatScheduleTime(frequency.hour, frequency.minute),
      });
    case "custom":
      return null;
  }
}

/**
 * Describe any cadence the way the list and detail page show it. Interval
 * cadences and crons outside the five frequencies return null so the caller
 * falls back to its generic formatter.
 */
export function describeCadenceFrequency(cadence: ScheduleCadence): string | null {
  if (cadence.type !== "cron") {
    return null;
  }
  return describeFrequency(parseFrequency(cadence.expression));
}
