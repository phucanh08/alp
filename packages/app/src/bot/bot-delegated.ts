import type { BotTask } from "@alp/protocol/bot-tasks";
import { isTaskAwaitingPermission } from "./bot-permission-wait";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

/**
 * How long a finished or failed task stays listed in the Main's chat; the list is for what is
 * still open. A failed task stays in the Bot's own column with its retry, and a retry brings it
 * back here at once, since it is queued again.
 */
export const DELEGATED_FINISHED_VISIBLE_MS = 30 * 60 * 1000;

const ORDER: Record<BotTask["status"], number> = {
  waiting_user: 0,
  failed: 1,
  running: 2,
  queued: 3,
  done: 4,
  cancelled: 4,
};

/** The state the Main's list shows: a running task at a permission box reads as waiting. */
export function delegatedStatus(task: BotTask, awaiting: ReadonlySet<string>): BotTask["status"] {
  return isTaskAwaitingPermission(task, awaiting) ? "waiting_user" : task.status;
}

/** Over for now: it leaves the Main's list after a while. */
function isFinished(task: BotTask): boolean {
  return task.status === "done" || task.status === "cancelled" || task.status === "failed";
}

/**
 * The tasks this Main session gave to Bots, still worth showing above its message box: open ones,
 * and finished ones for a while after they ended. Another session's tasks, and the user's own,
 * are not listed. Waiting and failed come first; finished work goes newest first.
 */
export function selectDelegatedTasks(
  tasks: readonly BotTask[],
  agentId: string,
  now: number,
  awaiting: ReadonlySet<string> = new Set(),
): BotTask[] {
  return tasks
    .filter((task) => task.createdBy.kind === "agent" && task.createdBy.agentId === agentId)
    .filter((task) => {
      if (!isFinished(task)) return true;
      const ended = Date.parse(task.updatedAt);
      return Number.isNaN(ended) || now - ended < DELEGATED_FINISHED_VISIBLE_MS;
    })
    .sort((a, b) => {
      const byState = ORDER[delegatedStatus(a, awaiting)] - ORDER[delegatedStatus(b, awaiting)];
      if (byState !== 0) return byState;
      return a.status === "done" || a.status === "cancelled"
        ? b.updatedAt.localeCompare(a.updatedAt)
        : 0;
    });
}

export interface DelegatedSummary {
  total: number;
  waiting: number;
  failed: number;
  /** The Bot of the only waiting task, for "DevOps · Chờ anh"; null when several wait. */
  onlyWaitingBotId: string | null;
}

export function summarizeDelegated(
  rows: readonly BotTask[],
  awaiting: ReadonlySet<string> = new Set(),
): DelegatedSummary {
  const waiting = rows.filter((task) => delegatedStatus(task, awaiting) === "waiting_user");
  return {
    total: rows.length,
    waiting: waiting.length,
    failed: rows.filter((task) => task.status === "failed").length,
    onlyWaitingBotId: waiting.length === 1 ? waiting[0].botId : null,
  };
}

export interface DelegatedPillCopy {
  waitingOne: (botName: string) => string;
  waitingMany: (count: number) => string;
  failed: (count: number) => string;
  given: (count: number) => string;
}

export interface DelegatedSegment {
  bucket: SidebarStateBucket | null;
  text: string;
}

/**
 * The pill's marks: one for what waits for the user, one for what failed, and when neither, how
 * many tasks were given. Nothing at all when the session gave none.
 */
export function delegatedPillSegments(
  summary: DelegatedSummary,
  botName: (botId: string) => string,
  copy: DelegatedPillCopy,
): DelegatedSegment[] {
  if (summary.total === 0) return [];
  const segments: DelegatedSegment[] = [];
  if (summary.waiting > 0) {
    segments.push({
      bucket: "needs_input",
      text:
        summary.onlyWaitingBotId !== null
          ? copy.waitingOne(botName(summary.onlyWaitingBotId))
          : copy.waitingMany(summary.waiting),
    });
  }
  if (summary.failed > 0) segments.push({ bucket: "failed", text: copy.failed(summary.failed) });
  if (segments.length === 0) segments.push({ bucket: null, text: copy.given(summary.total) });
  return segments;
}

export interface DelegatedStatusCopy {
  waiting: string;
  permission: string;
  failed: string;
  running: string;
  queued: string;
  done: string;
  cancelled: string;
}

/** The state word under a task in the Main's list. */
export function delegatedStatusLabel(
  task: BotTask,
  copy: DelegatedStatusCopy,
  awaiting: ReadonlySet<string> = new Set(),
): string {
  if (isTaskAwaitingPermission(task, awaiting)) return copy.permission;
  switch (task.status) {
    case "waiting_user":
      return copy.waiting;
    case "failed":
      return copy.failed;
    case "running":
      return copy.running;
    case "queued":
      return copy.queued;
    case "done":
      return copy.done;
    case "cancelled":
      return copy.cancelled;
  }
}

/**
 * The host whose Bots the app shows when that is not the host of this Main, else null. A Main and
 * its Bot share a host, and the Bot screen opens a Bot of the host it shows, so a tap must not go
 * there.
 * Unknown (no Bot host yet) is not a mismatch: the Bot screen shows its offline state, which sends
 * nothing.
 */
export function mismatchedBotHost(botHostId: string | null, mainHostId: string): string | null {
  return botHostId !== null && botHostId !== mainHostId ? botHostId : null;
}

/**
 * How long until the next finished task of this Main leaves the list, or null when none is due.
 * The list re-filters at that moment, so a task leaves on time on a screen nobody touches.
 */
export function msUntilNextDelegatedExpiry(
  tasks: readonly BotTask[],
  agentId: string,
  now: number,
): number | null {
  let soonest: number | null = null;
  for (const task of tasks) {
    if (task.createdBy.kind !== "agent" || task.createdBy.agentId !== agentId) continue;
    if (!isFinished(task)) continue;
    const ended = Date.parse(task.updatedAt);
    if (Number.isNaN(ended)) continue;
    const left = ended + DELEGATED_FINISHED_VISIBLE_MS - now;
    if (left > 0 && (soonest === null || left < soonest)) soonest = left;
  }
  return soonest;
}
