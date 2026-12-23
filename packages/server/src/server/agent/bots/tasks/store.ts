import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  BOT_TASK_QUESTION_CHANGED,
  BOT_TASK_TEXT_MAX_LENGTH,
  BOT_TASK_TITLE_MAX_LENGTH,
  BotTaskSchema,
  type BotTask,
  type BotTaskCreator,
} from "@alp/protocol/bot-tasks";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../../atomic-file.js";

/** Finished tasks a Bot keeps; the oldest go first. Numbers are not reused after that. */
const MAX_FINISHED_TASKS_PER_BOT = 500;

/** The hand-over of one task to the Bot's agent, while the task is `running`. */
const RunSchema = z.object({
  agentId: z.string(),
  /** The message in flight (the task, or the nudge once `nudged`) reached the agent. */
  delivered: z.boolean(),
  /** The daemon has already reminded the Bot once that the task needs a report. */
  nudged: z.boolean(),
});
export type BotTaskRun = z.infer<typeof RunSchema>;

/**
 * The result of a task another agent (a Main) gave the Bot, on its way back to that agent. The
 * daemon's bookkeeping, never on the wire. `attempt` is the attempt the result belongs to: with
 * the task id it names the one message, `bot-task-result:<id>:<attempt>`, so a result is sent once
 * however often the daemon looks again. The outcome is copied here so a task that is run again
 * before the result is delivered still tells what happened.
 */
const ResultDeliverySchema = z.object({
  attempt: z.number().int(),
  outcome: z.enum(["done", "failed", "cancelled", "bot_removed"]),
  text: z.string().nullable(),
  state: z.enum(["pending", "delivered", "recipient_closed"]),
});
export type BotTaskResultDelivery = z.infer<typeof ResultDeliverySchema>;

const StoredBotTaskSchema = BotTaskSchema.extend({
  /** Which replies the Bot has already seen: those before this index belong to older questions. */
  repliesAtQuestion: z.number().int(),
  run: RunSchema.nullable(),
  /** Absent in a file written before results went back to the Main. */
  resultDelivery: ResultDeliverySchema.nullable().optional(),
  /** Results of older attempts that had not reached the Main when a newer attempt ended. */
  earlierResults: z.array(ResultDeliverySchema).optional(),
  /** When the task last ended (done, failed, cancelled): the order old tasks are dropped in. */
  finishedAt: z.string().optional(),
  /**
   * The title or description changed after the question was asked or answered: what the user said
   * yes to was the old text. The record keeps both, the message to the Bot carries neither.
   */
  questionStale: z.boolean().optional(),
  /**
   * The user ran the task again with this many replies on record: the ones before this index were
   * given in an earlier run. They are shown to the Bot as reference, never as an answer to what it
   * is asked now. The daemon handing the task over again does not move it.
   */
  rerunFrom: z.number().int().optional(),
  /** The `clientTaskId` the task was made with: a create sent again with it finds this task. */
  clientTaskId: z.string().optional(),
});
export type StoredBotTask = z.infer<typeof StoredBotTaskSchema>;

const TasksFileSchema = z.object({
  version: z.literal(1),
  /** The next `#N` of each Bot. */
  counters: z.record(z.string(), z.number().int()),
  tasks: z.array(StoredBotTaskSchema),
});
type TasksFile = z.infer<typeof TasksFileSchema>;

/** A request the store refuses. The message is for the person or the Bot that asked. */
export class BotTaskError extends Error {
  constructor(
    message: string,
    /** A stable code the wire carries next to the message, for the refusals a client acts on. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "BotTaskError";
  }
}

/** The file exists but cannot be read; it is left exactly as it is and no task runs. */
export class BotTaskStoreCorruptError extends Error {
  constructor(
    readonly filePath: string,
    reason: string,
  ) {
    super(
      `${filePath} cannot be read (${reason}). Fix or remove it; Alp will not overwrite it while it is broken, and no Bot task runs until then.`,
    );
    this.name = "BotTaskStoreCorruptError";
  }
}

/** What a Bot may do to its running task. Anything else is the user's or the daemon's. */
export type BotTaskReport =
  | { status: "waiting_user"; text: string }
  | { status: "done"; text?: string }
  | { status: "failed"; text: string };

const FINISHED = new Set(["done", "failed", "cancelled"]);
const OPEN = new Set(["queued", "running", "waiting_user"]);

/** Who ends a task by cancelling it: the user, or the agent that gave it. */
export type BotTaskCanceller = { kind: "user" } | { kind: "creator"; agentId: string };

/**
 * Starts the return of a result to the agent that gave the task. A user's own task has no
 * recipient, and a result already returned for this attempt is not returned again (the message id
 * would repeat).
 */
function markResultPending(
  task: StoredBotTask,
  outcome: BotTaskResultDelivery["outcome"],
  text: string | null,
): void {
  if (task.createdBy.kind !== "agent") return;
  if (task.resultDelivery?.attempt === task.attempts) return;
  // The result of an earlier attempt that never reached the Main stays to be sent, first.
  if (task.resultDelivery?.state === "pending") {
    task.earlierResults = [...(task.earlierResults ?? []), task.resultDelivery];
  }
  task.resultDelivery = { attempt: task.attempts, outcome, text, state: "pending" };
}

/** The wire form of a stored task: the daemon's bookkeeping stays behind. */
export function toBotTask(task: StoredBotTask): BotTask {
  const {
    repliesAtQuestion: _repliesAtQuestion,
    run: _run,
    resultDelivery: _resultDelivery,
    clientTaskId: _clientTaskId,
    earlierResults: _earlierResults,
    finishedAt: _finishedAt,
    questionStale: _questionStale,
    rerunFrom: _rerunFrom,
    ...wire
  } = task;
  return wire;
}

function titleOrThrow(raw: string): string {
  const title = raw.trim();
  if (title.length === 0) throw new BotTaskError("The task needs a title");
  if (title.length > BOT_TASK_TITLE_MAX_LENGTH) {
    throw new BotTaskError(`The title can have at most ${BOT_TASK_TITLE_MAX_LENGTH} characters`);
  }
  return title;
}

function textOrThrow(raw: string, what: string, options: { required: boolean }): string {
  const text = raw.trim();
  if (options.required && text.length === 0) throw new BotTaskError(`The ${what} cannot be empty`);
  if (text.length > BOT_TASK_TEXT_MAX_LENGTH) {
    throw new BotTaskError(`The ${what} can have at most ${BOT_TASK_TEXT_MAX_LENGTH} characters`);
  }
  return text;
}

/** Throws when a Bot would have two running tasks. Every write passes through here. */
function assertOneRunningPerBot(tasks: readonly StoredBotTask[]): void {
  const seen = new Set<string>();
  for (const task of tasks) {
    if (task.status !== "running") continue;
    if (seen.has(task.botId)) {
      throw new BotTaskError(`Bot "${task.botId}" would have two running tasks`);
    }
    seen.add(task.botId);
  }
}

/**
 * The tasks of every Bot, in `$ALP_HOME/bots/tasks.json`. The daemon is their only owner. The
 * array order is the queue order: the first `queued` task of a Bot is the next one it gets. All
 * writes go through one queue and one check, so a Bot never has two `running` tasks, whoever
 * asks.
 */
export class BotTaskStore {
  private readonly filePath: string;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(botIds: string[]) => void>();

  constructor(
    private readonly options: {
      alpHome: string;
      now?: () => Date;
      newId?: () => string;
      /** How many finished tasks a Bot keeps. */
      maxFinishedPerBot?: number;
    },
  ) {
    this.filePath = path.join(options.alpHome, "bots", "tasks.json");
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private newId(): string {
    return this.options.newId?.() ?? randomUUID();
  }

  /** Called after each write with the Bots whose tasks changed (or changed order). */
  onChange(listener: (botIds: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async read(): Promise<TasksFile> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, counters: Object.create(null) as Record<string, number>, tasks: [] };
      }
      throw new BotTaskStoreCorruptError(this.filePath, (error as Error).message);
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      throw new BotTaskStoreCorruptError(this.filePath, (error as Error).message);
    }
    const parsed = TasksFileSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new BotTaskStoreCorruptError(
        this.filePath,
        issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "invalid",
      );
    }
    try {
      assertOneRunningPerBot(parsed.data.tasks);
    } catch (error) {
      throw new BotTaskStoreCorruptError(this.filePath, (error as Error).message);
    }
    // Ids come from people (a Bot's name makes its id), so a counter must not be found on the
    // prototype: `constructor`, `toString` and `__proto__` are ids like any other.
    // The counters come from the raw JSON: a schema may drop an own key named `__proto__`.
    const counters: Record<string, number> = Object.create(null);
    for (const [botId, next] of Object.entries(
      (json as { counters: Record<string, unknown> }).counters,
    )) {
      if (!Number.isInteger(next)) {
        throw new BotTaskStoreCorruptError(this.filePath, `counters.${botId}: not an integer`);
      }
      counters[botId] = next as number;
    }
    return { ...parsed.data, counters };
  }

  /**
   * Reads, lets `change` edit the file, checks it and writes it. A refused change or a broken
   * file writes nothing.
   */
  private mutate<T>(change: (file: TasksFile) => T): Promise<T> {
    return this.serialize(async () => {
      const file = await this.read();
      const before = tasksByBot(file);
      const result = change(file);
      assertOneRunningPerBot(file.tasks);
      // Never write a file the next read would refuse: that would lock every Bot out of its queue.
      const written = TasksFileSchema.safeParse(JSON.parse(JSON.stringify(file)));
      if (!written.success) {
        const issue = written.error.issues[0];
        throw new Error(
          `The task file would not be readable after this change, so nothing was written (${issue?.path.join(".") ?? "file"}: ${issue?.message ?? "invalid"}).`,
        );
      }
      for (const botId of new Set(file.tasks.map((task) => task.botId))) {
        pruneFinished(file, botId, this.options.maxFinishedPerBot ?? MAX_FINISHED_TASKS_PER_BOT);
      }
      const after = tasksByBot(file);
      const botIds = [...new Set([...before.keys(), ...after.keys()])].filter(
        (botId) => before.get(botId) !== after.get(botId),
      );
      if (botIds.length === 0) return result;
      await writeJsonFileAtomic(this.filePath, file);
      for (const listener of this.listeners) {
        try {
          listener(botIds);
        } catch {
          // A listener must not undo a write that already happened.
        }
      }
      return result;
    });
  }

  private readOnly<T>(read: (file: TasksFile) => T): Promise<T> {
    return this.serialize(async () => read(await this.read()));
  }

  list(botId?: string): Promise<BotTask[]> {
    return this.readOnly((file) =>
      file.tasks.filter((task) => botId === undefined || task.botId === botId).map(toBotTask),
    );
  }

  get(id: string): Promise<BotTask | null> {
    return this.readOnly((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      return task ? toBotTask(task) : null;
    });
  }

  /** The running tasks with their hand-over state. For the dispatcher. */
  running(): Promise<StoredBotTask[]> {
    return this.readOnly((file) => file.tasks.filter((task) => task.status === "running"));
  }

  /** Whether any task of the Bot waits for a live agent. */
  hasQueued(botId: string): Promise<boolean> {
    return this.readOnly((file) =>
      file.tasks.some((task) => task.botId === botId && task.status === "queued"),
    );
  }

  /** The Bots that have a task not finished yet (queued, running or waiting for the user). */
  botsWithUnfinishedTasks(): Promise<string[]> {
    return this.readOnly((file) => [
      ...new Set(file.tasks.filter((task) => OPEN.has(task.status)).map((task) => task.botId)),
    ]);
  }

  /** The Bots that have a `queued` or `running` task. */
  botsWithOpenWork(): Promise<string[]> {
    return this.readOnly((file) => [
      ...new Set(
        file.tasks
          .filter((task) => task.status === "queued" || task.status === "running")
          .map((task) => task.botId),
      ),
    ]);
  }

  /** The stored form of one task, for the dispatcher. */
  getStored(id: string): Promise<StoredBotTask | null> {
    return this.readOnly((file) => file.tasks.find((task) => task.id === id) ?? null);
  }

  // The user's side: adding, editing, cancelling, ordering, retrying and answering.

  async create(
    input: {
      botId: string;
      title: string;
      description?: string;
      createdBy: BotTaskCreator;
      /** A key for this creation: the same key again returns the task it made. */
      clientTaskId?: string;
    },
    /** The most open tasks the author may have at once, counted over every Bot. */
    limits?: { maxOpenForAgent?: number },
  ): Promise<BotTask> {
    const title = titleOrThrow(input.title);
    const description = textOrThrow(input.description ?? "", "description", { required: false });
    return this.mutate((file) => {
      if (input.clientTaskId) {
        const made = file.tasks.find(
          (task) =>
            task.clientTaskId === input.clientTaskId &&
            task.botId === input.botId &&
            task.createdBy.kind === input.createdBy.kind,
        );
        // The same key is the same request, whatever its text says now.
        if (made) return toBotTask(made);
      }
      if (input.createdBy.kind === "agent" && limits?.maxOpenForAgent !== undefined) {
        const agentId = input.createdBy.agentId;
        const open = file.tasks.filter(
          (task) =>
            task.createdBy.kind === "agent" &&
            task.createdBy.agentId === agentId &&
            OPEN.has(task.status),
        ).length;
        if (open >= limits.maxOpenForAgent) {
          throw new BotTaskError(
            `You already have ${open} open Bot tasks (the limit is ${limits.maxOpenForAgent}). Wait for results or cancel one before giving another.`,
          );
        }
      }
      const number = Object.hasOwn(file.counters, input.botId) ? file.counters[input.botId]! : 1;
      file.counters[input.botId] = number + 1;
      const now = this.now();
      const task: StoredBotTask = {
        id: this.newId(),
        botId: input.botId,
        number,
        title,
        description,
        createdBy: input.createdBy,
        status: "queued",
        question: null,
        waitingReason: null,
        result: null,
        error: null,
        replies: [],
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        repliesAtQuestion: 0,
        run: null,
        resultDelivery: null,
        ...(input.clientTaskId ? { clientTaskId: input.clientTaskId } : {}),
      };
      file.tasks.push(task);
      return toBotTask(task);
    });
  }

  async edit(id: string, changes: { title?: string; description?: string }): Promise<BotTask> {
    const title = changes.title === undefined ? undefined : titleOrThrow(changes.title);
    const description =
      changes.description === undefined
        ? undefined
        : textOrThrow(changes.description, "description", { required: false });
    if (title === undefined && description === undefined) {
      throw new BotTaskError("Nothing to change");
    }
    return this.mutate((file) => {
      const task = find(file, id);
      if (task.status === "running" || task.status === "done") {
        throw new BotTaskError(
          task.status === "running"
            ? "The Bot is working on this task; cancel it first to change it"
            : "A finished task cannot be changed",
        );
      }
      const changed =
        (title !== undefined && title !== task.title) ||
        (description !== undefined && description !== task.description);
      if (title !== undefined) task.title = title;
      if (description !== undefined) task.description = description;
      if (changed && (task.question !== null || task.replies.length > 0)) {
        // An answer is a yes to the text the user read; it does not carry over to a new one.
        task.repliesAtQuestion = task.replies.length;
        task.questionStale = true;
      }
      if (changed && task.status === "waiting_user") {
        // The question was asked about the old text. It is void: the task runs again, first, and
        // the Bot asks again if it needs to. An answer sent for the old question is refused.
        task.status = "queued";
        task.questionId = null;
        task.waitingReason = null;
        moveToHeadOfQueue(file, task);
      }
      task.updatedAt = this.now();
      return toBotTask(task);
    });
  }

  /**
   * The user cancels any task; an agent cancels only a task it gave. The agent that gave a task
   * is told when the user cancels it, and is not told about its own cancel.
   */
  async cancel(id: string, by: BotTaskCanceller = { kind: "user" }): Promise<BotTask> {
    return (await this.cancelDetailed(id, by)).task;
  }

  /** Like `cancel`, and says what the task was at the moment it was cancelled. */
  cancelDetailed(
    id: string,
    by: BotTaskCanceller = { kind: "user" },
  ): Promise<{ task: BotTask; previous: StoredBotTask }> {
    return this.mutate((file) => {
      const task = find(file, id);
      if (
        by.kind === "creator" &&
        !(task.createdBy.kind === "agent" && task.createdBy.agentId === by.agentId)
      ) {
        throw new BotTaskError(`No task ${id} of yours`);
      }
      if (FINISHED.has(task.status)) throw new BotTaskError("The task is already finished");
      const previous = structuredClone(task);
      task.status = "cancelled";
      task.finishedAt = this.now();
      task.run = null;
      task.updatedAt = this.now();
      if (by.kind === "user") markResultPending(task, "cancelled", null);
      return { task: toBotTask(task), previous };
    });
  }

  /** Puts a queued task in front of the other queued tasks of its Bot. */
  makeFirst(id: string): Promise<BotTask> {
    return this.mutate((file) => {
      const task = find(file, id);
      if (task.status !== "queued") throw new BotTaskError("Only a queued task can go first");
      moveToHeadOfQueue(file, task);
      task.updatedAt = this.now();
      return toBotTask(task);
    });
  }

  /** Puts a finished or cancelled task at the end of its Bot's queue to run again. */
  requeue(id: string): Promise<BotTask> {
    return this.mutate((file) => {
      const task = find(file, id);
      if (task.status !== "done" && task.status !== "failed" && task.status !== "cancelled") {
        throw new BotTaskError("Only a finished or cancelled task can be run again");
      }
      task.status = "queued";
      task.result = null;
      task.error = null;
      task.waitingReason = null;
      task.run = null;
      task.rerunFrom = task.replies.length;
      task.updatedAt = this.now();
      file.tasks.splice(file.tasks.indexOf(task), 1);
      file.tasks.push(task);
      return toBotTask(task);
    });
  }

  /**
   * The user's answer to a waiting task: it goes to the front of the queue. `replyId` is the
   * client's own, so sending it again changes nothing, whatever the task did meanwhile.
   */
  async reply(
    id: string,
    replyId: string,
    text: string,
    /** The question the user read. A different one now waiting refuses the answer. */
    questionId?: string,
  ): Promise<BotTask> {
    const answer = textOrThrow(text, "answer", { required: true });
    if (replyId.length === 0) throw new BotTaskError("The answer needs an id");
    return this.mutate((file) => {
      const task = find(file, id);
      if (task.replies.some((existing) => existing.id === replyId)) return toBotTask(task);
      // An answer to a question that is gone (replaced, or voided by an edit) is refused as that,
      // whatever the task does now.
      if (questionId !== undefined && questionId !== (task.questionId ?? null)) {
        throw new BotTaskError(
          "The task asks something else now. Read the new question first.",
          BOT_TASK_QUESTION_CHANGED,
        );
      }
      if (task.status !== "waiting_user") {
        throw new BotTaskError("The task is not waiting for an answer");
      }
      const now = this.now();
      task.replies.push({ id: replyId, text: answer, at: now });
      task.status = "queued";
      task.updatedAt = now;
      moveToHeadOfQueue(file, task);
      return toBotTask(task);
    });
  }

  /** The Bot is gone: its unfinished tasks end. Returns how many. */
  cancelOpenForBot(botId: string): Promise<number> {
    return this.mutate((file) => {
      let count = 0;
      for (const task of file.tasks) {
        if (task.botId !== botId || FINISHED.has(task.status)) continue;
        task.status = "cancelled";
        task.finishedAt = this.now();
        task.run = null;
        task.updatedAt = this.now();
        markResultPending(task, "bot_removed", null);
        count += 1;
      }
      return count;
    });
  }

  // The daemon's side: returning results to the agents that gave tasks.

  /** Tasks whose result still has to reach the agent that gave them. */
  pendingResults(): Promise<StoredBotTask[]> {
    return this.readOnly((file) => file.tasks.filter(hasPendingResult));
  }

  /** The tasks an agent gave, newest last, in queue order. */
  listGivenBy(agentId: string): Promise<BotTask[]> {
    return this.readOnly((file) =>
      file.tasks
        .filter((task) => task.createdBy.kind === "agent" && task.createdBy.agentId === agentId)
        .map(toBotTask),
    );
  }

  /**
   * The result of this attempt reached its agent, or the agent is gone (`recipient_closed`).
   * A result of another attempt, or one already settled, is left as it is.
   */
  settleResult(
    id: string,
    attempt: number,
    state: "delivered" | "recipient_closed",
  ): Promise<boolean> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task) return false;
      if (task.resultDelivery?.attempt === attempt && task.resultDelivery.state === "pending") {
        task.resultDelivery = { ...task.resultDelivery, state };
        return true;
      }
      const earlier = task.earlierResults?.find(
        (candidate) => candidate.attempt === attempt && candidate.state === "pending",
      );
      if (!earlier) return false;
      earlier.state = state;
      return true;
    });
  }

  // The daemon's side: handing a task to the Bot and keeping the queue moving.

  /**
   * The Bot's next task, now `running`. Returns null when the Bot has a running task already or
   * nothing is queued. This is where a Bot gets its one task at a time.
   */
  claimNext(botId: string, agentId: string): Promise<StoredBotTask | null> {
    return this.mutate((file) => {
      if (file.tasks.some((task) => task.botId === botId && task.status === "running")) return null;
      const task = file.tasks.find(
        (candidate) => candidate.botId === botId && candidate.status === "queued",
      );
      if (!task) return null;
      task.status = "running";
      task.attempts += 1;
      task.run = { agentId, delivered: false, nudged: false };
      task.updatedAt = this.now();
      return { ...task };
    });
  }

  /** A running task goes back to the front of its queue: its agent is gone or it was not sent. */
  release(id: string, expected?: { attempts: number }): Promise<void> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task || task.status !== "running") return;
      if (expected && task.attempts !== expected.attempts) return;
      task.status = "queued";
      task.run = null;
      task.updatedAt = this.now();
      moveToHeadOfQueue(file, task);
    });
  }

  /**
   * The reminder was taken back before the agent took it: the task goes back to "delivered, no
   * reminder sent", so one reminder can be sent again. The task itself is not handed over again.
   */
  reopenNudge(id: string, expected: { attempts: number }): Promise<boolean> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task || task.status !== "running" || !task.run) return false;
      if (task.attempts !== expected.attempts || !task.run.nudged || task.run.delivered) {
        return false;
      }
      task.run = { ...task.run, nudged: false, delivered: true };
      task.updatedAt = this.now();
      return true;
    });
  }

  /** The message in flight for a running task reached its agent. A stale `attempts` is ignored. */
  markDelivered(id: string, expected: { attempts: number; nudge: boolean }): Promise<boolean> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task || task.status !== "running" || !task.run) return false;
      if (task.attempts !== expected.attempts || task.run.nudged !== expected.nudge) return false;
      if (task.run.delivered) return false;
      task.run.delivered = true;
      task.updatedAt = this.now();
      return true;
    });
  }

  /** Records the one reminder about to be sent; the next message in flight is that reminder. */
  markNudged(id: string, expected: { attempts: number }): Promise<boolean> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task || task.status !== "running" || !task.run) return false;
      if (task.attempts !== expected.attempts || task.run.nudged) return false;
      task.run = { ...task.run, nudged: true, delivered: false };
      task.updatedAt = this.now();
      return true;
    });
  }

  /**
   * What the Bot may say about its own running task: wait for the user, done, or failed. A Bot
   * can only reach this for a task of its own that is running; it has no way to write an answer.
   */
  async report(
    botId: string,
    id: string,
    report: BotTaskReport,
    from?: { agentId: string; attempt?: number },
  ): Promise<BotTask> {
    const text =
      report.status === "done"
        ? textOrThrow(report.text ?? "", "result", { required: false })
        : textOrThrow(report.text, report.status === "waiting_user" ? "question" : "error", {
            required: true,
          });
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id && candidate.botId === botId);
      if (!task) throw new BotTaskError(`This Bot has no task ${id}`);
      if (task.status !== "running") {
        throw new BotTaskError(`Task #${task.number} is ${task.status}, not running`);
      }
      // A report from an agent or an attempt that is over (the task was cancelled and run again,
      // or moved to another agent) must not end the attempt that runs now.
      if (from && task.run && task.run.agentId !== from.agentId) {
        throw new BotTaskError(`Task #${task.number} was given to another agent`);
      }
      if (from && from.attempt === undefined) {
        // A report that does not say which attempt it is for could belong to one that is over.
        // Neither refusal names the current attempt: a late report would copy it and end that one.
        throw new BotTaskError(
          `Say which attempt you are reporting for: pass the attempt number of the task message you worked from.`,
        );
      }
      if (from?.attempt !== undefined && from.attempt !== task.attempts) {
        throw new BotTaskError(
          `Attempt ${from.attempt} of task #${task.number} is over, so this report was not recorded. If you got a newer task message about it, do the work in that message and report with its attempt number.`,
        );
      }
      settleRunning(task, report.status, text, this.now(), undefined, this.newId());
      return toBotTask(task);
    });
  }

  /** The daemon ends a running task itself (the Bot stopped or its turn failed). */
  settle(
    id: string,
    expected: { attempts: number },
    outcome: { status: "waiting_user"; reason: string } | { status: "failed"; text: string },
  ): Promise<boolean> {
    return this.mutate((file) => {
      const task = file.tasks.find((candidate) => candidate.id === id);
      if (!task || task.status !== "running" || task.attempts !== expected.attempts) return false;
      if (outcome.status === "waiting_user") {
        settleRunning(task, "waiting_user", "", this.now(), outcome.reason, this.newId());
      } else {
        settleRunning(task, "failed", outcome.text, this.now());
      }
      return true;
    });
  }
}

/** Each Bot's tasks as one string, in queue order, to see which Bots a change touched. */
function tasksByBot(file: TasksFile): Map<string, string> {
  const byBot = new Map<string, StoredBotTask[]>();
  for (const task of file.tasks) byBot.set(task.botId, [...(byBot.get(task.botId) ?? []), task]);
  return new Map([...byBot].map(([botId, tasks]) => [botId, JSON.stringify(tasks)]));
}

function find(file: TasksFile, id: string): StoredBotTask {
  const task = file.tasks.find((candidate) => candidate.id === id);
  if (!task) throw new BotTaskError(`No task ${id}`);
  return task;
}

function settleRunning(
  task: StoredBotTask,
  status: "waiting_user" | "done" | "failed",
  text: string,
  now: string,
  /** Set when the daemon parks the task: the Bot said nothing, so there is no question. */
  reason?: string,
  /** What names this wait: a new question each time the task goes to `waiting_user`. */
  questionId?: string,
): void {
  task.status = status;
  task.run = null;
  task.updatedAt = now;
  if (status !== "waiting_user") task.finishedAt = now;
  task.waitingReason = reason ?? null;
  if (status === "waiting_user") {
    task.question = reason ? null : text;
    task.questionId = questionId ?? null;
    task.questionStale = false;
    task.repliesAtQuestion = task.replies.length;
  } else if (status === "done") {
    task.result = text.length > 0 ? text : null;
    markResultPending(task, "done", task.result);
  } else {
    task.error = text;
    markResultPending(task, "failed", text);
  }
}

/** Puts a task before the first queued task of its Bot. */
function moveToHeadOfQueue(file: TasksFile, task: StoredBotTask): void {
  const others = file.tasks.filter((candidate) => candidate !== task);
  const head = others.findIndex(
    (candidate) => candidate.botId === task.botId && candidate.status === "queued",
  );
  const rest = head < 0 ? others.length : head;
  file.tasks.splice(0, file.tasks.length, ...others.slice(0, rest), task, ...others.slice(rest));
}

/** A result of the task, of this attempt or an earlier one, has not reached its agent. */
export function hasPendingResult(task: StoredBotTask): boolean {
  return (
    task.resultDelivery?.state === "pending" ||
    (task.earlierResults ?? []).some((result) => result.state === "pending")
  );
}

function pruneFinished(file: TasksFile, botId: string, max: number): void {
  // A result still on its way to the Main that gave the task is kept until it has arrived.
  const finished = file.tasks.filter(
    (task) => task.botId === botId && FINISHED.has(task.status) && !hasPendingResult(task),
  );
  const excess = finished.length - max;
  if (excess <= 0) return;
  // The oldest to have ended go first, not the first in the queue: a task the user just cancelled
  // is the newest of the finished ones whatever its place in the queue.
  const byEnd = [...finished].sort((a, b) =>
    (a.finishedAt ?? a.updatedAt).localeCompare(b.finishedAt ?? b.updatedAt),
  );
  const drop = new Set(byEnd.slice(0, excess));
  file.tasks.splice(0, file.tasks.length, ...file.tasks.filter((task) => !drop.has(task)));
}
