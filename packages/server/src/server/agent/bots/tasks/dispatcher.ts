import { BOT_QUEUE_BLOCKED } from "@alp/protocol/bot-tasks";
import type { Logger } from "pino";

import type { BotAgentOpening } from "../agent-opener.js";
import {
  buildCancelMessage,
  buildNudgeMessage,
  cancelMessageId,
  buildTaskMessage,
  nudgeMessageId,
  parseTaskMessageId,
  taskMessageId,
} from "./messages.js";
import type { BotTaskStore, StoredBotTask } from "./store.js";

/** What the dispatcher needs from the daemon. Tests give it fakes. */
export interface BotTaskRuntime {
  /**
   * The agent a Bot's tasks go to: its oldest live agent without a parent (as the app picks it), or null. Archived
   * agents do not count, so after `/clear` the Bot has none until the next chat opens one.
   */
  findAgent(botId: string): Promise<string | null>;
  /**
   * Opens the agent of a Bot that has none, once: if the Bot has one by the time it looks, that
   * one is the answer. It makes the agent and sends nothing. A Bot that cannot be opened now
   * (no provider ready, a model that is gone) answers with the reason; a failure throws.
   */
  openAgent(botId: string): Promise<BotAgentOpening>;
  /**
   * True while the agent is not finished: a turn runs, a permission waits, a worker it awaits is
   * running, background work is counted, a wakeup is planned or a message is queued for it.
   */
  isBlocked(agentId: string): boolean;
  /** True while a turn of the agent runs. */
  isTurnRunning(agentId: string): boolean;
  /** True while the agent waits for workers or background work it started. */
  hasWaitingWork(agentId: string): boolean;
  /** Stops the turn that runs. */
  interrupt(agentId: string): Promise<void>;
  /**
   * Puts the message in the agent's durable queue behind the turn that runs, without cutting it
   * short. Idempotent per `messageId`: "already_delivered" says an earlier process delivered it.
   */
  send(message: {
    agentId: string;
    messageId: string;
    taskId: string;
    title: string;
    text: string;
  }): Promise<"sent" | "already_delivered">;
}

export type TurnOutcome =
  | { kind: "completed" }
  | { kind: "canceled" }
  | { kind: "failed"; error: string };

export interface BotTaskDispatcherOptions {
  store: BotTaskStore;
  runtime: BotTaskRuntime;
  logger: Logger;
  now: () => number;
  /** Runs `callback` after `delayMs` and returns a function that cancels it. */
  schedule: (delayMs: number, callback: () => void) => () => void;
  /** How long the Bot must stay unblocked after a turn before the daemon acts on it. */
  settleMs?: number;
  /** How long to wait before sending a message again after the send failed. */
  retryMs?: number;
  /** The first wait before opening a Bot's agent again; it doubles up to `openRetryMaxMs`. */
  openRetryMs?: number;
  openRetryMaxMs?: number;
}

const DEFAULT_SETTLE_MS = 3000;
const DEFAULT_RETRY_MS = 5000;
const DEFAULT_OPEN_RETRY_MS = 30_000;
const DEFAULT_OPEN_RETRY_MAX_MS = 5 * 60_000;

/** Why the last attempt to open a Bot's agent did not work, and when the next one may start. */
interface OpenBlock {
  reason: string;
  attempts: number;
  retryAt: number;
}

/**
 * Gives each Bot its tasks one at a time and keeps its queue from getting stuck. It reacts to
 * what happens to the agents; it holds no state a restart cannot rebuild from the store, the
 * agents and the message receipts.
 *
 * A task goes through: claimed (`running`, message sent) → delivered (the agent took the
 * message) → its turn ends. If the turn ends and the Bot is idle with the task still running,
 * the daemon reminds it once; after a second end the task waits for the user. A failed turn fails
 * the task. A Bot that is waiting for permission, for a worker or for background work has not
 * ended anything.
 */
export class BotTaskDispatcher {
  /** The latest turn end of an agent since its last delivered task message. */
  private readonly ended = new Map<string, TurnOutcome>();
  /** Messages this process sent (or found delivered), so a pass does not send them twice. */
  private readonly sent = new Set<string>();
  /**
   * Agents whose running turn the daemon is stopping for a cancelled task. The mark belongs to that
   * turn only: its end, of any kind, uses it up, and a turn that starts clears it.
   */
  private readonly ownInterrupts = new Set<string>();
  private readonly unblockedSince = new Map<string, number>();
  private readonly timers = new Map<string, () => void>();
  private readonly lastBlocked = new Map<string, string | null>();
  private readonly openBlocks = new Map<string, OpenBlock>();
  private readonly opening = new Set<string>();
  private readonly blockedListeners = new Set<(botId: string) => void>();
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: BotTaskDispatcherOptions) {}

  /** Calls `listener` when what keeps a Bot's queue from moving changes (`blockedOf`). */
  onBlockedChange(listener: (botId: string) => void): () => void {
    this.blockedListeners.add(listener);
    return () => this.blockedListeners.delete(listener);
  }

  /**
   * Startup: a delivered task's turn died with the last process, so it counts as ended. Then one
   * pass sends what was claimed but never delivered, and hands over what is next.
   */
  async start(): Promise<void> {
    try {
      for (const task of await this.options.store.running()) {
        if (task.run?.delivered) this.ended.set(task.run.agentId, { kind: "completed" });
      }
      await this.reconcile();
    } catch (error) {
      // A broken task file must not stop the daemon: no task runs until it is fixed.
      this.options.logger.error({ err: error }, "Bot tasks could not start");
    }
  }

  /**
   * Why a Bot's queue cannot move, as `queues[].blocked` says it: null when the Bot has an agent,
   * else the reason the last attempt to open one failed, `opening` while one is being made, and
   * `no_agent` when nothing has tried.
   */
  async blockedOf(botId: string): Promise<string | null> {
    if ((await this.options.runtime.findAgent(botId)) !== null) return null;
    return this.reasonWithoutAgent(botId);
  }

  private reasonWithoutAgent(botId: string): string {
    if (this.opening.has(botId)) return BOT_QUEUE_BLOCKED.opening;
    return this.openBlocks.get(botId)?.reason ?? BOT_QUEUE_BLOCKED.noAgent;
  }

  /**
   * Something that kept a Bot's agent from opening may have changed (a provider became ready, a
   * profile was edited): try again now instead of at the end of the wait. A create that failed
   * keeps its wait unless `retryFailures` says the change was made on purpose (a profile edit),
   * because nothing else told us it would work this time.
   */
  openConditionsChanged(options: { retryFailures?: boolean } = {}): void {
    let cleared = false;
    for (const [botId, block] of this.openBlocks) {
      if (block.reason === BOT_QUEUE_BLOCKED.openFailed && !options.retryFailures) continue;
      this.openBlocks.delete(botId);
      cleared = true;
    }
    if (cleared) this.poke();
  }

  close(): void {
    this.closed = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  /** Something may have changed; look again soon. */
  poke(): void {
    if (this.closed) return;
    this.reconcile().catch((error: unknown) => {
      this.options.logger.error({ err: error }, "Bot task dispatch failed");
    });
  }

  /** The agent's turn ended. */
  turnEnded(agentId: string, outcome: TurnOutcome): void {
    // The turn we stopped for a cancelled task says nothing about the next task, however it ended.
    if (this.ownInterrupts.delete(agentId)) {
      this.ended.delete(agentId);
      this.poke();
      return;
    }
    this.ended.set(agentId, outcome);
    this.poke();
  }

  /**
   * The user is cancelling a running task (call this before the store ends it). The turn of a
   * delivered task is stopped; a turn that is the user's own chat is left alone. A Bot that has
   * ended its turn and waits for workers it started for the task is told, once, to stop them: the
   * workers do not stop by themselves. Nothing is sent when there is nothing to stop.
   */
  async stopWork(task: StoredBotTask): Promise<void> {
    const run = task.run;
    if (task.status !== "running" || !run?.delivered) return;
    const agentId = run.agentId;
    const { runtime } = this.options;
    // An end already seen means the task's turn is over and what runs now is something else.
    if (!this.ended.has(agentId) && runtime.isTurnRunning(agentId)) {
      // `cancelAgentRun` returns once the stopped run settled, so the end of this turn reaches
      // `turnEnded` before the next task is claimed and its turn starts.
      this.ownInterrupts.add(agentId);
      try {
        await runtime.interrupt(agentId);
      } catch (error) {
        this.ownInterrupts.delete(agentId);
        this.options.logger.warn({ err: error, taskId: task.id }, "Could not stop a Bot's turn");
      }
    }
    if (runtime.hasWaitingWork(agentId)) {
      try {
        await runtime.send({
          agentId,
          messageId: cancelMessageId(task),
          taskId: task.id,
          title: `#${task.number} ${task.title}`,
          text: buildCancelMessage(task),
        });
      } catch (error) {
        this.options.logger.warn(
          { err: error, taskId: task.id },
          "Could not tell a Bot about a cancel",
        );
      }
    }
  }

  /** A turn started: an end seen before it belongs to an earlier turn. */
  turnStarted(agentId: string): void {
    // A new turn is not the one that was stopped; a mark left by an interrupt that stopped
    // nothing must not swallow this turn's own end.
    this.ownInterrupts.delete(agentId);
    this.ended.delete(agentId);
  }

  /** A message reached its agent. Only task messages matter here. */
  async delivered(_agentId: string, messageId: string): Promise<void> {
    const parsed = parseTaskMessageId(messageId);
    if (!parsed) return;
    await this.options.store.markDelivered(parsed.taskId, {
      attempts: parsed.attempts,
      nudge: parsed.nudge,
    });
    this.poke();
  }

  /** One pass over every Bot with work. Passes never overlap. */
  reconcile(): Promise<void> {
    const run = this.chain.then(() => this.pass());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async pass(): Promise<void> {
    if (this.closed) return;
    const running = await this.options.store.running();
    const bots = new Set([
      ...running.map((task) => task.botId),
      ...(await this.options.store.botsWithOpenWork()),
    ]);
    for (const botId of bots) {
      try {
        await this.reconcileBot(
          botId,
          running.find((task) => task.botId === botId),
        );
      } catch (error) {
        this.options.logger.error({ err: error, botId }, "Could not dispatch a Bot's task");
      }
    }
  }

  private async reconcileBot(botId: string, running: StoredBotTask | undefined): Promise<void> {
    let agentId = await this.options.runtime.findAgent(botId);

    if (running) {
      if (agentId !== null && running.run?.agentId === agentId) {
        this.openBlocks.delete(botId);
        this.noteBlocked(botId, null);
        await this.advance(running, agentId);
        return;
      }
      // Its agent is gone (archived, cleared) or was replaced: the work goes to the next one.
      await this.options.store.release(running.id, { attempts: running.attempts });
    }
    // A Bot with work and no agent gets one: nothing else would, and the user may not be looking.
    if (agentId === null && (await this.options.store.hasQueued(botId))) {
      agentId = await this.openAgent(botId);
    }
    if (agentId === null) {
      this.noteBlocked(botId, this.reasonWithoutAgent(botId));
      return;
    }
    this.openBlocks.delete(botId);
    this.noteBlocked(botId, null);

    const claimed = await this.options.store.claimNext(botId, agentId);
    if (claimed) await this.sendMessage(claimed, agentId, false);
  }

  /** The agent of a Bot that has none, or null with the reason kept for `blockedOf`. */
  private async openAgent(botId: string): Promise<string | null> {
    const waiting = this.openBlocks.get(botId);
    if (waiting && this.options.now() < waiting.retryAt) {
      this.wakeIn(`open:${botId}`, waiting.retryAt - this.options.now());
      return null;
    }
    this.opening.add(botId);
    let outcome: BotAgentOpening;
    try {
      outcome = await this.options.runtime.openAgent(botId);
    } catch (error) {
      this.options.logger.warn({ err: error, botId }, "Could not open a Bot's agent");
      outcome = { kind: "blocked", reason: BOT_QUEUE_BLOCKED.openFailed };
    } finally {
      this.opening.delete(botId);
    }
    if (outcome.kind === "ready") {
      this.openBlocks.delete(botId);
      return outcome.agentId;
    }
    const attempts = (waiting?.attempts ?? 0) + 1;
    const delay = Math.min(
      (this.options.openRetryMs ?? DEFAULT_OPEN_RETRY_MS) * 2 ** (attempts - 1),
      this.options.openRetryMaxMs ?? DEFAULT_OPEN_RETRY_MAX_MS,
    );
    this.openBlocks.set(botId, {
      reason: outcome.reason,
      attempts,
      retryAt: this.options.now() + delay,
    });
    if (waiting?.reason !== outcome.reason) {
      this.options.logger.warn(
        { botId, reason: outcome.reason, detail: outcome.detail },
        "A Bot's agent cannot be opened yet; its tasks wait",
      );
    }
    this.wakeIn(`open:${botId}`, delay);
    return null;
  }

  private noteBlocked(botId: string, blocked: string | null): void {
    const known = this.lastBlocked.has(botId);
    const before = this.lastBlocked.get(botId);
    this.lastBlocked.set(botId, blocked);
    if (!known || before === blocked) return;
    for (const listener of this.blockedListeners) listener(botId);
  }

  private async advance(task: StoredBotTask, agentId: string): Promise<void> {
    const run = task.run!;
    const key = `${task.id}:${task.attempts}:${run.nudged ? "nudge" : "task"}`;

    if (!run.delivered) {
      // The message may be in the queue already (a restart keeps it); sending again is safe.
      if (!this.sent.has(key)) await this.sendMessage(task, agentId, run.nudged);
      return;
    }

    const outcome = this.ended.get(agentId);
    if (!outcome) return;
    if (outcome.kind === "failed") {
      this.ended.delete(agentId);
      await this.options.store.settle(
        task.id,
        { attempts: task.attempts },
        { status: "failed", text: outcome.error || "The Bot's turn failed" },
      );
      return;
    }
    if (outcome.kind === "canceled") {
      this.ended.delete(agentId);
      await this.options.store.settle(
        task.id,
        { attempts: task.attempts },
        { status: "waiting_user", reason: "stopped" },
      );
      return;
    }

    if (this.options.runtime.isBlocked(agentId)) {
      this.unblockedSince.delete(key);
      return;
    }
    const settleMs = this.options.settleMs ?? DEFAULT_SETTLE_MS;
    const since = this.unblockedSince.get(key);
    if (since === undefined) {
      this.unblockedSince.set(key, this.options.now());
      this.wakeIn(key, settleMs);
      return;
    }
    const waited = this.options.now() - since;
    if (waited < settleMs) {
      this.wakeIn(key, settleMs - waited);
      return;
    }

    this.unblockedSince.delete(key);
    this.ended.delete(agentId);
    if (!run.nudged) {
      if (await this.options.store.markNudged(task.id, { attempts: task.attempts })) {
        const nudged = await this.options.store.getStored(task.id);
        if (nudged) await this.sendMessage(nudged, agentId, true);
      }
      return;
    }
    await this.options.store.settle(
      task.id,
      { attempts: task.attempts },
      { status: "waiting_user", reason: "no_report" },
    );
  }

  private async sendMessage(task: StoredBotTask, agentId: string, nudge: boolean): Promise<void> {
    const key = `${task.id}:${task.attempts}:${nudge ? "nudge" : "task"}`;
    try {
      const result = await this.options.runtime.send({
        agentId,
        messageId: nudge ? nudgeMessageId(task) : taskMessageId(task),
        taskId: task.id,
        title: `#${task.number} ${task.title}`,
        text: nudge ? buildNudgeMessage(task) : buildTaskMessage(task),
      });
      this.sent.add(key);
      if (result === "already_delivered") {
        await this.options.store.markDelivered(task.id, { attempts: task.attempts, nudge });
      }
    } catch (error) {
      this.options.logger.warn({ err: error, taskId: task.id }, "Could not send a Bot task");
      this.wakeIn(`retry:${key}`, this.options.retryMs ?? DEFAULT_RETRY_MS);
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
