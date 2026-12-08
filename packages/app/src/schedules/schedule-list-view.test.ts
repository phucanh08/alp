import { describe, expect, it } from "vitest";
import type { ScheduleSummary } from "@alp/protocol/schedule/types";
import type { ScheduleDerivedState } from "./schedule-derivation";
import { filterAndSortScheduleRows, type ScheduleListRow } from "./schedule-list-view";

function row(input: {
  id: string;
  name: string;
  state: ScheduleDerivedState;
  createdAt: string;
  nextRunAt?: string | null;
  serverId?: string;
  prompt?: string;
  targetLabel?: string;
}): ScheduleListRow {
  const schedule: ScheduleSummary & { serverId: string } = {
    id: input.id,
    serverId: input.serverId ?? "host-a",
    name: input.name,
    prompt: input.prompt ?? "Do the thing",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "new-agent", config: { provider: "claude", cwd: "/repo" } },
    status: input.state === "paused" ? "paused" : "active",
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    nextRunAt: input.nextRunAt ?? null,
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
  return { schedule, targetLabel: input.targetLabel ?? "repo", state: input.state };
}

const ROWS = [
  row({
    id: "later",
    name: "Weekly changelog",
    state: "active",
    createdAt: "2026-12-01T00:00:00Z",
    nextRunAt: "2026-12-11T16:00:00Z",
  }),
  row({
    id: "soon",
    name: "Daily standup",
    state: "active",
    createdAt: "2026-11-01T00:00:00Z",
    nextRunAt: "2026-12-08T09:00:00Z",
  }),
  row({
    id: "paused",
    name: "Audit",
    state: "paused",
    createdAt: "2026-12-05T00:00:00Z",
    serverId: "host-b",
    prompt: "Look for leaked secrets",
  }),
  row({ id: "ended", name: "Old job", state: "finished", createdAt: "2026-10-01T00:00:00Z" }),
];

function ids(rows: ScheduleListRow[]): string[] {
  return rows.map((entry) => entry.schedule.id);
}

describe("filterAndSortScheduleRows", () => {
  const base = { serverId: null, status: "all", query: "", sort: "next-run" } as const;

  it("sorts by next run, then everything that will not run newest first", () => {
    expect(ids(filterAndSortScheduleRows(ROWS, base))).toEqual([
      "soon",
      "later",
      "paused",
      "ended",
    ]);
  });

  it("sorts by created and by name", () => {
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, sort: "created" }))).toEqual([
      "paused",
      "later",
      "soon",
      "ended",
    ]);
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, sort: "name" }))).toEqual([
      "paused",
      "soon",
      "ended",
      "later",
    ]);
  });

  it("filters by status and host", () => {
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, status: "active" }))).toEqual([
      "soon",
      "later",
    ]);
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, status: "ended" }))).toEqual(["ended"]);
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, serverId: "host-b" }))).toEqual([
      "paused",
    ]);
  });

  it("searches title and prompt case-insensitively", () => {
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, query: "STANDUP" }))).toEqual(["soon"]);
    expect(ids(filterAndSortScheduleRows(ROWS, { ...base, query: " secrets " }))).toEqual([
      "paused",
    ]);
  });
});
