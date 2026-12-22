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
  /** How long opening an agent may take before the Bot's queue is told it failed. */
  openTimeoutMs?: number;
}

const DEFAULT_SETTLE_MS = 3000;
const DEFAULT_RETRY_MS = 5000;
const DEFAULT_OPEN_RETRY_MS = 30_000;
const DEFAULT_OPEN_RETRY_MAX_MS = 5 * 60_000;
const DEFAULT_OPEN_TIMEOUT_MS = 2 * 60_000;

/** A turn that failed because the provider has no credentials: waiting helps, failing the task does not. */
const AUTH_FAILURE =
  /\b(?:no|missing|invalid|incorrect) api key|\blog ?in\b|sign(?:ed)?[ -]?in|unauthori[sz]ed|authenticat(?:e|ion)|invalid credentials|\b401\b/i;
/** After this many holds in a row for one Bot, a sign-in failure fails the task: the error is not one waiting fixes. */
const MAX_TURN_HOLDS = 5;

/**
 * Why a Bot's queue is held back, and when it may try again: the last attempt to open its agent
 * did not work, or its agent's turn failed because the provider is not signed in.
 */
interface QueueBlock {
  /** `open`: no agent could be made. `turn`: the agent's turn failed for want of credentials. */
  kind: "open" | "turn";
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
  private readonly blocks = new Map<string, QueueBlock>();
  private readonly opening = new Set<string>();
  private readonly openInFlight = new Map<string, Promise<void>>();
  /** Whether the running task's own turn has not started, runs, or is over, per agent. */
  private readonly taskTurn = new Map<string, "pending" | "running" | "over">();
  /** When the agent was told to Stop after a task reached it: the user's Stop, or an archive. */
  private readonly stops = new Map<string, number>();
  /** Agents that started a turn since a task was last handed to them. */
  private readonly startedSinceClaim = new Set<string>();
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
    const agentId = await this.options.runtime.findAgent(botId);
    if (agentId === null) return this.reasonWithoutAgent(botId);
    return this.activeTurnHold(botId)?.reason ?? null;
  }

  private reasonWithoutAgent(botId: string): string {
    if (this.opening.has(botId)) return BOT_QUEUE_BLOCKED.opening;
    return this.blocks.get(botId)?.reason ?? BOT_QUEUE_BLOCKED.noAgent;
  }

  /** A hold on a Bot that has its agent: the wait after a turn failed for want of credentials. */
  private activeTurnHold(botId: string): QueueBlock | undefined {
    const block = this.blocks.get(botId);
    return block?.kind === "turn" && this.options.now() < block.retryAt ? block : undefined;
  }

  /**
   * Something that kept a Bot from running may have changed (a provider became ready, a profile
   * was edited): try again now instead of at the end of the wait. A create that failed keeps its
   * wait unless `retryFailures` says the change was made on purpose (a profile edit), because
   * nothing else told us it would work this time.
   */
  openConditionsChanged(options: { retryFailures?: boolean } = {}): void {
    let cleared = false;
    for (const [botId, block] of this.blocks) {
      if (block.reason === BOT_QUEUE_BLOCKED.openFailed && !options.retryFailures) continue;
      this.blocks.delete(botId);
      this.cancelTimer(`open:${botId}`);
      cleared = true;
    }
    if (cleared) this.poke();
  }

  /** Resolves when no agent is being opened and the passes they started are done. */
  async settled(): Promise<void> {
    while (this.openInFlight.size > 0) await Promise.all(this.openInFlight.values());
    await this.chain;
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
    if (this.taskTurn.has(agentId)) this.taskTurn.set(agentId, "over");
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
    // Once the task's own turn is over, what runs now is something else (the user's chat, a
    // worker's notice) and is left alone.
    const turn = this.taskTurn.get(agentId);
    if ((turn === "pending" || turn === "running") && runtime.isTurnRunning(agentId)) {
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
    // Waiting for workers it started, or running a turn that is not the task's own (the user's
    // chat, a worker's notice): the Bot is told, since nothing else stops the work.
    const strayTurn = this.taskTurn.get(agentId) === "over" && runtime.isTurnRunning(agentId);
    if (runtime.hasWaitingWork(agentId) || strayTurn) {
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

  /**
   * The agent was told to Stop (the user's Stop, `cancel_agent`, or an archive, which stops the
   * turn first). A prompt that replaces the running turn, a reload or a rewind cancels the turn
   * without this, and is not a Stop. A Stop of a turn that began before the task was handed over is
   * not one either. The daemon's own interrupt for a cancelled task passes through here too; the
   * next hand-over clears it.
   */
  stopped(agentId: string): void {
    if (!this.startedSinceClaim.has(agentId)) return;
    this.stops.set(agentId, this.options.now());
    this.poke();
  }

  /** A turn started: an end seen before it belongs to an earlier turn. */
  turnStarted(agentId: string): void {
    this.startedSinceClaim.add(agentId);
    // A new turn is not the one that was stopped; a mark left by an interrupt that stopped
    // nothing must not swallow this turn's own end.
    this.ownInterrupts.delete(agentId);
    this.ended.delete(agentId);
    if (this.taskTurn.get(agentId) === "pending") this.taskTurn.set(agentId, "running");
  }

  /** A message reached its agent. Only task messages matter here. */
  async delivered(agentId: string, messageId: string): Promise<void> {
    const parsed = parseTaskMessageId(messageId);
    if (!parsed) return;
    this.taskTurn.set(agentId, "pending");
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
        this.noteBlocked(botId, null);
        await this.advance(running, agentId);
        return;
      }
      // Its agent is gone (archived, cleared) or was replaced: the work goes to the next one.
      if (running.run) this.stops.delete(running.run.agentId);
      await this.options.store.release(running.id, { attempts: running.attempts });
    }
    // A Bot with work and no agent gets one: nothing else would, and the user may not be looking.
    if (agentId === null && (await this.options.store.hasQueued(botId))) {
      this.startOpening(botId);
    }
    if (agentId === null) {
      this.noteBlocked(botId, this.reasonWithoutAgent(botId));
      return;
    }
    // The agent exists now, so a wait that was for opening one is over.
    if (this.blocks.get(botId)?.kind === "open") this.blocks.delete(botId);
    const held = this.activeTurnHold(botId);
    if (held) {
      this.noteBlocked(botId, held.reason);
      this.wakeIn(`hold:${botId}`, held.retryAt - this.options.now());
      return;
    }
    this.noteBlocked(botId, null);

    const claimed = await this.options.store.claimNext(botId, agentId);
    if (claimed) await this.sendMessage(claimed, agentId, false);
  }

  /**
   * Opens a Bot's agent in the background, so one slow provider does not hold up the other Bots'
   * queues. When it ends, one more pass finds the agent (or the reason it could not be made).
   */
  private startOpening(botId: string): void {
    if (this.openInFlight.has(botId)) return;
    const waiting = this.blocks.get(botId);
    if (waiting && this.options.now() < waiting.retryAt) {
      this.wakeIn(`open:${botId}`, waiting.retryAt - this.options.now());
      return;
    }
    this.opening.add(botId);
    const run = (async () => {
      let outcome: BotAgentOpening;
      try {
        outcome = await this.withTimeout(this.options.runtime.openAgent(botId));
      } catch (error) {
        this.options.logger.warn({ err: error, botId }, "Could not open a Bot's agent");
        outcome = { kind: "blocked", reason: BOT_QUEUE_BLOCKED.openFailed };
      } finally {
        this.opening.delete(botId);
        this.openInFlight.delete(botId);
      }
      if (outcome.kind === "ready") this.blocks.delete(botId);
      else this.hold(botId, "open", outcome.reason, outcome.detail, waiting);
      await this.reconcile().catch((error: unknown) => {
        this.options.logger.error({ err: error, botId }, "Bot task dispatch failed");
      });
    })();
    this.openInFlight.set(botId, run);
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let cancel: () => void = () => undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      cancel = this.options.schedule(this.options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS, () =>
        reject(new Error("Opening the Bot's agent took too long")),
      );
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      cancel();
    }
  }

  /** Holds the Bot's queue back for a growing wait and says why. */
  private hold(
    botId: string,
    kind: QueueBlock["kind"],
    reason: string,
    detail?: string,
    previous?: QueueBlock,
  ): void {
    const before = previous ?? this.blocks.get(botId);
    const attempts = (before?.attempts ?? 0) + 1;
    const delay = Math.min(
      (this.options.openRetryMs ?? DEFAULT_OPEN_RETRY_MS) * 2 ** (attempts - 1),
      this.options.openRetryMaxMs ?? DEFAULT_OPEN_RETRY_MAX_MS,
    );
    this.blocks.set(botId, { kind, reason, attempts, retryAt: this.options.now() + delay });
    if (before?.reason !== reason) {
      this.options.logger.warn({ botId, reason, detail }, "A Bot's queue is held back; tasks wait");
    }
    this.cancelTimer(`open:${botId}`);
    this.wakeIn(`open:${botId}`, delay);
  }

  private cancelTimer(key: string): void {
    this.timers.get(key)?.();
    this.timers.delete(key);
  }

  private noteBlocked(botId: string, blocked: string | null): void {
    const known = this.lastBlocked.has(botId);
    const before = this.lastBlocked.get(botId);
    this.lastBlocked.set(botId, blocked);
    if (before === blocked || (!known && blocked === null)) return;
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

    if (await this.settleStop(task, agentId)) return;

    const outcome = this.ended.get(agentId);
    if (!outcome) return;
    if (outcome.kind === "failed") {
      await this.failTurn(task, agentId, outcome.error);
      return;
    }
    if (outcome.kind === "canceled") {
      this.ended.delete(agentId);
      return;
    }
    this.blocks.delete(task.botId);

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

  /** True when a cancelled turn is pending for the agent: it waits, or parks the task as stopped. */
  private async settleStop(task: StoredBotTask, agentId: string): Promise<boolean> {
    // Archiving an agent (`/clear`) cancels its turn before it marks the agent archived, so a
    // cancelled turn is the user's Stop only if the agent is still there after the settle time.
    const stoppedAt = this.stops.get(agentId);
    if (stoppedAt === undefined) return false;
    const settleMs = this.options.settleMs ?? DEFAULT_SETTLE_MS;
    const waited = this.options.now() - stoppedAt;
    if (waited < settleMs) {
      this.wakeIn(`stopped:${agentId}`, settleMs - waited);
      return true;
    }
    this.stops.delete(agentId);
    this.ended.delete(agentId);
    await this.options.store.settle(
      task.id,
      { attempts: task.attempts },
      { status: "waiting_user", reason: "stopped" },
    );
    return true;
  }

  /** A turn of the task failed: for want of credentials the task waits, otherwise it fails. */
  private async failTurn(task: StoredBotTask, agentId: string, error: string): Promise<void> {
    this.ended.delete(agentId);
    const prior = this.blocks.get(task.botId);
    const holds = prior?.kind === "turn" ? prior.attempts : 0;
    if (AUTH_FAILURE.test(error) && holds < MAX_TURN_HOLDS) {
      // Not signed in: the task is fine. It goes back to the front and the Bot waits, as it does
      // when no provider is ready.
      await this.options.store.release(task.id, { attempts: task.attempts });
      this.hold(task.botId, "turn", BOT_QUEUE_BLOCKED.providerNotReady, error);
      return;
    }
    this.blocks.delete(task.botId);
    await this.options.store.settle(
      task.id,
      { attempts: task.attempts },
      { status: "failed", text: error || "The Bot's turn failed" },
    );
  }

  private async sendMessage(task: StoredBotTask, agentId: string, nudge: boolean): Promise<void> {
    const key = `${task.id}:${task.attempts}:${nudge ? "nudge" : "task"}`;
    if (!nudge) {
      this.taskTurn.delete(agentId);
      this.stops.delete(agentId);
      this.startedSinceClaim.delete(agentId);
    }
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
