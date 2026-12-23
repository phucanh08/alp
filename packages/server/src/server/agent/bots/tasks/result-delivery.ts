import type { Logger } from "pino";

import type { AgentStorage } from "../../agent-storage.js";
import type { AgentMessageDelivery } from "../../agent-messages/index.js";
import type { MessageReceipts } from "../../../message-receipts/index.js";
import { fingerprintRequest } from "../../../message-receipts/index.js";

import { parseResultMessageId, resultMessageId, buildResultMessage } from "./messages.js";
import type { BotTaskResultDelivery, BotTaskStore, StoredBotTask } from "./store.js";

/** What the notifier needs from the daemon. Tests give it fakes. */
export interface BotTaskResultRuntime {
  /** Whether the agent that gave a task can still be told: it is live, archived or gone. */
  recipientStatus(agentId: string): Promise<"active" | "archived" | "deleted">;
  /**
   * Puts the message in the agent's durable queue behind the turn that runs, without cutting it
   * short and without unarchiving the agent. Idempotent per `messageId`: "already_delivered" says
   * an earlier process delivered it.
   */
  send(message: {
    agentId: string;
    messageId: string;
    taskId: string;
    title: string;
    text: string;
  }): Promise<"sent" | "already_delivered">;
}

/** The results of a task still to be sent, oldest attempt first. */
function pendingDeliveries(task: StoredBotTask): BotTaskResultDelivery[] {
  return [...(task.earlierResults ?? []), ...(task.resultDelivery ? [task.resultDelivery] : [])]
    .filter((delivery) => delivery.state === "pending")
    .sort((a, b) => a.attempt - b.attempt);
}

export interface BotTaskResultNotifierOptions {
  store: BotTaskStore;
  runtime: BotTaskResultRuntime;
  logger: Logger;
  /** The name of a Bot for the message; falls back to its id. */
  botName?: (botId: string) => Promise<string | null>;
  /** Runs `callback` after `delayMs` and returns a function that cancels it. */
  schedule: (delayMs: number, callback: () => void) => () => void;
  /** How long to wait before sending again after a send failed. */
  retryMs?: number;
}

const DEFAULT_RETRY_MS = 5000;

/**
 * Brings the result of a task back to the agent that gave it, once. A task whose Bot ended it
 * (done, failed), whose Bot was removed, or that the user cancelled keeps `resultDelivery:
 * pending` in the store. This class sends one message per attempt, `bot-task-result:<id>:<attempt>`,
 * and settles the record when the message reaches the agent (`delivered`) or the agent is archived
 * or deleted first (`recipient_closed`). It holds nothing a restart cannot rebuild from the store
 * and the message receipts.
 *
 * What "once" rests on: the message id goes through `MessageReceipts.accept`, whose receipt is
 * written when the agent takes the message, and the store is marked after that receipt. A restart
 * between the two finds the receipt and marks the task without sending again. A crash after the
 * agent's provider took the prompt and before the receipt is the message queue's own window; the
 * queue reads the agent's history to tell which interrupted dispatches arrived
 * ([docs/bot-tasks.md#results-go-back-to-the-main]).
 */
export class BotTaskResultNotifier {
  /** Messages this process sent (or found delivered), so a pass does not send them twice. */
  private readonly sent = new Set<string>();
  private readonly timers = new Map<string, () => void>();
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: BotTaskResultNotifierOptions) {}

  /** Startup: sends what was pending when the last process stopped. */
  async start(): Promise<void> {
    try {
      await this.reconcile();
    } catch (error) {
      this.options.logger.error({ err: error }, "Bot task results could not start");
    }
  }

  close(): void {
    this.closed = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  /** Something may have changed (a task ended, an agent was archived); look again. */
  poke(): void {
    if (this.closed) return;
    this.reconcile().catch((error: unknown) => {
      this.options.logger.error({ err: error }, "Bot task result delivery failed");
    });
  }

  /** A message reached its agent. Only result messages matter here. */
  async delivered(_agentId: string, messageId: string): Promise<void> {
    const parsed = parseResultMessageId(messageId);
    if (!parsed) return;
    const key = `${parsed.taskId}:${parsed.attempt}`;
    try {
      await this.options.store.settleResult(parsed.taskId, parsed.attempt, "delivered");
    } catch (error) {
      // The store does not have it: forget that it was sent, so the next pass looks again (the
      // queue's receipt keeps a second send from being a second message), and book that pass.
      this.sent.delete(key);
      this.wakeIn(`retry:${key}`, this.options.retryMs ?? DEFAULT_RETRY_MS);
      throw error;
    }
    this.sent.delete(key);
  }

  /** One pass over every result still pending. Passes never overlap. */
  reconcile(): Promise<void> {
    const run = this.chain.then(() => this.pass());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async pass(): Promise<void> {
    if (this.closed) return;
    const pending = await this.options.store.pendingResults();
    // What is not pending any more needs no memory here: `sent` stays as small as the backlog.
    const live = new Set(
      pending.flatMap((task) =>
        pendingDeliveries(task).map((delivery) => `${task.id}:${delivery.attempt}`),
      ),
    );
    for (const key of this.sent) if (!live.has(key)) this.sent.delete(key);
    for (const task of pending) {
      // Oldest attempt first, and none after one that failed: the Main reads them in order.
      for (const delivery of pendingDeliveries(task)) {
        try {
          if (!(await this.deliver(task, delivery))) break;
        } catch (error) {
          this.options.logger.error({ err: error, taskId: task.id }, "Could not return a result");
          break;
        }
      }
    }
  }

  /** Returns false when this result is not settled and the ones after it must wait. */
  private async deliver(task: StoredBotTask, delivery: BotTaskResultDelivery): Promise<boolean> {
    if (task.createdBy.kind !== "agent") return true;
    const agentId = task.createdBy.agentId;

    // An archived Main is not unarchived for this, and a deleted one has nobody to tell.
    if ((await this.options.runtime.recipientStatus(agentId)) !== "active") {
      await this.options.store.settleResult(task.id, delivery.attempt, "recipient_closed");
      this.sent.delete(`${task.id}:${delivery.attempt}`);
      return true;
    }

    const key = `${task.id}:${delivery.attempt}`;
    // Sent and waiting for the queue to say it arrived: the next one may follow, in order.
    if (this.sent.has(key)) return true;
    try {
      const botName = (await this.options.botName?.(task.botId).catch(() => null)) ?? null;
      const result = await this.options.runtime.send({
        agentId,
        messageId: resultMessageId({ id: task.id, attempt: delivery.attempt }),
        taskId: task.id,
        title: `#${task.number} ${task.title}`,
        text: buildResultMessage(task, delivery, botName),
      });
      if (result === "already_delivered") {
        // Remembered only once the store has it: a failed write must be tried again.
        await this.options.store.settleResult(task.id, delivery.attempt, "delivered");
      } else {
        this.sent.add(key);
      }
      return true;
    } catch (error) {
      this.options.logger.warn({ err: error, taskId: task.id }, "Could not send a task result");
      this.wakeIn(`retry:${key}`, this.options.retryMs ?? DEFAULT_RETRY_MS);
      return false;
    }
  }

  private wakeIn(timerKey: string, delayMs: number): void {
    if (this.closed || this.timers.has(timerKey)) return;
    this.timers.set(
      timerKey,
      this.options.schedule(delayMs, () => {
        this.timers.delete(timerKey);
        this.poke();
      }),
    );
  }
}

export interface BotTaskResultRuntimeDependencies {
  agentStorage: Pick<AgentStorage, "get">;
  messages: () => Pick<AgentMessageDelivery, "enqueue">;
  receipts: () => Pick<MessageReceipts, "accept">;
}

/** The daemon's agents, queue and receipts as the notifier sees them. */
export function createBotTaskResultRuntime(
  deps: BotTaskResultRuntimeDependencies,
): BotTaskResultRuntime {
  return {
    async recipientStatus(agentId) {
      const record = await deps.agentStorage.get(agentId);
      if (!record) return "deleted";
      return record.archivedAt ? "archived" : "active";
    },

    async send({ agentId, messageId, taskId, title, text }) {
      const request = { kind: "bot-task-result", messageId };
      let admitted = false;
      await deps.receipts().accept({
        agentId,
        messageId,
        request,
        admit: async () => {
          admitted = true;
          // No `activeTurnBehavior`: the message queues behind the Main's turn and never cuts it
          // short. `unarchive: false`: a Main that was archived stays archived.
          await deps.messages().enqueue({
            recipientId: agentId,
            messageId,
            fingerprint: fingerprintRequest(request),
            source: { kind: "bot-task", taskId, title },
            text,
            unarchive: false,
          });
        },
      });
      return admitted ? "sent" : "already_delivered";
    },
  };
}
