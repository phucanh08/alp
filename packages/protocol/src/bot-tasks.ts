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
 * Whether a Bot's queue can move. `no_agent`: the Bot has no live agent (never opened, or just
 * cleared), so queued tasks wait for one.
 */
export const BotTaskQueueSchema = z.object({
  botId: z.string(),
  // "no_agent" today; a string so a reason added later still parses on an older client.
  blocked: z.string().nullable(),
});
export type BotTaskQueue = z.infer<typeof BotTaskQueueSchema>;
