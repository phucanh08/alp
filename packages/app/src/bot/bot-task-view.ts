import type { BotTask } from "@alp/protocol/bot-tasks";

/** The groups of the Việc column, in the order they are drawn. */
export type BotTaskGroupId = "needs_you" | "running" | "queued" | "done";

/** What a row says about its task. `next` is a queued task the user has just answered. */
export type BotTaskRowState =
  | "waiting"
  /** Running, but its Bot waits for the user to allow something in the chat. */
  | "permission"
  | "failed"
  | "running"
  | "queued"
  | "next"
  | "done"
  | "cancelled";

export interface BotTaskRow {
  task: BotTask;
  state: BotTaskRowState;
}

export interface BotTaskGroup {
  id: BotTaskGroupId;
  rows: BotTaskRow[];
}

/** A task the user has to act on: it asked a question, or it failed. */
export function taskNeedsUser(task: BotTask): boolean {
  return task.status === "waiting_user" || task.status === "failed";
}

/** Only a waiting task takes an answer; the chat chip and the daemon agree on this. */
export function taskAcceptsReply(task: BotTask): boolean {
  return task.status === "waiting_user";
}

/** Failed and cancelled tasks go back to the end of the queue. */
export function taskCanRetry(task: BotTask): boolean {
  return task.status === "failed" || task.status === "cancelled";
}

export function taskCanEdit(task: BotTask): boolean {
  return task.status === "queued" || task.status === "waiting_user";
}

/** Queued behind others: "Làm trước" has something to jump over. */
export function taskCanMoveFirst(task: BotTask, tasks: readonly BotTask[]): boolean {
  if (task.status !== "queued") return false;
  const firstQueued = tasks.find(
    (candidate) => candidate.botId === task.botId && candidate.status === "queued",
  );
  return firstQueued !== undefined && firstQueued.id !== task.id;
}

export function taskCanCancel(task: BotTask): boolean {
  return task.status === "queued" || task.status === "running" || task.status === "waiting_user";
}

function rowState(task: BotTask, isNext: boolean): BotTaskRowState {
  switch (task.status) {
    case "waiting_user":
      return "waiting";
    case "failed":
      return "failed";
    case "running":
      return "running";
    case "queued":
      return isNext ? "next" : "queued";
    case "done":
      return "done";
    case "cancelled":
      return "cancelled";
  }
}

function byUpdatedAtDescending(a: BotTask, b: BotTask): number {
  if (a.updatedAt === b.updatedAt) return b.number - a.number;
  return a.updatedAt < b.updatedAt ? 1 : -1;
}

/**
 * One Bot's tasks as the groups of the column: what needs the user, what runs, what waits, what is
 * over. An empty group is left out. The array order of `tasks` is the daemon's queue order, so the
 * waiting and queued groups keep it; finished work lists newest first.
 */
export function groupBotTasks(
  tasks: readonly BotTask[],
  botId: string,
  awaitingPermission = false,
): BotTaskGroup[] {
  const own = tasks.filter((task) => task.botId === botId);
  const running = own.filter((task) => task.status === "running");
  // The Bot is stopped at a permission box, so its running task needs the user like a waiting one.
  const blockedRunning: BotTask[] = awaitingPermission ? running : [];
  const waiting = own.filter((task) => task.status === "waiting_user");
  const failed = own.filter((task) => task.status === "failed").sort(byUpdatedAtDescending);
  const queued = own.filter((task) => task.status === "queued");
  // A task the user has just answered goes to the front of the queue: that is "next".
  const nextId = queued.length > 0 && queued[0].replies.length > 0 ? queued[0].id : null;
  const finished = own
    .filter((task) => task.status === "done" || task.status === "cancelled")
    .sort(byUpdatedAtDescending);

  const groups: BotTaskGroup[] = [
    {
      id: "needs_you",
      rows: [
        ...blockedRunning.map((task) => ({ task, state: "permission" as const })),
        ...[...waiting, ...failed].map((task) => ({ task, state: rowState(task, false) })),
      ],
    },
    {
      id: "running",
      rows: awaitingPermission
        ? []
        : running.map((task) => ({ task, state: rowState(task, false) })),
    },
    {
      id: "queued",
      rows: queued.map((task) => ({ task, state: rowState(task, task.id === nextId) })),
    },
    {
      id: "done",
      rows: finished.map((task) => ({ task, state: rowState(task, false) })),
    },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

/**
 * How many things of each Bot need the user, for the sidebar: its waiting and failed tasks, and one
 * more while its agent waits for a permission, whether or not a task is running; a Bot with none is
 * absent.
 */
export function countTasksNeedingUser(
  tasks: readonly BotTask[],
  awaitingPermission: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    if (taskNeedsUser(task)) counts.set(task.botId, (counts.get(task.botId) ?? 0) + 1);
  }
  for (const botId of awaitingPermission) counts.set(botId, (counts.get(botId) ?? 0) + 1);
  return counts;
}

/**
 * The task a chat answer goes to: the one the user picked, as long as it still waits. A task that
 * was answered, cancelled or finished elsewhere drops the pick, so a late send is never filed
 * under a task that no longer asks.
 */
export function resolveReplyTask(
  tasks: readonly BotTask[],
  botId: string,
  taskId: string | null,
): BotTask | null {
  if (!taskId) return null;
  const task = tasks.find((candidate) => candidate.id === taskId && candidate.botId === botId);
  return task && taskAcceptsReply(task) ? task : null;
}

/** Codes of `queues[].blocked` that ask the user to do something (`BOT_QUEUE_BLOCKED`). */
export type BotBlockedCard =
  | "not_set_up"
  | "no_ready_provider"
  | "provider_not_ready"
  | "model_not_found"
  | "open_failed";

export type BotBlockedView =
  | { kind: "card"; code: BotBlockedCard }
  /** Nothing for the user to do: the daemon is opening the Bot, or the code is one this app lacks. */
  | { kind: "line"; code: "opening" | "unknown" }
  | null;

const BLOCKED_CARDS: ReadonlySet<string> = new Set<BotBlockedCard>([
  "not_set_up",
  "no_ready_provider",
  "provider_not_ready",
  "model_not_found",
  "open_failed",
]);

/**
 * What to say about a queue the daemon could not start. Only a Bot with queued work has anything
 * to say: one that finished everything has nothing to open for. The daemon opens the Bot's agent
 * by itself, so "no agent" alone is not shown; a card appears only when the user has something to
 * do, a light line while it opens, and a code this app does not know reads as a plain wait.
 */
export function describeBlocked(
  tasks: readonly BotTask[],
  botId: string,
  blocked: string | null,
): BotBlockedView {
  if (blocked === null || blocked === "no_agent") return null;
  if (!tasks.some((task) => task.botId === botId && task.status === "queued")) return null;
  if (blocked === "opening") return { kind: "line", code: "opening" };
  if (BLOCKED_CARDS.has(blocked)) return { kind: "card", code: blocked as BotBlockedCard };
  return { kind: "line", code: "unknown" };
}

/** The words for the codes in `BotTask.waitingReason`, and the line for a code this app does not know. */
export interface WaitingReasonCopy {
  known: Readonly<Record<string, string>>;
  unknown: string;
}

/**
 * Why a task waits, as a line: the daemon sets `waitingReason` when it parked the task itself, and
 * the app translates the code; a code it does not know reads as a plain wait, never as the raw
 * code. A Bot that asked has `waitingReason` null and its own words in `question`.
 */
function describeWaitingReason(task: BotTask, reasons: WaitingReasonCopy): string | null {
  const code = task.waitingReason;
  if (!code) return null;
  return reasons.known[code] ?? reasons.unknown;
}

/** What a waiting or failed task says about why, for the detail. */
export function describeTaskNote(task: BotTask, reasons: WaitingReasonCopy): string | null {
  if (task.status === "failed") return task.error;
  if (task.status !== "waiting_user") return null;
  return describeWaitingReason(task, reasons) ?? task.question;
}

/**
 * The line under a row: why a task failed, or the coded reason it waits. A waiting task's
 * question is the Bot's own words and shows in the chat and the detail, not here.
 */
export function describeRowNote(task: BotTask, reasons: WaitingReasonCopy): string | null {
  if (task.status === "failed") return task.error;
  if (task.status !== "waiting_user") return null;
  return describeWaitingReason(task, reasons);
}

export interface TaskAuthorCopy {
  user: string;
  agent: string;
  agentNamed: (title: string) => string;
}

/** Who gave the task: the user, or a Main, by the title of its session when it is known. */
export function describeTaskAuthor(
  task: BotTask,
  copy: TaskAuthorCopy,
  agentTitle: (agentId: string) => string | null,
): string {
  if (task.createdBy.kind === "user") return copy.user;
  const title = agentTitle(task.createdBy.agentId)?.trim();
  return title ? copy.agentNamed(title) : copy.agent;
}

const REPLY_SUBJECT_MAX = 60;

/**
 * What the reply chip names: the question the Bot asked (the title when it asked nothing), cut for
 * the chip, and whole for the chip's full label. Two questions of one task are told apart by it.
 */
export function replySubject(task: BotTask): { shown: string; full: string } {
  const full = (task.question ?? "").replace(/\s+/gu, " ").trim() || task.title;
  if (full.length <= REPLY_SUBJECT_MAX) return { shown: full, full };
  return { shown: `${full.slice(0, REPLY_SUBJECT_MAX - 1).trimEnd()}…`, full };
}
