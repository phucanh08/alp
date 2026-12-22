import type { BotTask } from "@alp/protocol/bot-tasks";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

/** How long a finished task stays listed in the Main's chat; the list is for what is still open. */
export const DELEGATED_FINISHED_VISIBLE_MS = 30 * 60 * 1000;

const ORDER: Record<BotTask["status"], number> = {
  waiting_user: 0,
  failed: 1,
  running: 2,
  queued: 3,
  done: 4,
  cancelled: 4,
};

function isFinished(task: BotTask): boolean {
  return task.status === "done" || task.status === "cancelled";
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
): BotTask[] {
  return tasks
    .filter((task) => task.createdBy.kind === "agent" && task.createdBy.agentId === agentId)
    .filter((task) => {
      if (!isFinished(task)) return true;
      const ended = Date.parse(task.updatedAt);
      return Number.isNaN(ended) || now - ended < DELEGATED_FINISHED_VISIBLE_MS;
    })
    .sort((a, b) => {
      const byState = ORDER[a.status] - ORDER[b.status];
      if (byState !== 0) return byState;
      return isFinished(a) ? b.updatedAt.localeCompare(a.updatedAt) : 0;
    });
}

export interface DelegatedSummary {
  total: number;
  waiting: number;
  failed: number;
  /** The Bot of the only waiting task, for "DevOps · Chờ anh"; null when several wait. */
  onlyWaitingBotId: string | null;
}

export function summarizeDelegated(rows: readonly BotTask[]): DelegatedSummary {
  const waiting = rows.filter((task) => task.status === "waiting_user");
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
  failed: string;
  running: string;
  queued: string;
  done: string;
  cancelled: string;
}

/** The state word under a task in the Main's list. */
export function delegatedStatusLabel(status: BotTask["status"], copy: DelegatedStatusCopy): string {
  switch (status) {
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
