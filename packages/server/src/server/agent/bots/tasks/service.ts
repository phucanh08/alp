import type { BotTask, BotTaskCreator, BotTaskQueue } from "@alp/protocol/bot-tasks";
import type { Logger } from "pino";

import type { BotTaskDispatcher } from "./dispatcher.js";
import { nudgeMessageId, taskMessageId } from "./messages.js";
import {
  BotTaskError,
  type BotTaskCanceller,
  type BotTaskReport,
  type BotTaskStore,
  type StoredBotTask,
} from "./store.js";

export interface BotTaskServiceDependencies {
  store: BotTaskStore;
  dispatcher: Pick<
    BotTaskDispatcher,
    "poke" | "stopWork" | "blockedOf" | "onBlockedChange" | "messageTakenBack"
  >;
  runtime: {
    withdraw(agentId: string, messageId: string): Promise<unknown>;
  };
  /** Whether a Bot with this id exists. */
  hasBot: (botId: string) => Promise<boolean>;
  /**
   * The Bot profile file exists and can be read. Without it (deleted, or never written) the
   * registry lists only the default Bot, which says nothing about the others being removed.
   */
  profilesSaved: () => Promise<boolean>;
  logger: Logger;
}

/** The message in flight for a running task: the task itself, or its one reminder. */
const messageIdOf = (task: StoredBotTask): string =>
  task.run?.nudged ? nudgeMessageId(task) : taskMessageId(task);

/**
 * The rules around Bot tasks that need more than the store: the Bot must exist, the queue's state
 * is read from the agents, and cancelling a task takes its message back. Everything a client or
 * a Bot does to a task goes through here.
 */
export class BotTaskService {
  constructor(private readonly deps: BotTaskServiceDependencies) {}

  /** Calls `listener` when what keeps a Bot's queue from moving changes. */
  onBlockedChange(listener: (botId: string) => void): () => void {
    return this.deps.dispatcher.onBlockedChange(listener);
  }

  get store(): BotTaskStore {
    return this.deps.store;
  }

  /** The tasks of one Bot (or every Bot) in queue order, and whether each Bot's queue can move. */
  async list(botId?: string): Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }> {
    const tasks = await this.deps.store.list(botId);
    return { tasks, queues: await this.queuesFor(tasks, botId) };
  }

  /** The tasks and queue state of the given Bots, for an update after a change. */
  async snapshot(botIds: readonly string[]): Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }> {
    const tasks = (await Promise.all(botIds.map((botId) => this.deps.store.list(botId)))).flat();
    const queues = await Promise.all(botIds.map((botId) => this.queueOf(botId)));
    return { tasks, queues };
  }

  /** Why a Bot's queue cannot move (null when nothing blocks it or nothing waits). */
  blockedOf(botId: string): Promise<string | null> {
    return this.deps.dispatcher.blockedOf(botId);
  }

  private async queueOf(botId: string): Promise<BotTaskQueue> {
    return { botId, blocked: await this.deps.dispatcher.blockedOf(botId) };
  }

  private async queuesFor(tasks: readonly BotTask[], botId?: string): Promise<BotTaskQueue[]> {
    const ids = new Set(tasks.map((task) => task.botId));
    if (botId !== undefined) ids.add(botId);
    return Promise.all([...ids].map((id) => this.queueOf(id)));
  }

  async create(
    input: {
      botId: string;
      title: string;
      description?: string;
      createdBy: BotTaskCreator;
      clientTaskId?: string;
    },
    limits?: { maxOpenForAgent?: number },
  ): Promise<BotTask> {
    if (!(await this.deps.hasBot(input.botId))) {
      throw new BotTaskError(`No Bot with id "${input.botId}"`);
    }
    return this.deps.store.create(input, limits);
  }

  /** A task of a Bot that is gone cannot be changed: it stays as the record it became. */
  private async requireBot(id: string): Promise<void> {
    const task = await this.deps.store.get(id);
    if (task && !(await this.deps.hasBot(task.botId))) {
      throw new BotTaskError(`Bot "${task.botId}" no longer exists`);
    }
  }

  async update(id: string, changes: { title?: string; description?: string }): Promise<BotTask> {
    await this.requireBot(id);
    return this.deps.store.edit(id, changes);
  }

  /**
   * Cancels the task. A message the Bot has not taken yet is taken back. A task the Bot is
   * working on is stopped: its turn is interrupted, and a Bot waiting for its workers is told to
   * stop them. The user's own chat turn is not touched.
   */
  async cancel(id: string, by: BotTaskCanceller = { kind: "user" }): Promise<BotTask> {
    const before = await this.deps.store.getStored(id);
    // Before anything is stopped: an agent that does not own the task changes nothing.
    if (
      by.kind === "creator" &&
      before &&
      !(before.createdBy.kind === "agent" && before.createdBy.agentId === by.agentId)
    ) {
      throw new BotTaskError(`No task ${id} of yours`);
    }
    // Before the store ends the task, so the next task cannot be claimed while the turn is stopped.
    if (before?.status === "running") {
      await this.deps.dispatcher.stopWork(before, by).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, taskId: id }, "Could not stop a cancelled task's work");
      });
    }
    const { task, previous } = await this.deps.store.cancelDetailed(id, by);
    // The dispatcher may have claimed the task between the read above and the cancel: what it
    // sent (or is about to send) is then known only from what the store held at the cancel.
    const raced = previous.status === "running" && before?.status !== "running";
    const sent = raced ? previous : before;
    let takenBack = false;
    if (sent?.status === "running" && sent.run && !sent.run.delivered) {
      const messageId = messageIdOf(sent);
      takenBack =
        (await this.deps.runtime.withdraw(sent.run.agentId, messageId).catch((error: unknown) => {
          this.deps.logger.warn({ err: error, taskId: id }, "Could not take back a cancelled task");
          return false;
        })) === true;
    }
    if (takenBack && sent?.run)
      this.deps.dispatcher.messageTakenBack(sent.run.agentId, messageIdOf(sent));
    // A message that was taken back never reached the Bot: it has nothing to be told to stop.
    if (raced && !takenBack) {
      await this.deps.dispatcher.stopWork(previous, by).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, taskId: id }, "Could not stop a cancelled task's work");
      });
    }
    return task;
  }

  async makeFirst(id: string): Promise<BotTask> {
    await this.requireBot(id);
    return this.deps.store.makeFirst(id);
  }

  async requeue(id: string): Promise<BotTask> {
    await this.requireBot(id);
    return this.deps.store.requeue(id);
  }

  async reply(id: string, replyId: string, text: string, questionId?: string): Promise<BotTask> {
    await this.requireBot(id);
    return this.deps.store.reply(id, replyId, text, questionId);
  }

  /** A Bot's report on its own running task. */
  report(
    botId: string,
    id: string,
    report: BotTaskReport,
    from?: { agentId: string; attempt?: number },
  ): Promise<BotTask> {
    return this.deps.store.report(botId, id, report, from);
  }

  /** The Bot is removed: its unfinished tasks are cancelled. */
  cancelOpenForBot(botId: string): Promise<number> {
    return this.deps.store.cancelOpenForBot(botId);
  }

  /**
   * At startup: the tasks of a Bot whose profile is gone (the daemon stopped in the middle of
   * removing it, or a write failed) end as if the Bot had just been removed, and the Main that gave
   * them is told. A registry that cannot be read says nothing about any Bot, so then nothing is
   * touched, and neither is the work of a Bot when the profile file is missing: that is a deleted
   * file as much as a removed Bot, so the daemon only says so in its log.
   */
  async cancelTasksOfRemovedBots(): Promise<string[]> {
    const removed: string[] = [];
    const botIds = await this.deps.store.botsWithUnfinishedTasks();
    if (botIds.length === 0) return removed;
    if (!(await this.deps.profilesSaved().catch(() => false))) {
      const unknown: string[] = [];
      for (const botId of botIds) {
        if (!(await this.deps.hasBot(botId).catch(() => true))) unknown.push(botId);
      }
      if (unknown.length > 0) {
        this.deps.logger.warn(
          { botIds: unknown },
          "Bot tasks wait for Bots that have no profile, and the profile file is missing or unreadable; nothing was cancelled",
        );
      }
      return removed;
    }
    for (const botId of botIds) {
      let exists: boolean;
      try {
        exists = await this.deps.hasBot(botId);
      } catch (error) {
        this.deps.logger.warn({ err: error, botId }, "could not tell whether a Bot still exists");
        continue;
      }
      if (exists) continue;
      await this.deps.store.cancelOpenForBot(botId);
      removed.push(botId);
    }
    return removed;
  }
}
