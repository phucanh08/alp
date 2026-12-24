import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { MessageReceipts } from "../../../message-receipts/index.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
  type AgentMessageDelivery,
} from "../../agent-messages/index.js";
import { BotTaskDispatcher } from "./dispatcher.js";
import { BotTaskResultNotifier, createBotTaskResultRuntime } from "./result-delivery.js";
import { createBotTaskRuntime } from "./runtime.js";
import { BotTaskStore } from "./store.js";

const logger = pino({ level: "silent" });

/**
 * The real message queue, receipts and runtime under the dispatcher: only the provider (a turn
 * that runs or not) and the clock are made up. A "restart" opens a second queue over the same
 * saved messages and receipts.
 */
describe("a Bot task through the real agent message queue", () => {
  let alpHome: string;
  let receiptsDir: string;
  let savedQueue: ReturnType<typeof createMemoryAgentMessageQueueStore>;
  let store: BotTaskStore;
  let busy: boolean;
  let dispatched: Array<{ ids: readonly string[]; text: string }>;
  let timers: Array<{ at: number; cb: () => void; done: boolean }>;
  let time: number;
  let delivery: AgentMessageDelivery;
  let dispatcher: BotTaskDispatcher;
  let n: number;
  const opened: AgentMessageDelivery[] = [];

  const schedule = (delayMs: number, cb: () => void) => {
    const timer = { at: time + delayMs, cb, done: false };
    timers.push(timer);
    return () => {
      timer.done = true;
    };
  };
  const advance = async (ms: number) => {
    time += ms;
    for (const timer of timers.filter((t) => !t.done && t.at <= time)) {
      timer.done = true;
      timer.cb();
    }
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  /** One daemon process: its queue, runtime and dispatcher, over the shared saved state. */
  async function openDaemon() {
    const receipts = new MessageReceipts(receiptsDir);
    const queue = createAgentMessageDelivery({
      store: savedQueue,
      schedule,
      isRunning: () => busy,
      dispatch: async (request) => {
        const batch = (await queue.list(request.recipientId)).items
          .filter((item) => request.messageIds.includes(item.id))
          .map((item) => item.text);
        // The provider takes the prompt: the queue then counts it as delivered.
        if (!request.admit()) return "turn_started";
        dispatched.push({ ids: request.messageIds, text: batch.join("\n") });
        busy = true;
        return "turn_started";
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint)
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        await dispatcher.delivered(recipientId, id);
      },
      onError: (error) => {
        throw error;
      },
    });
    opened.push(queue);
    delivery = queue;
    const runtime = createBotTaskRuntime({
      openAgent: async () => ({ kind: "blocked", reason: "no_ready_provider" }),
      agentManager: {
        hasInFlightRun: () => busy,
        hasPendingPermissions: () => false,
        getAgentWaitingOn: () => 0,
        hasPendingWakeup: () => false,
      },
      agentStorage: {
        listActive: async () =>
          [
            {
              id: "agent-1",
              createdAt: "2026-01-01T00:00:00Z",
              metadata: { "alp.bot": "personal-assistant" },
              labels: {},
            },
          ] as never,
      },
      messages: () => queue,
      receipts: () => receipts,
    });
    dispatcher = new BotTaskDispatcher({
      store,
      runtime,
      logger,
      now: () => time,
      schedule,
      settleMs: 3000,
    });
    await queue.start();
    return { queue, dispatcher };
  }

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-integration-", { cleanup: "manual" });
    receiptsDir = createTempDirSync("bot-task-receipts-", { cleanup: "manual" });
    savedQueue = createMemoryAgentMessageQueueStore();
    n = 1;
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    busy = false;
    dispatched = [];
    timers = [];
    time = 0;
  });
  afterEach(async () => {
    for (const queue of opened.splice(0)) await queue.close();
    removeTempDirSync(alpHome);
    removeTempDirSync(receiptsDir);
  });

  const dispatchedIds = () => dispatched.map((entry) => entry.ids);
  const add = (title: string) =>
    store.create({ botId: "default", title, createdBy: { kind: "user" } });

  it("waits behind the user's running chat turn, then arrives once and is marked delivered", async () => {
    await openDaemon();
    busy = true; // the user is mid-chat with the Bot
    await add("one");
    await dispatcher.reconcile();
    await advance(60_000);
    expect(dispatched).toEqual([]);
    expect((await store.getStored("t1"))?.run?.delivered).toBe(false);

    busy = false; // the chat turn ends; the queue drains
    delivery.notifyTurnEnded("agent-1");
    await advance(3000);
    await vi.waitFor(async () => expect((await store.getStored("t1"))?.run?.delivered).toBe(true));
    expect(dispatched.map((entry) => entry.ids)).toEqual([["bot-task:t1:1"]]);
    expect(dispatched[0]?.text).toContain("Task #1");
  });

  it("does not hand the task over again when the daemon restarts before the queue delivered it", async () => {
    await openDaemon();
    busy = true;
    await add("one");
    await dispatcher.reconcile();
    expect((await delivery.list("agent-1")).items.map((item) => item.id)).toEqual([
      "bot-task:t1:1",
    ]);
    await delivery.close();

    // Restart: the queue restores the saved message, and the dispatcher finds the task running.
    busy = false;
    await openDaemon();
    await dispatcher.start();
    await advance(3000);
    // The queue dispatches on its own clock: wait for it instead of reading right after the advance.
    await vi.waitFor(() => expect(dispatchedIds()).toEqual([["bot-task:t1:1"]]));
    await vi.waitFor(async () => expect((await delivery.list("agent-1")).items).toEqual([]));
    expect((await store.getStored("t1"))?.attempts).toBe(1);
  });

  it("does not hand the task over again when the daemon restarts after the Bot already got it", async () => {
    await openDaemon();
    await add("one");
    await dispatcher.reconcile();
    await advance(3000);
    await vi.waitFor(async () => expect((await store.getStored("t1"))?.run?.delivered).toBe(true));
    expect(dispatched).toHaveLength(1);
    await delivery.close();

    // Restart while the store still says running and delivered: the turn died with the process.
    busy = false;
    await openDaemon();
    await dispatcher.start();
    await vi.waitFor(async () => {
      await advance(1000);
      expect(dispatched).toHaveLength(2);
    });
    // One reminder, never the task itself again.
    expect(dispatched.map((entry) => entry.ids)).toEqual([
      ["bot-task:t1:1"],
      ["bot-task-nudge:t1:1"],
    ]);
  });

  it("reads the receipt when the daemon died between completing it and updating the task", async () => {
    await openDaemon();
    await add("one");
    await dispatcher.reconcile();
    await advance(3000);
    await vi.waitFor(async () => expect((await store.getStored("t1"))?.run?.delivered).toBe(true));
    await delivery.close();
    // Undo the store's side only: the receipt stays completed, as after that crash.
    const file = join(alpHome, "bots", "tasks.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.tasks[0].run.delivered = false;
    writeFileSync(file, JSON.stringify(saved));

    busy = false;
    await openDaemon();
    await dispatcher.start();
    await vi.waitFor(async () => expect((await store.getStored("t1"))?.run?.delivered).toBe(true));
    // The Bot was not given the task a second time.
    expect(dispatched.map((entry) => entry.ids)).toEqual([["bot-task:t1:1"]]);
  });
});

/**
 * The result of a task going back to the Main that gave it, through the real queue and receipts.
 * Only the provider (is the Main in a turn?) and the clock are made up. A "restart" opens a second
 * queue and notifier over the same saved messages, receipts and tasks.
 */
describe("a Bot task result through the real agent message queue", () => {
  let alpHome: string;
  let receiptsDir: string;
  let savedQueue: ReturnType<typeof createMemoryAgentMessageQueueStore>;
  let store: BotTaskStore;
  let mainBusy: boolean;
  let mainArchived: boolean;
  let reachedMain: Array<{ ids: readonly string[]; text: string }>;
  let timers: Array<{ at: number; cb: () => void; done: boolean }>;
  let time: number;
  let delivery: AgentMessageDelivery;
  let notifier: BotTaskResultNotifier;
  let crashBeforeMark: boolean;
  const opened: AgentMessageDelivery[] = [];

  const schedule = (delayMs: number, cb: () => void) => {
    const timer = { at: time + delayMs, cb, done: false };
    timers.push(timer);
    return () => {
      timer.done = true;
    };
  };
  const advance = async (ms: number) => {
    time += ms;
    for (const timer of timers.filter((t) => !t.done && t.at <= time)) {
      timer.done = true;
      timer.cb();
    }
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  async function openDaemon() {
    const receipts = new MessageReceipts(receiptsDir);
    const queue = createAgentMessageDelivery({
      store: savedQueue,
      schedule,
      isRunning: () => mainBusy,
      dispatch: async (request) => {
        const batch = (await queue.list(request.recipientId)).items
          .filter((item) => request.messageIds.includes(item.id))
          .map((item) => item.text);
        if (!request.admit()) return "turn_started";
        reachedMain.push({ ids: request.messageIds, text: batch.join("\n") });
        mainBusy = true;
        return "turn_started";
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint)
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        // A crash here: the Main has the message and the receipt says so, the task is not marked.
        if (crashBeforeMark) return;
        await notifier.delivered(recipientId, id);
      },
      onError: (error) => {
        throw error;
      },
    });
    opened.push(queue);
    delivery = queue;
    notifier = new BotTaskResultNotifier({
      store,
      runtime: createBotTaskResultRuntime({
        agentStorage: {
          get: async () =>
            ({ id: "main-1", archivedAt: mainArchived ? "2026-01-02" : null }) as never,
        },
        messages: () => queue,
        receipts: () => receipts,
      }),
      logger,
      schedule,
    });
    await queue.start();
  }

  const botEnds = async (report: Parameters<BotTaskStore["report"]>[2]) => {
    const running = await store.claimNext("default", "bot-agent");
    await store.report("default", running!.id, report);
    return running!.id;
  };
  const state = async (id: string) => (await store.getStored(id))?.resultDelivery?.state;
  let n: number;

  beforeEach(async () => {
    alpHome = createTempDirSync("bot-result-integration-", { cleanup: "manual" });
    receiptsDir = createTempDirSync("bot-result-receipts-", { cleanup: "manual" });
    savedQueue = createMemoryAgentMessageQueueStore();
    n = 1;
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    mainBusy = false;
    mainArchived = false;
    crashBeforeMark = false;
    reachedMain = [];
    timers = [];
    time = 0;
    await store.create({
      botId: "default",
      title: "build",
      createdBy: { kind: "agent", agentId: "main-1" },
    });
  });
  afterEach(async () => {
    for (const queue of opened.splice(0)) await queue.close();
    notifier?.close();
    removeTempDirSync(alpHome);
    removeTempDirSync(receiptsDir);
  });

  it("waits behind the Main's running turn, then arrives once and is marked delivered", async () => {
    await openDaemon();
    mainBusy = true;
    const id = await botEnds({ status: "done", text: "built" });
    await notifier.reconcile();
    await advance(60_000);
    expect(reachedMain).toEqual([]);
    expect(await state(id)).toBe("pending");

    mainBusy = false;
    delivery.notifyTurnEnded("main-1");
    await advance(3000);
    await vi.waitFor(async () => expect(await state(id)).toBe("delivered"));
    expect(reachedMain.map((entry) => entry.ids)).toEqual([[`bot-task-result:${id}:1`]]);
    expect(reachedMain[0]?.text).toContain("built");
    // Looking again sends nothing more.
    await notifier.reconcile();
    await advance(60_000);
    expect(reachedMain).toHaveLength(1);
  });

  it("reaches the Main once when the daemon restarts while the result waits in the queue", async () => {
    await openDaemon();
    mainBusy = true;
    const id = await botEnds({ status: "done", text: "built" });
    await notifier.reconcile();
    expect((await delivery.list("main-1")).items.map((item) => item.id)).toEqual([
      `bot-task-result:${id}:1`,
    ]);
    await delivery.close();

    mainBusy = false;
    await openDaemon();
    await notifier.start();
    await advance(3000);
    await vi.waitFor(async () => expect(await state(id)).toBe("delivered"));
    expect(reachedMain.map((entry) => entry.ids)).toEqual([[`bot-task-result:${id}:1`]]);
  });

  it("reaches the Main once when the daemon died between the receipt and the mark in the task", async () => {
    await openDaemon();
    const id = await botEnds({ status: "done", text: "built" });
    crashBeforeMark = true;
    await notifier.reconcile();
    await advance(3000);
    await vi.waitFor(() => expect(reachedMain).toHaveLength(1));
    expect(await state(id)).toBe("pending");
    await delivery.close();

    crashBeforeMark = false;
    mainBusy = false;
    await openDaemon();
    await notifier.start();
    await vi.waitFor(async () => expect(await state(id)).toBe("delivered"));
    await advance(60_000);
    expect(reachedMain).toHaveLength(1);
  });

  it("does not wake an archived Main: the result ends as recipient_closed", async () => {
    await openDaemon();
    mainArchived = true;
    const id = await botEnds({ status: "done", text: "built" });
    await notifier.reconcile();
    await advance(60_000);
    expect(reachedMain).toEqual([]);
    expect(await state(id)).toBe("recipient_closed");
    expect((await delivery.list("main-1")).items).toEqual([]);
  });
});
