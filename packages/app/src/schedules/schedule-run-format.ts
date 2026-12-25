import type { ScheduleRun } from "@alp/protocol/schedule/types";
import { i18n } from "@/i18n/i18next";
import { formatScheduleTime } from "@/schedules/schedule-frequency";

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * "Today at 11:26 AM", "Tomorrow at 9:00 AM", "Dec 3 at 9:00 AM", with the
 * year added once the date leaves the current year. Local time, worded in the
 * app language.
 */
export function formatScheduleMoment(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const time = formatScheduleTime(date.getHours(), date.getMinutes());
  const dayDelta = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
  if (dayDelta === 0) {
    return i18n.t("schedules.todayAt", { time });
  }
  if (dayDelta === 1) {
    return i18n.t("schedules.tomorrowAt", { time });
  }
  if (dayDelta === -1) {
    return i18n.t("schedules.yesterdayAt", { time });
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = date.toLocaleDateString(i18n.resolvedLanguage ?? i18n.language, {
    month: "short",
    day: "numeric",
    ...(sameYear ? null : { year: "numeric" }),
  });
  return i18n.t("schedules.dateAt", { date: day, time });
}

function formatCount(count: number): string {
  return new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language).format(count);
}

function durationPart(unit: "hours" | "minutes", count: number): string {
  return i18n.t(`providerUsage.duration.${unit}`, { count, value: formatCount(count) });
}

function secondsPart(count: number): string {
  return i18n.t("schedules.durationSeconds", { count, value: formatCount(count) });
}

function pair(first: string, second: string): string {
  return i18n.t("providerUsage.duration.pair", { first, second });
}

/** "45s", "2m 14s", "1h 3m". Null while the run has not ended. */
export function formatRunDuration(run: Pick<ScheduleRun, "startedAt" | "endedAt">): string | null {
  if (!run.endedAt) {
    return null;
  }
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms < 0) {
    return null;
  }
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) {
    return secondsPart(totalSeconds);
  }
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0
      ? durationPart("minutes", minutes)
      : pair(durationPart("minutes", minutes), secondsPart(seconds));
  }
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes === 0
    ? durationPart("hours", hours)
    : pair(durationPart("hours", hours), durationPart("minutes", restMinutes));
}

export function runStatusBadge(status: ScheduleRun["status"]): {
  label: string;
  variant: "success" | "error" | "warning";
} {
  switch (status) {
    case "running":
      return { label: i18n.t("schedules.running"), variant: "warning" };
    case "succeeded":
      return { label: i18n.t("schedules.succeeded"), variant: "success" };
    case "failed":
      return { label: i18n.t("schedules.failed"), variant: "error" };
  }
}
