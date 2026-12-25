import type { ScheduleSummary } from "@alp/protocol/schedule/types";
import type { ScheduleDerivedState } from "@/schedules/schedule-derivation";
import { resolveScheduleTitle } from "@/utils/schedule-format";

export type ScheduleStatusFilter = "all" | "active" | "paused" | "ended";
export type ScheduleSort = "next-run" | "created" | "name";

export const SCHEDULE_STATUS_FILTER_OPTIONS = [
  { value: "all", labelKey: "schedules.all" },
  { value: "active", labelKey: "schedules.active" },
  { value: "paused", labelKey: "schedules.paused" },
  { value: "ended", labelKey: "schedules.ended" },
] as const satisfies readonly { value: ScheduleStatusFilter; labelKey: string }[];

export const SCHEDULE_SORT_OPTIONS = [
  { value: "next-run", labelKey: "schedules.sortNextRun" },
  { value: "created", labelKey: "schedules.sortCreated" },
  { value: "name", labelKey: "schedules.name" },
] as const satisfies readonly { value: ScheduleSort; labelKey: string }[];

export interface ScheduleListRow {
  schedule: ScheduleSummary & { serverId: string };
  targetLabel: string;
  state: ScheduleDerivedState;
}

type ScheduleStatusGroup = Exclude<ScheduleStatusFilter, "all">;

function statusGroupOf(state: ScheduleDerivedState): ScheduleStatusGroup {
  if (state === "active" || state === "paused") {
    return state;
  }
  return "ended";
}

function matchesStatus(state: ScheduleDerivedState, filter: ScheduleStatusFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    default:
      return statusGroupOf(state) === filter;
  }
}

function matchesQuery(row: ScheduleListRow, query: string): boolean {
  if (!query) {
    return true;
  }
  const haystack = [resolveScheduleTitle(row.schedule), row.schedule.prompt, row.targetLabel]
    .join("\n")
    .toLowerCase();
  return haystack.includes(query);
}

function nextRunTime(row: ScheduleListRow): number {
  if (row.state !== "active" || !row.schedule.nextRunAt) {
    return Number.POSITIVE_INFINITY;
  }
  const time = Date.parse(row.schedule.nextRunAt);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

function compareRows(sort: ScheduleSort): (a: ScheduleListRow, b: ScheduleListRow) => number {
  const byCreated = (a: ScheduleListRow, b: ScheduleListRow) =>
    Date.parse(b.schedule.createdAt) - Date.parse(a.schedule.createdAt);
  switch (sort) {
    case "next-run":
      return (a, b) => {
        const delta = nextRunTime(a) - nextRunTime(b);
        // Two schedules that never run next tie at Infinity; NaN would break the sort.
        return Number.isNaN(delta) || delta === 0 ? byCreated(a, b) : delta;
      };
    case "created":
      return byCreated;
    case "name":
      return (a, b) =>
        resolveScheduleTitle(a.schedule).localeCompare(resolveScheduleTitle(b.schedule)) ||
        byCreated(a, b);
  }
}

/**
 * The Yours tab: host and status filters, a text search over title, prompt
 * and target, then the chosen sort. "Next run" puts the soonest active run
 * first and anything that will not run after it, newest first.
 */
export function filterAndSortScheduleRows<TRow extends ScheduleListRow>(
  rows: readonly TRow[],
  input: {
    serverId: string | null;
    status: ScheduleStatusFilter;
    query: string;
    sort: ScheduleSort;
  },
): TRow[] {
  const query = input.query.trim().toLowerCase();
  return rows
    .filter(
      (row) =>
        (input.serverId === null || row.schedule.serverId === input.serverId) &&
        matchesStatus(row.state, input.status) &&
        matchesQuery(row, query),
    )
    .sort(compareRows(input.sort));
}
