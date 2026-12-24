import { z } from "zod";

/** The tasks a Bot works through one at a time. The daemon owns them ([docs/bot-tasks.md]). */
export const BOT_TASK_STATUSES = [
  "queued",
  "running",
  "waiting_user",
  "done",
  "failed",
  "cancelled",
] as const;
export const BotTaskStatusSchema = z.enum(BOT_TASK_STATUSES);
export type BotTaskStatus = z.infer<typeof BotTaskStatusSchema>;

/**
 * Why the daemon, not the Bot, parked a task for the user. A string, so a code added later still
 * parses on an older client; show an unknown one as the plain code.
 * - `no_report`: the Bot ended its turn twice without reporting.
 * - `stopped`: the user stopped the Bot's turn.
 */
export const BOT_TASK_WAITING_REASONS = ["no_report", "stopped"] as const;

/** The code a reply is refused with when the task now waits on another question. */
export const BOT_TASK_QUESTION_CHANGED = "question_changed";

export const BOT_TASK_TITLE_MAX_LENGTH = 200;
/** The longest description, question, result, error or reply. */
export const BOT_TASK_TEXT_MAX_LENGTH = 8000;

/** The user, or an agent (a Main handing work over); the second is how L5a hands tasks to a Bot. */
export const BotTaskCreatorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("agent"), agentId: z.string() }),
]);
export type BotTaskCreator = z.infer<typeof BotTaskCreatorSchema>;

/** One answer from the user. `id` is the client's own, so a retried reply is saved once. */
export const BotTaskReplySchema = z.object({
  id: z.string(),
  text: z.string(),
  at: z.string(),
});
export type BotTaskReply = z.infer<typeof BotTaskReplySchema>;

export const BotTaskSchema = z.object({
  id: z.string(),
  botId: z.string(),
  /** The `#N` of the task: rises by one for each task of a Bot and is never reused. */
  number: z.number().int(),
  title: z.string(),
  description: z.string(),
  createdBy: BotTaskCreatorSchema,
  status: BotTaskStatusSchema,
  /** The Bot's own question. Set while `waiting_user` when the Bot asked, kept afterwards. */
  question: z.string().nullable(),
  /**
   * Names the question the task waits on: new each time the Bot asks or the daemon moves the task
   * to `waiting_user`. Send it back with the answer so an answer to an older question is refused.
   * Absent from a daemon that predates it.
   */
  questionId: z.string().nullable().optional(),
  /**
   * Set instead of `question` when the daemon parked the task (one of `BOT_TASK_WAITING_REASONS`).
   * Absent from a daemon that predates it; null when the Bot asked or the task does not wait.
   */
  waitingReason: z.string().nullable().optional(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  replies: z.array(BotTaskReplySchema),
  /** How many times the daemon has handed the task to the Bot. */
  attempts: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BotTask = z.infer<typeof BotTaskSchema>;

/**
 * Why a Bot's queue cannot move, or null when it can. A Bot with queued tasks and no live agent
 * gets one opened by the daemon, so a reason here says that opening has not worked yet and the
 * daemon will try again. Each value is a code the client turns into words; the daemon writes no
 * prose. A client that does not know a code shows the queue as waiting.
 */
export const BOT_QUEUE_BLOCKED = {
  /** The Bot has no live agent and nothing is waiting for one. */
  noAgent: "no_agent",
  /** The daemon is opening the Bot's agent now. */
  opening: "opening",
  /** No provider is enabled and ready, and the Bot's profile names none. */
  noReadyProvider: "no_ready_provider",
  /** The provider the Bot's profile names is not enabled or not ready (missing, not signed in). */
  providerNotReady: "provider_not_ready",
  /** The model the Bot's profile names is not one its provider offers. */
  modelNotFound: "model_not_found",
  /** The default Bot has no name or icon yet; its first chat in the app sets them up. */
  notSetUp: "not_set_up",
  /** Opening failed for another reason; the daemon log has it. */
  openFailed: "open_failed",
} as const;

export const BotTaskQueueSchema = z.object({
  botId: z.string(),
  // A string, not an enum, so a reason added later still parses on an older client.
  blocked: z.string().nullable(),
});
export type BotTaskQueue = z.infer<typeof BotTaskQueueSchema>;
