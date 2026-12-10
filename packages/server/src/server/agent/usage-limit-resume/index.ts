import { randomUUID } from "node:crypto";
import { isDelegatedAgent } from "@alp/protocol/agent-labels";
import type { UsageWindow } from "@alp/plugin/server/usage";
import type { Logger } from "pino";
import { fingerprintRequest, type MessageReceipts } from "../../message-receipts/index.js";
import {
  isAutomatedPrompt,
  parsePromptMessages,
  type AgentMessageDelivery,
} from "../agent-messages/index.js";
import type { AgentPromptInput, AgentStreamEvent, AgentUsageLimit } from "../agent-sdk-types.js";
import type {
  DaemonBackgroundWorkInput,
  DaemonBackgroundWorkKey,
} from "../background-work/index.js";
import type { UsageLimitResumeRecord, UsageLimitResumeStore } from "./store.js";

export { createJsonUsageLimitResumeStore, type UsageLimitResumeStore } from "./store.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Providers round the reset and their clocks differ from this one. */
const RESET_MARGIN_MS = MINUTE_MS;
/** A reset this close, after a continuation already failed, may be one that never moves. */
const DISTANT_RESET_MS = 5 * MINUTE_MS;
/** No plan window is longer than a month. */
const LONGEST_WINDOW_MS = 45 * 24 * HOUR_MS;
/** Node timers stand still while the machine sleeps, so the wall clock is read this often. */
const CLOCK_CHECK_MS = MINUTE_MS;
/** Agents that resume together start this far apart. */
const STAGGER_MS = 10_000;
const BUSY_RETRY_MS = 5_000;
/** A continuation still queued on an idle agent after this long was refused. */
const STUCK_MS = 3 * MINUTE_MS;
/**
 * Waits after a continuation that failed for another reason before doing anything, as when a
 * machine wakes up without a network. Kept short: the error is the user's to see after that.
 */
const FAILURE_RETRIES_MS = [2 * MINUTE_MS, 10 * MINUTE_MS, 30 * MINUTE_MS];
const FIRST_RETRY_MS = 30 * MINUTE_MS;
const LONGEST_RETRY_MS = 24 * HOUR_MS;
/** With the delays above, the last attempt comes after more than a week: one weekly window. */
const MAX_FRUITLESS = 12;

const MESSAGE_PREFIX = "usage-limit-resume:";

export type UsageLimitResumeEnd =
  /** A person sent a prompt. */
  | "prompted"
  /** A turn succeeded, so the limit no longer holds. */
  | "recovered"
  /** The continuation's turn ended. */
  | "resumed"
  | "stopped"
  | "canceled"
  | "removed"
  | "gave_up";

/** Ends after which no turn follows, so whoever awaits the agent's outcome gets no other event. */
export function leavesWorkUnfinished(reason: UsageLimitResumeEnd): boolean {
  return (
    reason === "stopped" || reason === "canceled" || reason === "removed" || reason === "gave_up"
  );
}

interface LimitedAgent {
  id: string;
  provider: string;
  labels: Record<string, string>;
  internal?: boolean;
  owner?: unknown;
}

interface TurnEnd {
  event: Extract<AgentStreamEvent, { type: "turn_completed" | "turn_failed" | "turn_canceled" }>;
  /** Null when the provider refused the prompt before a turn existed. */
  startedAt: Date | null;
}

/** What `AgentManager` reports, before any subscriber hears of it. */
export interface UsageLimitTurns {
  promptAccepted(agentId: string, prompt: AgentPromptInput): void;
  turnEnded(agent: LimitedAgent, turn: TurnEnd): Promise<void>;
  /** The running turn replied or used a tool. */
  turnWorked(agentId: string): void;
  /** Stop was pressed, with or without a running turn. */
  stopped(agentId: string): void;
  /** The agent's last turn hit a limit and it continues by itself. */
  isWaiting(agentId: string): boolean;
}

export interface UsageLimitResume extends UsageLimitTurns {
  /** Reads the saved waits. Call it before anything can prompt an agent. */
  restore(): Promise<void>;
  /** Sends what is due from here on. The agent message queue must be running. */
  start(): Promise<void>;
  /** The wait an agent is in, or null. `id` stays the same until the wait ends. */
  waitOf(agentId: string): { id: string; resumeAt: string } | null;
  observeUsage(provider: string, windows: readonly UsageWindow[]): void;
  /** The agent was archived or deleted. */
  remove(agentId: string): Promise<void>;
  onEnded(listener: (agentId: string, reason: UsageLimitResumeEnd) => void): () => void;
  close(): Promise<void>;
}

interface Dependencies {
  store: UsageLimitResumeStore;
  logger: Logger;
  messages(): Pick<AgentMessageDelivery, "enqueue" | "withdrawPending">;
  receipts(): Pick<MessageReceipts, "accept">;
  backgroundWork: {
    setDaemonBackgroundWork(input: DaemonBackgroundWorkInput): void;
    removeDaemonBackgroundWork(key: DaemonBackgroundWorkKey): void;
  };
  /** Still exists, is not archived and has no parent. */
  mayResume(agentId: string): Promise<boolean>;
  isBusy(agentId: string): boolean;
  /** Resolves once restart recovery has sent or dropped this agent's own resume. */
  waitForRestartRecovery?(agentId: string): Promise<void>;
  now?(): number;
  setTimer?(delayMs: number, callback: () => void): () => void;
}

function messageIdOf(record: UsageLimitResumeRecord): string {
  return `${MESSAGE_PREFIX}${record.id}:${record.round}`;
}

function retryDelay(fruitless: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** fruitless, LONGEST_RETRY_MS);
}

function continuationText(record: UsageLimitResumeRecord): string {
  return [
    record.resetsAt
      ? "The usage limit that ended your last turn has reset."
      : "The usage limit that ended your last turn may have reset.",
    "Continue the unfinished work from where it stopped. Check the current state first: some of it may already be done, and files, agents or background work may have changed while you waited.",
    "If the last message from the user has no answer yet, answer it now. If nothing is left to do, say so in one sentence.",
  ].join("\n\n");
}

/**
 * Continues a top-level agent whose turn a usage limit ended, once the limit resets.
 *
 * Memory decides and the file only has to survive a restart, so every rule below runs
 * synchronously. The continuation is a message in the agent's saved queue under an id derived from
 * the record: the queue and its delivery receipts make sending it again the same message.
 */
export function createUsageLimitResume(deps: Dependencies): UsageLimitResume {
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    });
  const records = new Map<string, UsageLimitResumeRecord>();
  /** When a `sent` record was handed to the queue by this process. */
  const sentAt = new Map<string, number>();
  /** Agents whose running turn did something. */
  const worked = new Set<string>();
  const usedUpWindows = new Map<string, readonly UsageWindow[]>();
  const endListeners = new Set<(agentId: string, reason: UsageLimitResumeEnd) => void>();
  let saving = Promise.resolve();
  let sending: Promise<void> | undefined;
  let nextSendAt = 0;
  let cancelTimer: (() => void) | undefined;
  let started = false;
  let closed = false;

  function save(): Promise<void> {
    saving = saving
      .then(() => deps.store.save([...records.values()]))
      .catch((err) => deps.logger.error({ err }, "Could not save usage limit resumes"));
    return saving;
  }

  function workKey(record: UsageLimitResumeRecord): DaemonBackgroundWorkKey {
    return { agentId: record.agentId, namespace: "usage-limit", id: record.id };
  }

  function publish(record: UsageLimitResumeRecord): void {
    if (record.phase === "running") {
      deps.backgroundWork.removeDaemonBackgroundWork(workKey(record));
      return;
    }
    deps.backgroundWork.setDaemonBackgroundWork({
      ...workKey(record),
      kind: "usage-limit",
      // Clients that know the kind show their own text.
      description: "Usage limit reached. Continues by itself after the reset.",
      startedAt: record.limitedAt,
      resumesAt: record.resumeAt,
      stop: async () => {
        if (records.get(record.agentId)?.id !== record.id)
          throw new Error("Background work is no longer available to stop");
        await end(record.agentId, "canceled");
      },
    });
  }

  function put(record: UsageLimitResumeRecord): Promise<void> {
    records.set(record.agentId, record);
    publish(record);
    arm();
    return save();
  }

  function withdraw(record: UsageLimitResumeRecord): void {
    sentAt.delete(record.agentId);
    // Also takes back one whose dispatch began, as long as the provider has not got it yet.
    deps
      .messages()
      .withdrawPending(record.agentId, (source) => source.kind === "usage-limit-reset");
  }

  function end(agentId: string, reason: UsageLimitResumeEnd): Promise<void> {
    const record = records.get(agentId);
    if (!record) return saving;
    records.delete(agentId);
    deps.backgroundWork.removeDaemonBackgroundWork(workKey(record));
    if (record.phase === "sent") withdraw(record);
    deps.logger.info({ agentId, reason }, "Usage limit wait ended");
    for (const listener of endListeners) listener(agentId, reason);
    arm();
    return save();
  }

  /** The reset of the account's used-up windows, for a limit that did not name its own. */
  function knownReset(provider: string): string | null {
    const resets = (usedUpWindows.get(provider) ?? []).flatMap((window) =>
      window.resetsAt && Date.parse(window.resetsAt) > now() ? [window.resetsAt] : [],
    );
    return resets.sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;
  }

  function resetOf(provider: string, limit: AgentUsageLimit): string | null {
    const resetsAt = limit.resetsAt ?? knownReset(provider);
    if (!resetsAt) return null;
    const time = Date.parse(resetsAt);
    if (Number.isNaN(time) || time > now() + LONGEST_WINDOW_MS) return null;
    return new Date(time).toISOString();
  }

  function resumeTime(resetsAt: string | null, fruitless: number): string {
    const reset = resetsAt ? Date.parse(resetsAt) : null;
    if (reset === null) return new Date(now() + retryDelay(fruitless)).toISOString();
    if (reset > now() + DISTANT_RESET_MS) return new Date(reset + RESET_MARGIN_MS).toISOString();
    const earliest = now() + (fruitless > 0 ? retryDelay(fruitless - 1) : RESET_MARGIN_MS);
    return new Date(Math.max(reset + RESET_MARGIN_MS, earliest)).toISOString();
  }

  /** The continuation did not get its work done. Wait again, or give up after too many. */
  function waitAgain(
    record: UsageLimitResumeRecord,
    resetsAt: string | null,
    fruitless: number,
  ): Promise<void> {
    if (fruitless >= MAX_FRUITLESS) return end(record.agentId, "gave_up");
    return put({
      ...record,
      phase: "waiting",
      round: record.round + 1,
      resetsAt,
      resumeAt: resumeTime(resetsAt, fruitless),
      fruitless,
      failures: 0,
    });
  }

  /** The continuation failed for another reason than the limit, without doing any work. */
  function retryFailed(
    record: UsageLimitResumeRecord,
    lastResort: UsageLimitResumeEnd,
  ): Promise<void> {
    const delay = FAILURE_RETRIES_MS[record.failures];
    if (delay === undefined) return end(record.agentId, lastResort);
    return put({
      ...record,
      phase: "waiting",
      round: record.round + 1,
      resumeAt: new Date(now() + delay).toISOString(),
      failures: record.failures + 1,
    });
  }

  function limited(agent: LimitedAgent, limit: AgentUsageLimit): Promise<void> {
    const record = records.get(agent.id);
    const resetsAt = resetOf(agent.provider, limit);
    if (!record) {
      return put({
        id: randomUUID(),
        agentId: agent.id,
        limitedAt: new Date(now()).toISOString(),
        resetsAt,
        resumeAt: resumeTime(resetsAt, 0),
        phase: "waiting",
        round: 0,
        fruitless: 0,
        failures: 0,
      });
    }
    if (record.phase === "running") {
      return waitAgain(record, resetsAt, worked.has(agent.id) ? 0 : record.fruitless + 1);
    }
    // An automated prompt met the same limit. It does not push an unknown reset further away.
    if (record.phase === "sent") withdraw(record);
    const moved = resetsAt !== null && resetsAt !== record.resetsAt;
    if (!moved && record.phase === "waiting") return saving;
    return put({
      ...record,
      phase: "waiting",
      round: record.phase === "sent" ? record.round + 1 : record.round,
      resetsAt: resetsAt ?? record.resetsAt,
      resumeAt: moved ? resumeTime(resetsAt, record.fruitless) : resumeTime(record.resetsAt, 1),
    });
  }

  function endedOtherwise(
    record: UsageLimitResumeRecord,
    { event, startedAt }: TurnEnd,
  ): Promise<void> {
    if (record.phase === "running") {
      // Refused before a turn existed: the message goes back to the queue, held.
      if (event.type === "turn_failed" && !startedAt) return put({ ...record, phase: "sent" });
      // The turn itself failed, so after the last retry its own error is what the user sees.
      if (event.type === "turn_failed" && !worked.has(record.agentId))
        return retryFailed(record, "resumed");
      return end(record.agentId, "resumed");
    }
    if (event.type !== "turn_completed" || record.phase === "sent") return saving;
    // A turn that started under the limit and succeeded shows the limit was lifted early. One
    // that started after the reset answered something else; the unfinished work is still owed.
    const began = startedAt?.getTime() ?? now();
    const beforeReset = !record.resetsAt || began < Date.parse(record.resetsAt);
    return beforeReset ? end(record.agentId, "recovered") : saving;
  }

  function arm(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    // A send in progress sets the next timer when it is done.
    if (!started || closed || sending) return;
    const due = [...records.values()].flatMap((record) => {
      if (record.phase === "waiting") return [Date.parse(record.resumeAt)];
      if (record.phase === "sent") return [(sentAt.get(record.agentId) ?? now()) + STUCK_MS];
      return [];
    });
    if (!due.length) return;
    const next = Math.max(Math.min(...due), nextSendAt) - now();
    cancelTimer = setTimer(Math.min(Math.max(next, 0), CLOCK_CHECK_MS), tick);
  }

  function tick(): void {
    if (closed || sending) return;
    sending = sendNext()
      .catch((err) => {
        deps.logger.error({ err }, "Could not continue an agent after its usage limit");
        nextSendAt = now() + CLOCK_CHECK_MS;
      })
      .finally(() => {
        sending = undefined;
        arm();
      });
  }

  async function retryRefused(): Promise<void> {
    for (const record of records.values()) {
      const handedOver = sentAt.get(record.agentId);
      if (record.phase !== "sent" || handedOver === undefined) continue;
      if (now() < handedOver + STUCK_MS) continue;
      if (deps.isBusy(record.agentId)) {
        sentAt.set(record.agentId, now());
        continue;
      }
      withdraw(record);
      await retryFailed(record, "gave_up");
    }
  }

  /** Sends at most one continuation, so agents that are due together start apart. */
  async function sendNext(): Promise<void> {
    await retryRefused();
    if (now() < nextSendAt) return;
    const due = [...records.values()]
      .filter((record) => record.phase === "waiting" && Date.parse(record.resumeAt) <= now())
      .sort((left, right) => Date.parse(left.resumeAt) - Date.parse(right.resumeAt));
    for (const record of due) {
      if (!(await deps.mayResume(record.agentId))) {
        await end(record.agentId, "removed");
        continue;
      }
      // Read last: a prompt, a Stop or another turn may have come in between.
      if (closed || records.get(record.agentId) !== record || deps.isBusy(record.agentId)) continue;
      nextSendAt = now() + STAGGER_MS;
      const next: UsageLimitResumeRecord = { ...record, phase: "sent" };
      await put(next);
      await send(next);
      return;
    }
    if (due.length) nextSendAt = now() + BUSY_RETRY_MS;
  }

  async function send(record: UsageLimitResumeRecord): Promise<void> {
    const { agentId } = record;
    if (records.get(agentId) !== record) return;
    sentAt.set(agentId, now());
    const messageId = messageIdOf(record);
    const request = { kind: "usage-limit-reset", messageId };
    let admitted = false;
    await deps.receipts().accept({
      agentId,
      messageId,
      request,
      admit: async () => {
        admitted = true;
        await deps.messages().enqueue({
          recipientId: agentId,
          messageId,
          fingerprint: fingerprintRequest(request),
          source: { kind: "usage-limit-reset" },
          text: continuationText(record),
          unarchive: false,
        });
      },
    });
    const current = records.get(agentId);
    const isCurrent =
      current?.id === record.id && (current.phase === "running" || current.round === record.round);
    if (!isCurrent) {
      // The wait ended or started over while the message was being saved.
      withdraw(record);
      return;
    }
    // The receipt shows an earlier process delivered it, and that process is gone with its turn.
    if (!admitted) await end(agentId, "resumed");
  }

  async function resumeRestored(): Promise<void> {
    for (const record of records.values()) {
      if (!(await deps.mayResume(record.agentId))) await end(record.agentId, "removed");
      // Read again: a queued prompt may have ended or started it since.
      else if (records.get(record.agentId) === record) publish(record);
    }
    for (const record of records.values()) {
      if (record.phase !== "sent") continue;
      sentAt.set(record.agentId, now());
      // Restart recovery may be sending this agent its own resume, which ends the record.
      void Promise.resolve(deps.waitForRestartRecovery?.(record.agentId))
        .then(() => (closed ? undefined : send(record)))
        .catch((err) =>
          deps.logger.error({ err, agentId: record.agentId }, "Could not resend a continuation"),
        );
    }
  }

  return {
    async restore() {
      try {
        for (const record of await deps.store.load()) {
          // The turn of a running continuation died with the last process.
          if (record.phase !== "running") records.set(record.agentId, record);
        }
      } catch (err) {
        deps.logger.error({ err }, "Could not restore usage limit resumes");
      }
    },
    async start() {
      try {
        await resumeRestored();
      } catch (err) {
        deps.logger.error({ err }, "Could not resume usage limit waits");
      }
      started = true;
      arm();
    },
    promptAccepted(agentId, prompt) {
      const record = records.get(agentId);
      if (!record || closed) return;
      if (!isAutomatedPrompt(prompt)) {
        void end(agentId, "prompted");
        return;
      }
      const ownPrefix = `${MESSAGE_PREFIX}${record.id}:`;
      if (!parsePromptMessages(prompt)?.some((message) => message.id.startsWith(ownPrefix))) return;
      worked.delete(agentId);
      void put({ ...record, phase: "running" });
    },
    async turnEnded(agent, turn) {
      if (closed) return;
      const limit = turn.event.type === "turn_failed" ? turn.event.usageLimit : undefined;
      const topLevel = !agent.internal && !agent.owner && !isDelegatedAgent(agent);
      const record = records.get(agent.id);
      if (limit && topLevel) await limited(agent, limit);
      else if (record) await endedOtherwise(record, turn);
      worked.delete(agent.id);
    },
    turnWorked(agentId) {
      if (records.has(agentId)) worked.add(agentId);
    },
    stopped(agentId) {
      if (!closed) void end(agentId, "stopped");
    },
    isWaiting(agentId) {
      const record = records.get(agentId);
      return record !== undefined && record.phase !== "running";
    },
    waitOf(agentId) {
      const record = records.get(agentId);
      return record && record.phase !== "running"
        ? { id: record.id, resumeAt: record.resumeAt }
        : null;
    },
    observeUsage(provider, windows) {
      usedUpWindows.set(
        provider,
        windows.filter((window) => (window.usedPct ?? 0) >= 100),
      );
    },
    async remove(agentId) {
      if (!closed) await end(agentId, "removed");
    },
    onEnded(listener) {
      endListeners.add(listener);
      return () => endListeners.delete(listener);
    },
    async close() {
      closed = true;
      cancelTimer?.();
      await sending;
      await saving;
    },
  };
}
