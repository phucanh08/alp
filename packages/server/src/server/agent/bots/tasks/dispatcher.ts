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
import type { BotTaskCanceller, BotTaskStore, StoredBotTask } from "./store.js";
import {
  decideTurn,
  foldTurnEvent,
  freshTurnTrack,
  restoredTurnTrack,
  type TurnEvent,
  type TurnOutcome,
  type TurnTrack,
} from "./turn-policy.js";

export type { TurnOutcome };

/** What the dispatcher needs from the daemon. Tests give it fakes. */
export interface BotTaskRuntime {
  /**
   * The agent a Bot's tasks go to: its oldest live agent without a parent (as the app picks it), or null. Archived
   * agents do not count, so after `/clear` the Bot has none until the daemon opens one for its next task or the user's next chat.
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
  /** Takes a message back out of the agent's queue (it may already be gone). */
  /** True when the message is gone and the provider never admitted it. */
  withdraw(agentId: string, messageId: string): Promise<boolean>;
  /** Whether the message's receipt says the agent took it (the queue forgets a message once it did). */
  wasDelivered(agentId: string, messageId: string): Promise<boolean>;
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
    /** Runs when the queue hands the message to the provider, before the turn it starts. */
    beforeDispatch?: () => void;
    /** The provider admitted the prompt: the next turn that starts is this message's. */
    onAdmitted?: () => void;
    /** The dispatch did not happen: the message waits in the queue again. */
    onHandedBack?: () => void;
  }): Promise<"sent" | "already_delivered">;
}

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
/** A task message that has started no turn after this long, with nothing running, is taken back. */
const UNSTARTED_MS = 60_000;
/** While a turn runs or a message waits, look again this often, in case no event comes. */
const RECHECK_MS = 10_000;

/** A turn that failed because the provider has no credentials: waiting helps, failing the task does not. */
export const AUTH_FAILURE = new RegExp(
  [
    // Claude Code's own wording (the CLI bundled with the Agent SDK): "Not logged in · Please run
    // /login", "Session expired. Please run /login to sign in again." Not matched on purpose: bare
    // "log in", "sign in", "unauthorized", "401", "authentication" (a tool the Bot ran, code signing)
    // and "Invalid API key format" (a local check, not a sign-in failure).
    "please run /login",
    // Codex, `codexErrorInfo: "unauthorized"`.
    "your access token could not be refreshed",
  ].join("|"),
  "i",
);

/**
 * A cancelled task whose message the queue could not take back (it was `dispatching`: being handed
 * to the provider, or waiting for the agent to load). The turn that message starts is cancelled
 * work: it is interrupted the moment it starts, and the Bot's next task waits until it is over.
 */
interface DoomedMessage {
  messageId: string;
  task: StoredBotTask;
  by: BotTaskCanceller;
  /**
   * When the provider admitted the message: the next turn that starts is its turn. Null before,
   * and the user's chat turns that start meanwhile are never touched.
   */
  armedAt: number | null;
  /** How long after `armedAt` its turn may still start. */
  armWindowMs: number;
  /** The turn was interrupted; the Bot is free again once nothing runs. */
  interrupted: boolean;
  /** When it was marked. */
  since: number;
}

/** A message the provider admitted starts its turn within this long, or never does. */
const DOOM_ADMITTED_MS = 30_000;
/** After a restart the delivery callback comes after admission; its turn starts within this long. */
const DOOM_ARM_MS = 5000;
/** A mark whose message is still pending (the agent is loading) is dropped after this long. */
const DOOM_PENDING_MAX_MS = 10 * 60_000;
/** How often a mark is looked at, whether or not the Bot has work. */
const DOOM_CHECK_MS = 2000;
/** Handled cancelled messages remembered, so a late delivery callback does not arm another one. */
const HANDLED_MAX = 200;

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
  /** What was seen of each agent's turns for its running task (`turn-policy.ts`). */
  private readonly tracks = new Map<string, TurnTrack>();
  /** The Bot each agent we sent a message to belongs to, for what a turn end means to its queue. */
  private readonly botOfAgent = new Map<string, string>();
  /** Messages this process sent (or found delivered), so a pass does not send them twice. */
  private readonly sent = new Set<string>();
  /** Messages withdrawn whose task is not yet released (the store write failed). */
  private readonly takenBack = new Set<string>();
  private readonly timers = new Map<string, () => void>();
  private readonly lastBlocked = new Map<string, string | null>();
  private readonly blocks = new Map<string, QueueBlock>();
  private readonly opening = new Set<string>();
  private readonly openInFlight = new Map<string, Promise<void>>();
  private readonly blockedListeners = new Set<(botId: string) => void>();
  /** By agent: the cancelled message whose turn must not be left to run. */
  private readonly doomed = new Map<string, DoomedMessage>();
  private readonly handledDoomed = new Set<string>();
  /** Messages the provider admitted, for a cancel that comes after the admission. */
  private readonly admittedMessages = new Map<string, number>();
  private readonly interrupting = new Set<Promise<void>>();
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
        if (task.run?.delivered) this.tracks.set(task.run.agentId, restoredTurnTrack());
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
    // A Bot with nothing waiting is not held back by anything.
    if (!(await this.options.store.botsWithOpenWork()).includes(botId)) return null;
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
      this.cancelTimer(`open:${botId}`);
      this.cancelTimer(`hold:${botId}`);
      if (block.kind === "turn") {
        // Try again now, but keep how often it failed: if the account is still signed out the wait
        // goes on growing instead of starting over at 30 s.
        this.blocks.set(botId, { ...block, retryAt: this.options.now() });
      } else {
        this.blocks.delete(botId);
      }
      cleared = true;
    }
    if (cleared) this.poke();
  }

  /** Resolves when no agent is being opened and the passes they started are done. */
  async settled(): Promise<void> {
    while (this.openInFlight.size > 0) await Promise.all(this.openInFlight.values());
    while (this.interrupting.size > 0) await Promise.all(this.interrupting);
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

  private fold(agentId: string, event: TurnEvent): void {
    const track = this.tracks.get(agentId);
    if (track) this.tracks.set(agentId, foldTurnEvent(track, event));
  }

  /** The agent's turn ended. */
  turnEnded(agentId: string, outcome: TurnOutcome): void {
    this.fold(agentId, { kind: "ended", outcome, now: this.options.now() });
    this.forgetSignInFailures(agentId, outcome);
    this.poke();
  }

  /**
   * The wait after a sign-in failure only grows while sign-in keeps failing. A turn that ends any
   * other way once the wait is over (the Bot reported `done` in it, it ran out of things to say,
   * it failed for another reason) shows the provider works, so the next failure starts at 30 s.
   */
  private forgetSignInFailures(agentId: string, outcome: TurnOutcome): void {
    const botId = this.botOfAgent.get(agentId);
    if (botId === undefined) return;
    const block = this.blocks.get(botId);
    if (block?.kind !== "turn" || this.options.now() < block.retryAt) return;
    const signedOut =
      outcome.kind === "failed" && (outcome.auth === true || AUTH_FAILURE.test(outcome.error));
    if (!signedOut) this.blocks.delete(botId);
  }

  /**
   * The user is cancelling a running task (call this before the store ends it). The turn of a
   * delivered task is stopped; a turn that is the user's own chat is left alone. A Bot that has
   * ended its turn and waits for workers it started for the task is told, once, to stop them: the
   * workers do not stop by themselves. Nothing is sent when there is nothing to stop.
   */
  async stopWork(task: StoredBotTask, by: BotTaskCanceller = { kind: "user" }): Promise<void> {
    const run = task.run;
    if (task.status !== "running" || !run) return;
    const agentId = run.agentId;
    const { runtime } = this.options;
    const seen = this.tracks.get(agentId);
    // A message still in the queue is taken back by the caller. If the queue cannot (it is being
    // handed to the provider) the turn it starts is interrupted when it starts.
    if (!run.delivered) this.doom(task, by);
    // Once a turn began on it (the delivery may not be recorded yet) the turn is the task's.
    if (!run.delivered && !seen?.started) return;
    const track = seen ?? restoredTurnTrack();
    // Once the task's own turn is over, what runs now is something else (the user's chat, a
    // worker's notice) and is left alone.
    if (track.turn !== "over" && runtime.isTurnRunning(agentId)) {
      // `cancelAgentRun` returns once the stopped run settled, so the end of this turn reaches
      // `turnEnded` before the next task is claimed and its turn starts.
      this.tracks.set(agentId, foldTurnEvent(track, { kind: "ownInterrupt" }));
      try {
        await runtime.interrupt(agentId);
        // The turn that this message started is stopped: nothing is left to wait for.
        this.doomed.delete(agentId);
      } catch (error) {
        const current = this.tracks.get(agentId);
        if (current) this.tracks.set(agentId, { ...current, own: false });
        this.options.logger.warn({ err: error, taskId: task.id }, "Could not stop a Bot's turn");
      }
    }
    // Waiting for workers it started, or running a turn that is not the task's own (the user's
    // chat, a worker's notice): the Bot is told, since nothing else stops the work.
    const strayTurn = track.turn === "over" && runtime.isTurnRunning(agentId);
    if (runtime.hasWaitingWork(agentId) || strayTurn) {
      try {
        await runtime.send({
          agentId,
          messageId: cancelMessageId(task),
          taskId: task.id,
          title: `#${task.number} ${task.title}`,
          text: buildCancelMessage(task, by),
        });
      } catch (error) {
        this.options.logger.warn(
          { err: error, taskId: task.id },
          "Could not tell a Bot about a cancel",
        );
      }
    }
  }

  private doom(task: StoredBotTask, by: BotTaskCanceller): void {
    const run = task.run;
    if (!run || this.doomed.has(run.agentId)) return;
    const messageId = run.nudged ? nudgeMessageId(task) : taskMessageId(task);
    const admittedAt = this.admittedMessages.get(messageId) ?? null;
    const doom: DoomedMessage = {
      messageId,
      task,
      by,
      armedAt: admittedAt,
      armWindowMs: DOOM_ADMITTED_MS,
      interrupted: false,
      since: this.options.now(),
    };
    this.doomed.set(run.agentId, doom);
    this.watchDoom(run.agentId, doom);
  }

  /** The queue gave the cancelled message back before the provider had it: nothing will run. */
  messageTakenBack(agentId: string, messageId: string): void {
    if (this.doomed.get(agentId)?.messageId !== messageId) return;
    this.dropDoom(agentId);
  }

  private dropDoom(agentId: string): void {
    this.doomed.delete(agentId);
    this.cancelTimer(`doom-check:${agentId}`);
    this.poke();
  }

  /**
   * A mark expires by its own timer, whether or not the Bot has work (a Bot with nothing left is
   * never looked at by a pass), so the next turn of the agent, an hour later or a chat, is safe.
   */
  private watchDoom(agentId: string, doom: DoomedMessage): void {
    const key = `doom-check:${agentId}`;
    this.cancelTimer(key);
    if (this.closed) return;
    this.timers.set(
      key,
      this.options.schedule(DOOM_CHECK_MS, () => {
        this.timers.delete(key);
        if (this.doomed.get(agentId) !== doom) return;
        if (this.doomExpired(agentId, doom)) this.dropDoom(agentId);
        else this.watchDoom(agentId, doom);
      }),
    );
  }

  private doomExpired(agentId: string, doom: DoomedMessage): boolean {
    const { runtime } = this.options;
    const now = this.options.now();
    if (doom.interrupted) return !runtime.isTurnRunning(agentId);
    if (doom.armedAt !== null) return now - doom.armedAt >= doom.armWindowMs;
    // Not admitted yet: the agent may still be loading while the message waits in the queue.
    if (now - doom.since >= DOOM_PENDING_MAX_MS) return true;
    return (
      !runtime.isBlocked(agentId) &&
      now - doom.since >= (this.options.settleMs ?? DEFAULT_SETTLE_MS)
    );
  }

  /** The provider admitted the message: the turn that starts next is its turn. */
  private messageAdmitted(agentId: string, messageId: string): void {
    const now = this.options.now();
    this.admittedMessages.set(messageId, now);
    if (this.admittedMessages.size > HANDLED_MAX) {
      const [oldest] = this.admittedMessages.keys();
      if (oldest !== undefined) this.admittedMessages.delete(oldest);
    }
    // A message admitted again after it was handed back is a new dispatch: its turn is not one
    // that was already dealt with.
    this.handledDoomed.delete(messageId);
    const doom = this.doomed.get(agentId);
    if (doom?.messageId === messageId) {
      doom.armedAt = now;
      doom.armWindowMs = DOOM_ADMITTED_MS;
    }
  }

  /**
   * The queue gave the message back: it was not admitted after all. A cancelled task's message is
   * taken out of the queue at once, so it cannot run later; if that is not possible yet the mark
   * stays, unarmed, until the message is admitted again or the mark expires.
   */
  private messageHandedBack(agentId: string, messageId: string): void {
    this.admittedMessages.delete(messageId);
    const doom = this.doomed.get(agentId);
    if (doom?.messageId !== messageId || doom.interrupted) return;
    doom.armedAt = null;
    void (async () => {
      try {
        if (await this.options.runtime.withdraw(agentId, messageId)) {
          if (this.doomed.get(agentId) === doom) this.dropDoom(agentId);
        }
      } catch (error) {
        this.options.logger.warn(
          { err: error, taskId: doom.task.id },
          "Could not take back a cancelled task's message",
        );
      }
    })();
  }

  /** The queue hands a message to the provider now (before the turn it starts). */
  private messageDispatched(agentId: string): void {
    this.fold(agentId, { kind: "dispatched" });
  }

  /** The turn that a cancelled message started is stopped, then the Bot's queue is released. */
  private interruptDoomed(agentId: string, doom: DoomedMessage): void {
    if (doom.interrupted) return;
    doom.interrupted = true;
    this.handledDoomed.add(doom.messageId);
    if (this.handledDoomed.size > HANDLED_MAX) {
      const [oldest] = this.handledDoomed;
      if (oldest !== undefined) this.handledDoomed.delete(oldest);
    }
    this.fold(agentId, { kind: "ownInterrupt" });
    const work = (async () => {
      try {
        await this.options.runtime.interrupt(agentId);
      } catch (error) {
        this.options.logger.warn(
          { err: error, taskId: doom.task.id },
          "Could not stop a cancelled task's turn",
        );
        // Not stopped: the Bot is told, so it stops what it started.
        await this.tellCancelled(doom.task, doom.by);
      }
    })().finally(() => {
      this.interrupting.delete(work);
      this.poke();
    });
    this.interrupting.add(work);
  }

  private async tellCancelled(task: StoredBotTask, by: BotTaskCanceller): Promise<void> {
    try {
      await this.options.runtime.send({
        agentId: task.run?.agentId ?? "",
        messageId: cancelMessageId(task),
        taskId: task.id,
        title: `#${task.number} ${task.title}`,
        text: buildCancelMessage(task, by),
      });
    } catch (error) {
      this.options.logger.warn(
        { err: error, taskId: task.id },
        "Could not tell a Bot about a cancel",
      );
    }
  }

  /**
   * A message of a cancelled (or handed-over-again) attempt reached its agent: the turn it starts
   * must not run. This is also how it is caught after a restart, which forgets what was marked.
   */
  private async orphanDelivered(agentId: string, messageId: string): Promise<void> {
    const parsed = parseTaskMessageId(messageId);
    if (!parsed || this.handledDoomed.has(messageId)) return;
    const existing = this.doomed.get(agentId);
    if (existing?.messageId === messageId) {
      existing.armedAt = this.options.now();
      existing.armWindowMs = DOOM_ARM_MS;
      if (this.options.runtime.isTurnRunning(agentId)) this.interruptDoomed(agentId, existing);
      return;
    }
    const task = await this.options.store.getStored(parsed.taskId);
    if (!task) return;
    if (task.status !== "cancelled" && parsed.attempts >= task.attempts) return;
    const doom: DoomedMessage = {
      messageId,
      task,
      by: { kind: "user" },
      armedAt: this.options.now(),
      armWindowMs: DOOM_ARM_MS,
      interrupted: false,
      since: this.options.now(),
    };
    this.doomed.set(agentId, doom);
    this.watchDoom(agentId, doom);
    if (this.options.runtime.isTurnRunning(agentId)) this.interruptDoomed(agentId, doom);
  }

  /** Whether a cancelled message still keeps the Bot's next task back (its mark expires by timer). */
  private doomHolds(agentId: string): boolean {
    const doom = this.doomed.get(agentId);
    if (!doom) return false;
    if (this.doomExpired(agentId, doom)) {
      this.doomed.delete(agentId);
      this.cancelTimer(`doom-check:${agentId}`);
      return false;
    }
    return true;
  }

  /**
   * The agent was told to Stop (the user's Stop, `cancel_agent`, or an archive, which stops the
   * turn first). A prompt that replaces the running turn, a reload or a rewind cancels the turn
   * without this, and is not a Stop. The task is parked only when its turn then ends cancelled.
   */
  stopped(agentId: string): void {
    this.fold(agentId, { kind: "stopped", now: this.options.now() });
  }

  /** A turn started: an end seen before it belongs to an earlier turn. */
  turnStarted(agentId: string): void {
    const doom = this.doomed.get(agentId);
    if (doom && doom.armedAt !== null && !doom.interrupted) {
      this.interruptDoomed(agentId, doom);
      return;
    }
    this.fold(agentId, { kind: "started" });
  }

  /** A message reached its agent. Only task messages matter here. */
  async delivered(agentId: string, messageId: string): Promise<void> {
    const parsed = parseTaskMessageId(messageId);
    if (!parsed) return;
    this.admittedMessages.delete(messageId);
    const accepted = await this.options.store.markDelivered(parsed.taskId, {
      attempts: parsed.attempts,
      nudge: parsed.nudge,
    });
    // A callback for an attempt that is over says nothing about the task that runs now, except
    // that the turn its message started is cancelled work.
    if (accepted) this.fold(agentId, { kind: "delivered" });
    else await this.orphanDelivered(agentId, messageId);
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
    // A Bot that had a reason and has no work left: tell the clients it is free.
    for (const [botId, blocked] of this.lastBlocked) {
      if (blocked !== null && !bots.has(botId)) this.noteBlocked(botId, null);
    }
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
      if (running.run) this.tracks.delete(running.run.agentId);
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
    // A cancelled task's turn is still to be stopped: the next task waits until it is over.
    if (this.doomHolds(agentId)) return;

    const claimed = await this.options.store.claimNext(botId, agentId);
    if (claimed) {
      // A cancel that landed between the claim and now has nothing left to take back.
      if ((await this.stillRunning(claimed)) === false) return;
      await this.sendMessage(claimed, agentId, false);
      // And one that landed while the message was being sent: take the message back, or tell the
      // Bot, since the cancel could not see it yet.
      if ((await this.stillRunning(claimed)) === false) await this.undoSend(claimed, agentId);
      // Nothing may come of the message (a Stop holds the agent's queue): look again.
      this.wakeIn(`turn:${agentId}`, RECHECK_MS);
    }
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
      // Sending may have found the message delivered by an earlier process.
      const current = await this.options.store.getStored(task.id);
      if (current?.run && !current.run.delivered) await this.watchUnstarted(task, agentId, key);
      return;
    }

    const settleMs = this.options.settleMs ?? DEFAULT_SETTLE_MS;
    // A delivered task with no record of its turns: they died with an earlier process.
    const seen = this.tracks.get(agentId) ?? restoredTurnTrack();
    if (seen.end?.kind === "completed") this.blocks.delete(task.botId);
    const { track, action } = decideTurn(seen, {
      now: this.options.now(),
      settleMs,
      blocked: this.options.runtime.isBlocked(agentId),
      nudged: run.nudged,
    });
    this.tracks.set(agentId, track);
    const timer = `turn:${agentId}`;
    this.cancelTimer(timer);
    switch (action.kind) {
      case "wait":
        // A turn runs or a message waits. No event tells us when a waiting message is withdrawn.
        this.wakeIn(timer, RECHECK_MS);
        return;
      case "recheck":
        this.wakeIn(timer, action.inMs);
        return;
      case "failed":
        await this.failTurn(task, action.error, action.auth === true);
        return;
      case "park":
        await this.options.store.settle(
          task.id,
          { attempts: task.attempts },
          { status: "waiting_user", reason: action.reason },
        );
        return;
      case "nudge":
        if (await this.options.store.markNudged(task.id, { attempts: task.attempts })) {
          const nudged = await this.options.store.getStored(task.id);
          // The task may have been cancelled between the mark and now.
          if (nudged?.status === "running") await this.sendMessage(nudged, agentId, true);
        }
        return;
    }
  }

  /** False when the task was cancelled (or put back) since this attempt was claimed. */
  private async stillRunning(task: StoredBotTask): Promise<boolean> {
    const current = await this.options.store.getStored(task.id);
    return current?.status === "running" && current.attempts === task.attempts;
  }

  private async undoSend(task: StoredBotTask, agentId: string): Promise<void> {
    this.sent.delete(`${task.id}:${task.attempts}:task`);
    this.tracks.delete(agentId);
    const taken = await this.options.runtime
      .withdraw(agentId, taskMessageId(task))
      .catch(() => false);
    if (taken) return;
    // The agent already took it: say so, the way a cancel is told to a Bot that waits for workers.
    await this.options.runtime
      .send({
        agentId,
        messageId: cancelMessageId(task),
        taskId: task.id,
        title: `#${task.number} ${task.title}`,
        text: buildCancelMessage(task),
      })
      .catch((error: unknown) => {
        this.options.logger.warn(
          { err: error, taskId: task.id },
          "Could not tell a Bot about a cancel",
        );
      });
  }

  /**
   * A task message was handed to the agent and its delivery is not recorded. Usually a turn is
   * about to start. If the agent has run nothing for a minute, the message is stuck (a Stop holds
   * the agent's queue, a turn ahead never ends): take it back and hand the task over again.
   */
  private async watchUnstarted(task: StoredBotTask, agentId: string, key: string): Promise<void> {
    const { runtime } = this.options;
    const track = this.tracks.get(agentId);
    const now = this.options.now();
    // A message already taken back only waits for its task to be released.
    const done = this.takenBack.has(key);
    if (track && !done && runtime.isTurnRunning(agentId)) {
      // The minute counts idle time: a chat turn ahead of the message is not a stuck message.
      track.sentAt = now;
    } else if (
      track &&
      (done || now - track.sentAt >= UNSTARTED_MS) &&
      (await this.takeBack(task, agentId, key))
    ) {
      this.poke();
      return;
    }
    const timer = `turn:${agentId}`;
    this.cancelTimer(timer);
    this.wakeIn(timer, RECHECK_MS);
  }

  /**
   * Take the message back and put the task at the front again. Only a message the provider did not
   * admit may go: otherwise the next attempt would run the task a second time. Any failure leaves
   * everything as it was, and the caller books another look.
   */
  private async takeBack(task: StoredBotTask, agentId: string, key: string): Promise<boolean> {
    const messageId = this.parseKeyIsNudge(key) ? nudgeMessageId(task) : taskMessageId(task);
    if (!this.takenBack.has(key)) {
      try {
        if (!(await this.options.runtime.withdraw(agentId, messageId))) return false;
      } catch (error) {
        this.options.logger.warn({ err: error, taskId: task.id }, "Could not take back a message");
        return false;
      }
      this.takenBack.add(key);
    }
    const nudge = this.parseKeyIsNudge(key);
    // A message that left the queue may have left because the agent took it, and only the write
    // that says so failed. The receipt tells; a task that ran must not be handed over again.
    try {
      if (await this.options.runtime.wasDelivered(agentId, messageId)) {
        await this.options.store.markDelivered(task.id, { attempts: task.attempts, nudge });
        this.takenBack.delete(key);
        this.tracks.set(agentId, restoredTurnTrack());
        return true;
      }
    } catch (error) {
      this.options.logger.warn({ err: error, taskId: task.id }, "Could not read a receipt");
      return false;
    }
    try {
      // Only the reminder is taken back for a reminder: the task itself was delivered and the Bot
      // has done what it did in that turn.
      if (nudge) await this.options.store.reopenNudge(task.id, { attempts: task.attempts });
      else await this.options.store.release(task.id, { attempts: task.attempts });
    } catch (error) {
      // The message is gone but the task is still `running`: the next look only has to release it.
      this.options.logger.warn({ err: error, taskId: task.id }, "Could not put a task back");
      return false;
    }
    this.takenBack.delete(key);
    this.sent.delete(key);
    this.tracks.delete(agentId);
    return true;
  }

  private parseKeyIsNudge(key: string): boolean {
    return key.endsWith(":nudge");
  }

  /**
   * A turn of the task failed. For want of credentials (the provider's code, or its own wording
   * of it) the task goes back to the front and the Bot waits, longer each time up to 5 minutes and
   * at once when a provider changes; it is never failed for that. Any other error fails the task.
   */
  private async failTurn(task: StoredBotTask, error: string, auth: boolean): Promise<void> {
    if (auth || AUTH_FAILURE.test(error)) {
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
    const now = this.options.now();
    this.botOfAgent.set(agentId, task.botId);
    this.tracks.set(
      agentId,
      nudge
        ? foldTurnEvent(this.tracks.get(agentId) ?? freshTurnTrack(now), {
            kind: "reminderSent",
            now,
          })
        : freshTurnTrack(now),
    );
    try {
      const result = await this.options.runtime.send({
        agentId,
        messageId: nudge ? nudgeMessageId(task) : taskMessageId(task),
        taskId: task.id,
        title: `#${task.number} ${task.title}`,
        text: nudge ? buildNudgeMessage(task) : buildTaskMessage(task),
        beforeDispatch: () => this.messageDispatched(agentId),
        onAdmitted: () =>
          this.messageAdmitted(agentId, nudge ? nudgeMessageId(task) : taskMessageId(task)),
        onHandedBack: () =>
          this.messageHandedBack(agentId, nudge ? nudgeMessageId(task) : taskMessageId(task)),
      });
      this.sent.add(key);
      if (result === "already_delivered") {
        // An earlier process delivered it; the turn it started died with that process.
        this.tracks.set(agentId, restoredTurnTrack());
        await this.options.store.markDelivered(task.id, { attempts: task.attempts, nudge });
        this.poke();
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
