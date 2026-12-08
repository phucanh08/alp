import type { ScheduleRun } from "@alp/protocol/schedule/types";
import { formatTime12 } from "@/schedules/schedule-frequency";

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * "Today at 11:26 AM", "Tomorrow at 9:00 AM", "Dec 3 at 9:00 AM", with the
 * year added once the date leaves the current year. Local time.
 */
export function formatScheduleMoment(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const time = formatTime12(date.getHours(), date.getMinutes());
  const dayDelta = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
  if (dayDelta === 0) {
    return `Today at ${time}`;
  }
  if (dayDelta === 1) {
    return `Tomorrow at ${time}`;
  }
  if (dayDelta === -1) {
    return `Yesterday at ${time}`;
  }
  const day = `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`;
  const year = date.getFullYear() === now.getFullYear() ? "" : `, ${date.getFullYear()}`;
  return `${day}${year} at ${time}`;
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
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
}

export function runStatusBadge(status: ScheduleRun["status"]): {
  label: string;
  variant: "success" | "error" | "warning";
} {
  switch (status) {
    case "running":
      return { label: "Running", variant: "warning" };
    case "succeeded":
      return { label: "Succeeded", variant: "success" };
    case "failed":
      return { label: "Failed", variant: "error" };
  }
}
