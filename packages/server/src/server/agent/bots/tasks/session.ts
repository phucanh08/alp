import type { SessionInboundMessage, SessionOutboundMessage } from "@alp/protocol/messages";
import type { BotTask } from "@alp/protocol/bot-tasks";
import type { Logger } from "pino";

import type { BotDelegation } from "./delegation.js";
import type { BotTaskService } from "./service.js";
import { BotTaskError } from "./store.js";

type Inbound<T extends SessionInboundMessage["type"]> = Extract<SessionInboundMessage, { type: T }>;

export interface BotTasksSessionHost {
  emit(message: SessionOutboundMessage): void;
}

type TaskResponseType =
  | "bot.task.create.response"
  | "bot.task.update.response"
  | "bot.task.cancel.response"
  | "bot.task.move.response"
  | "bot.task.requeue.response"
  | "bot.task.reply.response";

/**
 * RPC surface for Bot tasks. Only a client reaches it: the user adds, edits, cancels, reorders,
 * retries and answers here, and an answer exists only because a client sent one. A Bot has its
 * own tools (`report_bot_task`), which cannot do any of this. Reading needs `workspace.read`;
 * every change needs `workspace.write`, the permission to send an agent a prompt, because a
 * task is a prompt the daemon sends to the Bot ([docs/bot-tasks.md]).
 */
export class BotTasksSession {
  private unsubscribe: (() => void) | null = null;
  /**
   * What this session sends about tasks, one at a time and in the order it read the store, so a
   * list answered after an update is never older than it.
   */
  private emitting: Promise<void> = Promise.resolve();
  /** Which run of observing a push belongs to; a push of an earlier run says nothing any more. */
  private epoch = 0;

  constructor(
    private readonly options: {
      host: BotTasksSessionHost;
      /** Absent on a daemon without Bot tasks; every request is then ignored. */
      service: BotTaskService | undefined;
      /** Applies the Main-to-Bot rules to a request that names a calling agent. */
      delegation?: BotDelegation | undefined;
      logger: Logger;
    },
  ) {}

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    const service = this.options.service;
    if (!service) return undefined;
    switch (msg.type) {
      case "bot.tasks.list.request":
        return this.handleList(msg, service);
      case "bot.task.create.request":
        return this.respond(msg.requestId, "bot.task.create.response", () =>
          // An agent that runs the CLI names itself: it gives the task as a Main, under the Main's
          // rules, and the task says so. Anyone else adds it as the user.
          msg.callerAgentId === undefined
            ? service.create({
                botId: msg.botId,
                title: msg.title,
                description: msg.description,
                createdBy: { kind: "user" },
                ...(msg.clientTaskId ? { clientTaskId: msg.clientTaskId } : {}),
              })
            : this.requireDelegation().give(msg.callerAgentId, {
                botId: msg.botId,
                title: msg.title,
                description: msg.description,
              }),
        );
      case "bot.task.update.request":
        return this.respond(msg.requestId, "bot.task.update.response", () =>
          service.update(msg.id, { title: msg.title, description: msg.description }),
        );
      case "bot.task.cancel.request":
        return this.respond(msg.requestId, "bot.task.cancel.response", () =>
          msg.callerAgentId === undefined
            ? service.cancel(msg.id)
            : this.requireDelegation().cancel(msg.callerAgentId, msg.id),
        );
      case "bot.task.move.request":
        return this.respond(msg.requestId, "bot.task.move.response", () =>
          service.makeFirst(msg.id),
        );
      case "bot.task.requeue.request":
        return this.respond(msg.requestId, "bot.task.requeue.response", () =>
          service.requeue(msg.id),
        );
      case "bot.task.reply.request":
        return this.respond(msg.requestId, "bot.task.reply.response", () =>
          service.reply(msg.id, msg.replyId, msg.text, msg.questionId),
        );
      default:
        return undefined;
    }
  }

  private requireDelegation(): BotDelegation {
    if (!this.options.delegation) throw new Error("This daemon does not keep Bot tasks");
    return this.options.delegation;
  }

  /**
   * Starts or stops pushing `bot.tasks.update`. The session calls it whenever the sources that ask
   * for the event change, so the store is listened to only while someone wants it. A client that
   * lists tasks without subscribing gets no updates.
   */
  observe(wanted: boolean): void {
    const service = this.options.service;
    if (!service) return;
    if (!wanted) {
      this.dispose();
      return;
    }
    if (this.unsubscribe) return;
    this.epoch += 1;
    const epoch = this.epoch;
    // A task changes, or what keeps a Bot's queue from moving does (`queues[].blocked`).
    const stops = [
      service.store.onChange((botIds) => {
        void this.inOrder(() => this.push(service, botIds, epoch));
      }),
      service.onBlockedChange((botId) => {
        void this.inOrder(() => this.push(service, [botId], epoch));
      }),
    ];
    this.unsubscribe = () => {
      for (const stop of stops) stop();
    };
  }

  /** Stops pushing updates. Called when nobody asks for them and when the session ends. */
  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    // Pushes already waiting must not reach a source that subscribes later.
    this.epoch += 1;
  }

  private inOrder(run: () => Promise<void>): Promise<void> {
    const next = this.emitting.then(run);
    this.emitting = next.catch(() => undefined);
    return next;
  }

  private async handleList(
    msg: Inbound<"bot.tasks.list.request">,
    service: BotTaskService,
  ): Promise<void> {
    try {
      await this.inOrder(async () => {
        const { tasks, queues } = await service.list(msg.botId);
        this.options.host.emit({
          type: "bot.tasks.list.response",
          payload: { requestId: msg.requestId, tasks, queues, error: null },
        });
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.tasks.list.response",
        payload: {
          requestId: msg.requestId,
          tasks: [],
          queues: [],
          error: error instanceof Error ? error.message : "Failed to list tasks",
        },
      });
    }
  }

  private async push(service: BotTaskService, botIds: string[], epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    try {
      const { tasks, queues } = await service.snapshot(botIds);
      if (epoch !== this.epoch) return;
      this.options.host.emit({ type: "bot.tasks.update", payload: { tasks, queues } });
    } catch (error) {
      this.options.logger.warn({ err: error }, "Could not push Bot task changes");
    }
  }

  private async respond(
    requestId: string,
    type: TaskResponseType,
    run: () => Promise<BotTask>,
  ): Promise<void> {
    try {
      const task = await run();
      this.options.host.emit({ type, payload: { requestId, task, error: null } });
    } catch (error) {
      this.options.host.emit({
        type,
        payload: {
          requestId,
          task: null,
          error: error instanceof Error ? error.message : "The task request failed",
          ...(error instanceof BotTaskError && error.code ? { errorCode: error.code } : {}),
        },
      });
    }
  }
}
