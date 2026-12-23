import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { AUTH_FAILURE, BotTaskDispatcher, type BotTaskRuntime } from "./dispatcher.js";
import { BotTaskService } from "./service.js";
import { BotTaskStore } from "./store.js";

const logger = pino({ level: "silent" });
const user = { kind: "user" } as const;

interface SentMessage {
  agentId: string;
  messageId: string;
  text: string;
  title: string;
}

/** The daemon's side of the dispatcher, with a clock the test moves and agents it controls. */
const whoGot = (entry: SentMessage): string => `${entry.agentId} ${entry.messageId}`;
const isCancelNotice = (entry: SentMessage): boolean =>
  entry.messageId.startsWith("bot-task-cancel");
const agentOf = (entry: SentMessage): string => entry.agentId;
const ticks = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i += 1) await Promise.resolve();
};
const noteBot = (events: string[]) => (botId: string) => {
  events.push(botId);
};

class Harness {
  time = 1_000_000;
  agents = new Map<string, string | null>([["default", "agent-1"]]);
  blocked = new Set<string>();
  turnRunning = new Set<string>();
  waiting = new Set<string>();
  interrupted: string[] = [];
  sent: SentMessage[] = [];
  /** Message ids an earlier process already delivered. */
  deliveredBefore = new Set<string>();
  failSends = 0;
  withdrawn: string[] = [];
  /** Messages whose receipt says the agent took them. */
  receipts = new Set<string>();
  /** While set, a sent message waits in the queue: `dispatch(id)` hands it to the provider. */
  holdDispatch = false;
  private queued = new Map<string, (() => void) | undefined>();
  private admitHooks = new Map<string, (() => void) | undefined>();
  private handedBackHooks = new Map<string, (() => void) | undefined>();
  /** The provider admits the message (the queue can no longer take it back). */
  admit(messageId: string) {
    this.admitHooks.get(messageId)?.();
  }
  /** The queue gives the message back (the dispatch failed); it waits in the queue again. */
  handBack(messageId: string) {
    this.handedBackHooks.get(messageId)?.();
  }
  textOf(messageId: string): string {
    return this.sent.find((entry) => entry.messageId === messageId)?.text ?? "";
  }
  dispatch(messageId: string) {
    this.queued.get(messageId)?.();
    this.queued.delete(messageId);
  }
  /** What `withdraw` answers: false is a message the provider already admitted. */
  withdrawResult: boolean | "throws" = true;
  stopHook: ((agentId: string) => void) | null = null;
  /** What the daemon would do to open an agent: null opens one, a string is why it cannot. */
  cannotOpen: string | null = "no_ready_provider";
  openCalls: string[] = [];
  openThrows = false;
  /** Runs while the daemon is opening an agent, before it answers. */
  duringOpen: (() => Promise<void>) | null = null;
  timers: Array<{ at: number; callback: () => void; cancelled: boolean }> = [];
  runtime: BotTaskRuntime = {
    findAgent: async (botId) => this.agents.get(botId) ?? null,
    isBlocked: (agentId) => this.blocked.has(agentId),
    isTurnRunning: (agentId) => this.turnRunning.has(agentId),
    hasWaitingWork: (agentId) => this.waiting.has(agentId),
    interrupt: async (agentId) => {
      this.interrupted.push(agentId);
      // The daemon's interrupt goes through `cancelAgentRun`, which tells the stop listeners.
      this.stopHook?.(agentId);
    },
    wasDelivered: async (_agentId, messageId) => this.receipts.has(messageId),
    withdraw: async (_agentId, messageId) => {
      if (this.withdrawResult === "throws") throw new Error("store down");
      if (this.withdrawResult) this.withdrawn.push(messageId);
      return this.withdrawResult;
    },
    openAgent: async (botId) => {
      this.openCalls.push(botId);
      await this.duringOpen?.();
      if (this.openThrows) throw new Error("provider exploded");
      if (this.cannotOpen !== null) return { kind: "blocked", reason: this.cannotOpen };
      const existing = this.agents.get(botId) ?? null;
      if (existing !== null) return { kind: "ready", agentId: existing, created: false };
      const agentId = `opened-${this.openCalls.length}`;
      this.agents.set(botId, agentId);
      return { kind: "ready", agentId, created: true };
    },
    send: async (message) => {
      if (this.failSends > 0) {
        this.failSends -= 1;
        throw new Error("queue unavailable");
      }
      if (this.deliveredBefore.has(message.messageId)) return "already_delivered";
      if (!this.sent.some((entry) => entry.messageId === message.messageId)) {
        this.sent.push({
          agentId: message.agentId,
          messageId: message.messageId,
          text: message.text,
          title: message.title,
        });
        this.admitHooks.set(message.messageId, message.onAdmitted);
        this.handedBackHooks.set(message.messageId, message.onHandedBack);
        if (this.holdDispatch) this.queued.set(message.messageId, message.beforeDispatch);
        else message.beforeDispatch?.();
      }
      return "sent";
    },
  };

  dispatcher(store: BotTaskStore, options: { settleMs?: number } = {}): BotTaskDispatcher {
    return new BotTaskDispatcher({
      store,
      runtime: this.runtime,
      logger,
      now: () => this.time,
      settleMs: options.settleMs ?? 3000,
      retryMs: 5000,
      openRetryMs: 30_000,
      openRetryMaxMs: 120_000,
      schedule: (delayMs, callback) => {
        const timer = { at: this.time + delayMs, callback, cancelled: false };
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
  }

  ids(): string[] {
    return this.sent.map((entry) => entry.messageId);
  }

  /** Moves the clock and runs what came due, one timer at a time. */
  async advance(ms: number, d: BotTaskDispatcher): Promise<void> {
    const target = this.time + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => !timer.cancelled && timer.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.cancelled = true;
      this.time = Math.max(this.time, due.at);
      due.callback();
      await d.reconcile();
      await d.settled();
    }
    this.time = target;
  }
}

describe("BotTaskDispatcher", () => {
  let alpHome: string;
  let h: Harness;
  let store: BotTaskStore;
  let d: BotTaskDispatcher;
  let n: number;

  const add = (title: string, botId = "default") => store.create({ botId, title, createdBy: user });
  const statuses = async (botId = "default") =>
    (await store.list(botId)).map((task) => `${task.title}:${task.status}`);
  /** The turn ends and the dispatcher has looked at it, as the daemon's event would have it. */
  const endTurn = async (
    agentId: string,
    outcome: Parameters<BotTaskDispatcher["turnEnded"]>[1],
  ) => {
    d.turnEnded(agentId, outcome);
    await d.reconcile();
  };
  /** The user presses Stop on a turn that began after the task was handed over. */
  const userStop = async (agentId: string) => {
    d.turnStarted(agentId);
    d.stopped(agentId);
    await endTurn(agentId, { kind: "canceled" });
  };
  const only = async (title: string) => (await store.list()).find((task) => task.title === title)!;

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-dispatcher-", { cleanup: "manual" });
    h = new Harness();
    n = 1;
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    d = h.dispatcher(store);
    h.stopHook = (agentId) => d.stopped(agentId);
  });
  afterEach(() => {
    d.close();
    removeTempDirSync(alpHome);
  });

  describe("a cancel that races the claim", () => {
    const serviceFor = () =>
      new BotTaskService({
        store,
        dispatcher: d,
        runtime: { withdraw: async (agentId, id) => void (await h.runtime.withdraw(agentId, id)) },
        hasBot: async () => true,
        logger: pino({ level: "silent" }),
      });
    /** The task message is on its way (sent, not withdrawn) after the cancel returned `cancelled`. */
    const messageStillLive = (id: string) => h.ids().includes(id) && !h.withdrawn.includes(id);

    it("does not send a task cancelled between the claim and the send", async () => {
      const service = serviceFor();
      await add("one");
      const claim = store.claimNext.bind(store);
      store.claimNext = async (...args) => {
        const claimed = await claim(...args);
        if (claimed) await service.cancel(claimed.id); // lands right after the claim
        return claimed;
      };
      await d.reconcile();
      expect((await only("one")).status).toBe("cancelled");
      expect(h.ids()).toEqual([]);
    });

    it("takes the message back when the cancel read the task as queued and the claim came before it wrote", async () => {
      const service = serviceFor();
      const one = await add("one");
      const read = store.getStored.bind(store);
      let first = true;
      store.getStored = async (id) => {
        const before = await read(id);
        if (first && before?.status === "queued") {
          first = false;
          await d.reconcile(); // the dispatcher claims and sends while the cancel is between its steps
        }
        return before;
      };
      const cancelled = await service.cancel(one.id);
      expect(cancelled.status).toBe("cancelled");
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect(h.withdrawn).toEqual(["bot-task:t1:1"]);
      expect(messageStillLive("bot-task:t1:1")).toBe(false);
    });

    it("never leaves a live message for a task whose cancel returned, at any interleaving", async () => {
      const dirs: string[] = [];
      for (let round = 0; round < 60; round += 1) {
        h = new Harness();
        n = 1;
        d.close();
        const dir = createTempDirSync("bot-race-", { cleanup: "manual" });
        dirs.push(dir);
        store = new BotTaskStore({ alpHome: dir, newId: () => `t${n++}` });
        d = h.dispatcher(store);
        h.stopHook = (agentId) => d.stopped(agentId);
        const service = serviceFor();
        const one = await add("one");
        const reconcileNow = () => d.reconcile();
        const cancelOne = () => service.cancel(one.id);
        const dispatching = ticks(round % 9).then(reconcileNow);
        const cancelling = ticks(Math.floor(round / 9)).then(cancelOne);
        const [, cancelled] = await Promise.all([dispatching, cancelling]);
        await d.settled();
        expect(cancelled.status).toBe("cancelled");
        const id = "bot-task:t1:1";
        const told = h.ids().includes("bot-task-cancel:t1:1");
        expect(messageStillLive(id) && !told, `round ${round}`).toBe(false);
        expect((await store.getStored(one.id))?.status).toBe("cancelled");
      }
      for (const dir of dirs) removeTempDirSync(dir);
    });
  });

  describe("one task at a time", () => {
    it("hands over the first task only, and does not send it twice", async () => {
      await add("one");
      await add("two");
      await add("three");
      await d.reconcile();
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect(await statuses()).toEqual(["one:running", "two:queued", "three:queued"]);
      expect(h.sent[0]?.title).toBe("#1 one");
    });

    it("runs the next task when the first waits for the user, and the answer jumps the queue", async () => {
      const one = await add("one");
      await add("two");
      await add("three");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await store.report("default", one.id, { status: "waiting_user", text: "Which env?" });
      await d.reconcile();
      expect(await statuses()).toEqual(["one:waiting_user", "two:running", "three:queued"]);

      await store.reply(one.id, "r1", "staging");
      await d.reconcile();
      // `two` is still the one running task.
      expect(await statuses()).toEqual(["two:running", "one:queued", "three:queued"]);

      await store.report("default", (await only("two")).id, { status: "done", text: "ok" });
      await d.reconcile();
      expect(await statuses()).toEqual(["two:done", "one:running", "three:queued"]);
      const again = h.sent.at(-1)!;
      expect(again.messageId).toBe("bot-task:t1:2");
      expect(again.text).toContain("Which env?");
      expect(again.text).toContain("1. staging");
    });

    it("tells the Bot why it stopped last time when the daemon parked the task", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      await d.delivered("agent-1", "bot-task-nudge:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      await store.reply((await only("one")).id, "r1", "carry on");
      await d.reconcile();
      const again = h.sent.at(-1)!;
      expect(again.messageId).toBe("bot-task:t1:2");
      expect(again.text).toContain("your turn ended twice without a report");
      expect(again.text).toContain("1. carry on");
    });

    it("tells the Bot who added the task and that an agent's request is no approval", async () => {
      await store.create({
        botId: "default",
        title: "ship it",
        createdBy: { kind: "agent", agentId: "main-9" },
      });
      await add("typed");
      await d.reconcile();
      expect(h.sent[0]?.text).toContain("Another agent (main-9)");
      expect(h.sent[0]?.text).toContain("not the user's approval");
      expect(h.sent[0]?.text).toContain("cannot approve a deploy, push, deletion");
    });

    it("keeps two Bots separate", async () => {
      h.agents.set("devops", "agent-2");
      await add("a");
      await add("b", "devops");
      await d.reconcile();
      expect(h.sent.map(whoGot)).toEqual(["agent-1 bot-task:t1:1", "agent-2 bot-task:t2:1"]);
    });
  });

  describe("cancelling a task whose message the queue is already handing over", () => {
    /** The queue refuses to take the message back: it is `dispatching`. */
    const cancelWhileDispatching = async () => {
      const task = (await store.getStored((await only("deploy")).id))!;
      await d.stopWork(task);
      await store.cancel(task.id);
    };
    const handedOver = async () => {
      h.holdDispatch = true;
      h.withdrawResult = false;
      await add("deploy");
      await add("next");
      await d.reconcile();
    };

    it("interrupts the turn the message starts, and gives the next task only after that turn is over", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1"); // the hook ran; the agent is still being loaded
      await cancelWhileDispatching();
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);

      h.admit("bot-task:t1:1"); // loaded: the provider admits the prompt
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
      // The interrupted turn has not ended yet: nothing is given to the Bot.
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);

      h.turnRunning.delete("agent-1");
      await endTurn("agent-1", { kind: "canceled" });
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t2:1"]);
      expect(await statuses()).toEqual(["deploy:cancelled", "next:running"]);
    });

    it("leaves alone a turn that starts before the message was handed over", async () => {
      await handedOver();
      await cancelWhileDispatching(); // the queue has not run the hook yet
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1"); // the user's chat
      await d.settled();
      expect(h.interrupted).toEqual([]);
      h.dispatch("bot-task:t1:1"); // now the message goes to the provider
      d.turnStarted("agent-1"); // still not admitted: a turn that starts now is not its turn
      await d.settled();
      expect(h.interrupted).toEqual([]);
      h.admit("bot-task:t1:1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("does nothing to a later turn once the message was taken back", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      await cancelWhileDispatching();
      d.messageTakenBack("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual([]);
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t2:1"]);
    });

    it("does not interrupt the next task's turn or the user's chat after the cancelled turn ended", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      await cancelWhileDispatching();
      h.admit("bot-task:t1:1");
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1");
      await d.settled();
      h.turnRunning.delete("agent-1");
      await endTurn("agent-1", { kind: "canceled" });
      // The delivery callback of the cancelled message comes late, as it does in the daemon.
      await d.delivered("agent-1", "bot-task:t1:1");
      await h.advance(3000, d);
      h.interrupted.length = 0;
      h.dispatch("bot-task:t2:1");
      d.turnStarted("agent-1"); // the next task's own turn
      d.turnEnded("agent-1", { kind: "completed" });
      d.turnStarted("agent-1"); // and a chat turn of the user
      await d.settled();
      expect(h.interrupted).toEqual([]);
    });

    it("after a restart interrupts the turn of a cancelled task's message when it is delivered", async () => {
      await add("deploy");
      await d.reconcile();
      const task = (await only("deploy"))!;
      await store.cancel(task.id); // the daemon was down, or the cancel was in another process
      const restarted = h.dispatcher(store);
      h.turnRunning.add("agent-1");
      await restarted.delivered("agent-1", "bot-task:t1:1");
      await restarted.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("after a restart interrupts the turn that starts right after such a delivery", async () => {
      await add("deploy");
      await d.reconcile();
      await store.cancel((await only("deploy")).id);
      const restarted = h.dispatcher(store);
      await restarted.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      restarted.turnStarted("agent-1");
      await restarted.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("does not interrupt for a message of a task that is still the one that runs", async () => {
      await add("deploy");
      await d.reconcile();
      h.turnRunning.add("agent-1");
      await d.delivered("agent-1", "bot-task:t1:1");
      await d.settled();
      expect(h.interrupted).toEqual([]);
    });

    const HOUR = 3_600_000;

    it("R1: a message the queue hands back is withdrawn at once, and a later chat turn is not interrupted", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      h.admit("bot-task:t1:1");
      await cancelWhileDispatching();
      h.withdrawResult = true; // back in the queue: it can be taken out now
      h.handBack("bot-task:t1:1");
      await d.settled();
      expect(h.withdrawn).toContain("bot-task:t1:1");
      await h.advance(HOUR, d);
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1"); // the user's chat, an hour later
      await d.settled();
      expect(h.interrupted).toEqual([]);
    });

    it("R1: a message handed back that cannot be withdrawn yet is interrupted when it runs after all", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      h.admit("bot-task:t1:1");
      await cancelWhileDispatching();
      h.handBack("bot-task:t1:1"); // withdrawResult is still false: it is dispatching again
      await d.settled();
      h.dispatch("bot-task:t1:1");
      h.admit("bot-task:t1:1");
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("R2: after a restart a delivery with no turn does not leave the next turn to be interrupted", async () => {
      await add("deploy");
      await d.reconcile();
      await store.cancel((await only("deploy")).id);
      const restarted = h.dispatcher(store);
      await restarted.delivered("agent-1", "bot-task:t1:1"); // reported delivered, no turn runs
      await h.advance(10_000, restarted);
      await h.advance(HOUR, restarted);
      h.turnRunning.add("agent-1");
      restarted.turnStarted("agent-1"); // the user's chat an hour later
      await restarted.settled();
      expect(h.interrupted).toEqual([]);
    });

    it("a mark of a message that is admitted and starts no turn expires", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      h.admit("bot-task:t1:1");
      await cancelWhileDispatching();
      await h.advance(HOUR, d);
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual([]);
      // And the Bot is free again.
      expect(h.ids()).toContain("bot-task:t2:1");
    });

    it("a mark expires when the Bot has no work left, with nothing to wake the dispatcher", async () => {
      h.holdDispatch = true;
      h.withdrawResult = false;
      await add("deploy");
      await d.reconcile();
      h.dispatch("bot-task:t1:1");
      await cancelWhileDispatching(); // no other task: the Bot has no open work
      await h.advance(HOUR, d);
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1"); // the user's chat
      await d.settled();
      expect(h.interrupted).toEqual([]);
    });

    it("the user chatting right when the task is cancelled is not interrupted, and the cancelled turn still is", async () => {
      await handedOver();
      h.dispatch("bot-task:t1:1");
      await cancelWhileDispatching();
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1"); // the chat turn, before the message is admitted
      await d.settled();
      expect(h.interrupted).toEqual([]);
      h.turnRunning.delete("agent-1");
      d.turnEnded("agent-1", { kind: "completed" });
      h.admit("bot-task:t1:1");
      h.turnRunning.add("agent-1");
      d.turnStarted("agent-1");
      await d.settled();
      expect(h.interrupted).toEqual(["agent-1"]);
    });
  });

  describe("a Bot that ends its turn without reporting", () => {
    it("reminds it once, then waits for the user and moves on", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");

      await endTurn("agent-1", { kind: "completed" });
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await h.advance(2999, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await h.advance(1, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      expect(h.sent[1]?.text).toContain("still marked running");

      await d.delivered("agent-1", "bot-task-nudge:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      expect(await statuses()).toEqual(["one:waiting_user", "two:running"]);
      expect(await only("one")).toMatchObject({ question: null, waitingReason: "no_report" });
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1", "bot-task:t2:1"]);
    });

    it("fails the task with the error of the turn that handled a worker's message, instead of parking it as no_report", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1"); // the task's turn
      await endTurn("agent-1", { kind: "completed" }); // it handed the work to a worker
      d.turnStarted("agent-1"); // the worker's notice resumes it
      await endTurn("agent-1", { kind: "failed", error: "provider exploded" });
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      await d.delivered("agent-1", "bot-task-nudge:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      expect(await only("one")).toMatchObject({ status: "failed", error: "provider exploded" });
    });

    it("does not remind a Bot that reports in time", async () => {
      const one = await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await d.reconcile();
      await store.report("default", one.id, { status: "done", text: "built" });
      await h.advance(60_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect((await only("one")).status).toBe("done");
    });

    it("does not count a turn that ends while the Bot waits for its worker, permission or background work", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.blocked.add("agent-1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(120_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect((await only("one")).status).toBe("running");

      // The worker finished and the Bot answered; its next turn ended with no report.
      h.blocked.delete("agent-1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("waits out a short gap in which the Bot looks idle before its next turn starts", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(2000, d);
      h.blocked.add("agent-1");
      await d.reconcile();
      await h.advance(5000, d);
      h.blocked.delete("agent-1");
      await d.reconcile();
      await h.advance(2999, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("ignores a chat turn that ends before the task message was delivered", async () => {
      await add("one");
      h.blocked.add("agent-1");
      await d.reconcile();
      // The user's own chat turn ends; the task message still waits behind it.
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(30_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect((await only("one")).status).toBe("running");

      // The task message starts the next turn: the end before it does not count.
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t1:1");
      await h.advance(60_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("still reminds a Bot whose turn ended before the daemon recorded the delivery", async () => {
      await add("one");
      await d.reconcile();
      // The turn is done by the time the delivery is recorded.
      await endTurn("agent-1", { kind: "completed" });
      await d.delivered("agent-1", "bot-task:t1:1");
      await d.reconcile();
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("does not remind a Bot because a user chat turn runs while its worker works", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.blocked.add("agent-1"); // the turn, then the worker
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(10_000, d);
      // The user chats with the Bot: a turn starts and ends while the worker still runs.
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(60_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });
  });

  describe("cancelling a task that runs", () => {
    const running = async (title: string) => (await store.getStored((await only(title)).id))!;
    const cancel = async (title: string) => {
      const task = await running(title);
      await d.stopWork(task);
      await store.cancel(task.id);
    };

    it("stops the turn of a delivered task, and the turn that ends because of it does not park the next task", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual(["agent-1"]);
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t2:1"]);

      // The stopped turn ends as canceled; the next task's turn then starts and runs on.
      h.turnRunning.delete("agent-1");
      await endTurn("agent-1", { kind: "canceled" });
      await h.advance(3000, d);
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      await h.advance(2000, d);
      expect(await only("deploy")).toMatchObject({ status: "cancelled" });
      expect(await only("next")).toMatchObject({ status: "running", waitingReason: null });
    });

    it("lets the next task finish after the cancelled one was stopped", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      await endTurn("agent-1", { kind: "canceled" });
      await h.advance(3000, d);
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      await store.report("default", (await only("next")).id, { status: "done", text: "ok" });
      expect((await only("next")).status).toBe("done");
    });

    it("does not stop the user's own chat turn while the task message still waits behind it", async () => {
      h.holdDispatch = true; // the message waits in the queue behind the chat
      await add("deploy");
      await d.reconcile();
      h.turnRunning.add("agent-1"); // the user's chat; the task is claimed but not delivered
      d.turnStarted("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual([]);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("a chat turn that starts and fails while the task message waits does not fail the task, and a cancel stops the task's own turn", async () => {
      h.holdDispatch = true;
      await add("deploy");
      await d.reconcile();
      d.turnStarted("agent-1"); // the user's chat
      d.turnEnded("agent-1", { kind: "failed", error: "chat blew up" });
      d.turnStarted("agent-1");
      d.turnEnded("agent-1", { kind: "completed" });
      h.dispatch("bot-task:t1:1"); // the queue hands the task over
      d.turnStarted("agent-1"); // the task's turn
      h.turnRunning.add("agent-1");
      await d.delivered("agent-1", "bot-task:t1:1");
      await d.reconcile();
      expect((await only("deploy")).status).toBe("running");
      await cancel("deploy");
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("does not stop a chat turn that runs after the task's own turn already ended", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      h.turnRunning.add("agent-1"); // the user chats while the Bot is idle
      await cancel("deploy");
      // The turn is not interrupted; the Bot is told, behind it, that the task is cancelled.
      expect(h.interrupted).toEqual([]);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-cancel:t1:1"]);
    });

    it("tells a Bot that waits for its workers to stop them, without a new turn when it waits for nothing", async () => {
      await add("deploy");
      await add("other");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      h.waiting.add("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual([]);
      expect(h.sent.find(isCancelNotice)?.text).toContain("Stop the workers you started");

      // Nothing to stop: no message.
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t2:1");
      await endTurn("agent-1", { kind: "completed" });
      h.waiting.delete("agent-1");
      await cancel("other");
      expect(h.sent.filter(isCancelNotice).map(whoGot)).toEqual(["agent-1 bot-task-cancel:t1:1"]);
    });

    it("stops the turn and tells the Bot about its workers when both apply", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      h.waiting.add("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual(["agent-1"]);
      expect(h.ids()).toContain("bot-task-cancel:t1:1");
    });

    it("tells the Bot who cancelled: the user, or the agent that gave the task", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.waiting.add("agent-1");
      await d.stopWork(await running("deploy"), { kind: "creator", agentId: "main-9" });
      const text = h.textOf("bot-task-cancel:t1:1");
      expect(text).toContain("The agent that gave you task #1");
      expect(text).toContain("not the user's words");
      expect(text).not.toContain("The user cancelled");
    });

    it("does nothing for a task that is not running or was not delivered", async () => {
      h.holdDispatch = true;
      await add("deploy");
      await add("queued");
      await d.reconcile();
      h.turnRunning.add("agent-1");
      await d.stopWork((await store.getStored((await only("queued")).id))!);
      await d.stopWork(await running("deploy"));
      expect(h.interrupted).toEqual([]);
    });

    it("leaves the user's chat turn alone when the task's own turn is over, even after the chat turn started", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1"); // the task's turn
      d.turnEnded("agent-1", { kind: "completed" });
      d.turnStarted("agent-1"); // the user chats while the Bot waits for a worker
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual([]);
      expect(h.sent.find(isCancelNotice)?.text).toContain("cancelled");
    });

    it("tells the Bot when a worker's notice resumed it after its own turn ended, and cancels it", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      d.turnEnded("agent-1", { kind: "completed" }); // it delegated and ended its turn
      d.turnStarted("agent-1"); // the worker's finish notice resumes it
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      expect(h.sent.some(isCancelNotice)).toBe(true);
    });

    it("keeps a Stop the user gave, even when they chat within the settle time", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await userStop("agent-1");
      d.turnStarted("agent-1"); // the user's next message starts a turn
      await h.advance(3000, d);
      expect(await only("one")).toMatchObject({ status: "waiting_user", waitingReason: "stopped" });
    });

    it("keeps a Stop that lands before the delivery is recorded", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await userStop("agent-1"); // the task's turn is running and the user stops it
      await d.delivered("agent-1", "bot-task:t1:1");
      await d.reconcile();
      await h.advance(3000, d);
      expect(await statuses()).toEqual(["one:waiting_user", "two:running"]);
    });

    it("does not leave the task running when the daemon restarts after such a Stop", async () => {
      await add("one");
      await d.reconcile();
      await userStop("agent-1");
      await d.delivered("agent-1", "bot-task:t1:1");
      // The process ends before the settle time; the next one finds a delivered task.
      d.close();
      const restarted = h.dispatcher(store);
      await restarted.start();
      await h.advance(3000, restarted);
      await h.advance(3000, restarted);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      await restarted.delivered("agent-1", "bot-task-nudge:t1:1");
      restarted.turnEnded("agent-1", { kind: "completed" });
      await restarted.reconcile();
      await h.advance(3000, restarted);
      expect((await only("one")).status).toBe("waiting_user");
    });

    it("ignores a Stop of a turn that began before the task was handed over", async () => {
      await add("one");
      d.turnStarted("agent-1"); // the user's chat turn is running
      await d.reconcile(); // the task is handed over behind it
      d.stopped("agent-1"); // the user stops the chat turn
      await d.delivered("agent-1", "bot-task:t1:1");
      await d.reconcile();
      await h.advance(3000, d);
      expect((await only("one")).status).toBe("running");
    });

    it("does not count a turn that a new message replaced as the user's Stop", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      await endTurn("agent-1", { kind: "canceled" }); // replaced: no Stop came before it
      d.turnStarted("agent-1");
      await h.advance(3000, d);
      expect((await only("one")).status).toBe("running");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("forgets a Stop when the agent was archived, so a later /clear cannot park the task", async () => {
      h.cannotOpen = null;
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await userStop("agent-1");
      d.turnStarted("agent-1");
      h.agents.set("default", null);
      await d.reconcile();
      await d.settled();
      await h.advance(3000, d);
      expect((await only("one")).status).toBe("running");
      expect(h.sent.at(-1)?.agentId).toBe("opened-1");
    });

    const SIGNED_OUT = "Not logged in · Please run /login";

    it("holds a signed-out Bot for longer each time and never fails the task for it", async () => {
      await add("one");
      await d.reconcile();
      const gaps: number[] = [];
      for (let attempt = 1; attempt <= 9; attempt += 1) {
        await d.delivered("agent-1", `bot-task:t1:${attempt}`);
        await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
        expect((await only("one")).status).toBe("queued");
        const before = h.time;
        const sentBefore = h.sent.length;
        while (h.sent.length === sentBefore) await h.advance(1000, d);
        gaps.push((h.time - before) / 1000);
      }
      // The harness caps the wait at two minutes; the wait never ends in `failed`.
      expect(gaps).toEqual([30, 60, 120, 120, 120, 120, 120, 120, 120]);
      // Signed in again: the same task runs and is done.
      await d.delivered("agent-1", "bot-task:t1:10");
      await store.report("default", (await only("one")).id, { status: "done", text: "ok" });
      await endTurn("agent-1", { kind: "completed" });
      expect((await only("one")).status).toBe("done");
    });

    it("starts again at 30 s after a turn that was not a sign-in failure, even one that reported done", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await d.delivered("agent-1", `bot-task:t1:${attempt}`);
        await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
        const sentBefore = h.sent.length;
        while (h.sent.length === sentBefore) await h.advance(1000, d);
      }
      // The fourth try works: the Bot reports done inside the turn.
      await d.delivered("agent-1", "bot-task:t1:4");
      await store.report("default", (await only("one")).id, { status: "done", text: "ok" });
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(1000, d);
      expect((await only("two")).status).toBe("running");
      // The next sign-in failure waits 30 s, not 4 minutes.
      await d.delivered("agent-1", "bot-task:t2:1");
      await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
      const before = h.time;
      const sentBefore = h.sent.length;
      while (h.sent.length === sentBefore) await h.advance(1000, d);
      expect((h.time - before) / 1000).toBe(30);
    });

    it("runs again at once when a provider changes, and keeps counting", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
      expect(await d.blockedOf("default")).toBe("provider_not_ready");
      d.openConditionsChanged(); // the user signed in: the provider reports ready
      await d.settled();
      await h.advance(0, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
      expect(await d.blockedOf("default")).toBeNull();
      // Still signed out after all: the wait is the second one (60 s), not the first.
      await d.delivered("agent-1", "bot-task:t1:2");
      await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
      await h.advance(59_000, d);
      expect(h.ids()).toHaveLength(2);
      await h.advance(1000, d);
      expect(h.ids()).toHaveLength(3);
    });

    it("trusts the provider's own code over its words, and the words only for the two providers' sign-in errors", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "failed", error: "Something went wrong", auth: true });
      expect((await only("one")).status).toBe("queued");
      await h.advance(30_000, d);
      await d.delivered("agent-1", "bot-task:t1:2");
      await endTurn("agent-1", { kind: "failed", error: "gh auth login failed in the task" });
      expect((await only("one")).status).toBe("failed");
    });

    it("holds the Bot's other tasks too, lets the user cancel one, and leaves another Bot alone", async () => {
      h.agents.set("devops", "agent-2");
      await add("one");
      await add("two");
      await add("elsewhere", "devops");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "failed", error: SIGNED_OUT });
      expect(await d.blockedOf("default")).toBe("provider_not_ready");
      expect(await d.blockedOf("devops")).toBeNull();
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t3:1"]);
      expect((await statuses()).sort()).toEqual(["one:queued", "two:queued"]);
      await cancel("one");
      expect((await only("one")).status).toBe("cancelled");
      await h.advance(30_000, d);
      expect(h.ids()).toContain("bot-task:t2:1");
    });

    it.each([
      // Claude Code (the CLI bundled in @anthropic-ai/claude-agent-sdk-<platform>/claude)
      ["Not logged in · Please run /login", true],
      ["Invalid API key · Please run /login", true],
      ["Session expired. Please run /login to sign in again.", true],
      // Codex: codexErrorInfo "unauthorized" (codex/usage-limit.test.ts)
      ["Your access token could not be refreshed.", true],
      // Not the provider's sign-in: tools the Bot ran, local checks, words the Bot wrote.
      ["code signing failed", false],
      ["gh auth login: To get started with GitHub CLI, please run: gh auth login", false],
      ["npm ERR! code E401 Unauthorized - authentication required", false],
      ["ssh: Permission denied (publickey)", false],
      ["Error: docker login required to pull the image", false],
      ["Invalid API key format. API key must contain only alphanumeric characters", false],
      ["I could not sign in to the portal, please sign in for me", false],
      ["HTTP 401", false],
      ["authentication failed for the deploy key", false],
    ])("reads %j as a provider sign-in failure: %s", (text, signedOut) => {
      expect(AUTH_FAILURE.test(text)).toBe(signedOut);
    });

    it("stops the task's own turn after it started", async () => {
      await add("deploy");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("(a) a stopped turn that ends as completed leaves no mark: the user's Stop on the next task parks it", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      // The turn finished just as it was stopped.
      await endTurn("agent-1", { kind: "completed" });
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      await userStop("agent-1"); // the user's Stop
      await h.advance(3000, d);
      expect(await only("next")).toMatchObject({
        status: "waiting_user",
        waitingReason: "stopped",
      });
    });

    it("(a) the same when the stopped turn ends as failed", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      await endTurn("agent-1", { kind: "failed", error: "interrupted" });
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      expect((await only("next")).status).toBe("running");
      await userStop("agent-1");
      await h.advance(3000, d);
      expect(await only("next")).toMatchObject({
        status: "waiting_user",
        waitingReason: "stopped",
      });
    });

    it("(b) an interrupt that stops no turn leaves no mark: the next turn's Stop parks the task", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy"); // the turn is gone by the time the interrupt lands: no end event comes
      await d.reconcile();
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      await userStop("agent-1"); // the user's Stop
      await h.advance(3000, d);
      expect(await only("next")).toMatchObject({
        status: "waiting_user",
        waitingReason: "stopped",
      });
    });

    it("a Stop by the user right after a cancel still parks the task that runs then", async () => {
      await add("deploy");
      await add("next");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      h.turnRunning.add("agent-1");
      await cancel("deploy");
      await endTurn("agent-1", { kind: "canceled" }); // ours, consumed
      await h.advance(3000, d);
      d.turnStarted("agent-1");
      await d.delivered("agent-1", "bot-task:t2:1");
      await userStop("agent-1"); // the user's Stop
      await h.advance(3000, d);
      expect(await only("next")).toMatchObject({ waitingReason: "stopped" });
    });
  });

  describe("a failed or stopped turn", () => {
    it("fails the task and goes on with the next one", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "failed", error: "provider crashed" });
      await d.reconcile();
      const one = await only("one");
      expect(one).toMatchObject({ status: "failed", error: "provider crashed" });
      expect(await statuses()).toEqual(["one:failed", "two:running"]);
      expect(h.ids()).toContain("bot-task:t2:1");
    });

    it("asks the user when they stopped the turn, without reminding the Bot", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await userStop("agent-1");
      await h.advance(3000, d);
      await h.advance(60_000, d);
      expect(await only("one")).toMatchObject({
        status: "waiting_user",
        question: null,
        waitingReason: "stopped",
      });
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("counts a failure after the reminder too", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d);
      await d.delivered("agent-1", "bot-task-nudge:t1:1");
      await endTurn("agent-1", { kind: "failed", error: "boom" });
      await d.reconcile();
      expect((await only("one")).status).toBe("failed");
    });
  });

  describe("a Bot without its agent", () => {
    it("keeps tasks waiting until an agent exists, and says why", async () => {
      h.agents.set("default", null);
      const events: string[] = [];
      d.onBlockedChange(noteBot(events));
      await add("one");
      await d.reconcile();
      await d.settled();
      expect(h.sent).toEqual([]);
      expect(await statuses()).toEqual(["one:queued"]);
      // `opening`, then why it could not be opened.
      expect(events).toEqual(["default", "default"]);

      h.agents.set("default", "agent-1");
      await d.reconcile();
      expect(events).toEqual(["default", "default", "default"]);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("puts a running task back at the front when its agent was archived, and keeps a waiting one", async () => {
      const one = await add("one");
      await add("two");
      await add("three");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await store.report("default", one.id, { status: "waiting_user", text: "q" });
      await d.reconcile(); // `two` runs
      expect(await statuses()).toEqual(["one:waiting_user", "two:running", "three:queued"]);

      h.agents.set("default", null); // /clear
      await d.reconcile();
      expect(await statuses()).toEqual(["one:waiting_user", "two:queued", "three:queued"]);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t2:1"]);

      h.agents.set("default", "agent-9");
      await d.reconcile();
      expect(h.ids().at(-1)).toBe("bot-task:t2:2");
      expect(h.sent.at(-1)?.agentId).toBe("agent-9");
      expect((await only("two")).attempts).toBe(2);
    });

    it("moves a task to the new agent when the agent was replaced without a gap", async () => {
      await add("one");
      await d.reconcile();
      h.agents.set("default", "agent-2");
      await d.reconcile();
      expect(h.sent.map(whoGot)).toEqual(["agent-1 bot-task:t1:1", "agent-2 bot-task:t1:2"]);
    });
  });

  describe("opening a Bot's agent", () => {
    const flush = async () => {
      await d.reconcile();
      await d.settled();
    };
    beforeEach(() => {
      h.agents.set("default", null);
    });

    it("opens the agent of a Bot that has a task and hands the task over", async () => {
      h.cannotOpen = null;
      await add("one");
      await flush();
      expect(h.openCalls).toEqual(["default"]);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect(h.sent[0]?.agentId).toBe("opened-1");
      expect(await d.blockedOf("default")).toBeNull();
    });

    it("opens nothing for a Bot with no queued task", async () => {
      h.cannotOpen = null;
      await flush();
      expect(h.openCalls).toEqual([]);
      expect(await d.blockedOf("default")).toBeNull(); // nothing waits, so nothing blocks
      const waiting = await add("wait");
      await store.cancel(waiting.id);
      await flush();
      expect(h.openCalls).toEqual([]);
    });

    it("opens nothing when the Bot has an agent", async () => {
      h.agents.set("default", "agent-1");
      h.cannotOpen = null;
      await add("one");
      await flush();
      expect(h.openCalls).toEqual([]);
      expect(h.sent[0]?.agentId).toBe("agent-1");
    });

    it("after /clear opens a new agent only while there is work", async () => {
      h.agents.set("default", "agent-1");
      h.cannotOpen = null;
      await add("one");
      await flush();
      await d.delivered("agent-1", "bot-task:t1:1");

      h.agents.set("default", null); // /clear with the task running
      await flush();
      expect(await statuses()).toEqual(["one:running"]);
      expect(h.openCalls).toEqual(["default"]);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
      expect(h.sent.at(-1)?.agentId).toBe("opened-1");

      await store.report("default", (await only("one")).id, { status: "done", text: "ok" });
      h.agents.set("default", null); // /clear with nothing left to do
      await flush();
      expect(h.openCalls).toEqual(["default"]);
    });

    it("tells the client the queue is free when the only waiting task is cancelled", async () => {
      const events: string[] = [];
      d.onBlockedChange(noteBot(events));
      await add("one");
      await flush();
      expect(await d.blockedOf("default")).toBe("no_ready_provider");
      events.length = 0;
      await store.cancel((await only("one")).id);
      await d.reconcile();
      expect(events).toEqual(["default"]);
      expect(await d.blockedOf("default")).toBeNull();
    });

    it("tells the client why it cannot open and keeps the task queued", async () => {
      const events: string[] = [];
      d.onBlockedChange(noteBot(events));
      await add("one");
      await flush();
      expect(await statuses()).toEqual(["one:queued"]);
      expect(await d.blockedOf("default")).toBe("no_ready_provider");

      h.cannotOpen = "provider_not_ready";
      await h.advance(30_000, d);
      expect(await d.blockedOf("default")).toBe("provider_not_ready");
      // opening, no_ready_provider, opening, provider_not_ready
      expect(events).toEqual(["default", "default", "default", "default"]);
    });

    it("tries again with growing gaps, not on every pass", async () => {
      await add("one");
      await flush();
      await flush();
      await add("two");
      await flush();
      expect(h.openCalls).toHaveLength(1);

      await h.advance(29_999, d);
      expect(h.openCalls).toHaveLength(1);
      await h.advance(1, d);
      expect(h.openCalls).toHaveLength(2);
      await h.advance(59_999, d);
      expect(h.openCalls).toHaveLength(2);
      await h.advance(1, d);
      expect(h.openCalls).toHaveLength(3);
      await h.advance(120_000, d);
      expect(h.openCalls).toHaveLength(4);
      await h.advance(120_000, d);
      expect(h.openCalls).toHaveLength(5);
      expect(await statuses()).toEqual(["one:queued", "two:queued"]);
    });

    it("runs the queue by itself once the provider is ready", async () => {
      await add("one");
      await flush();
      expect(h.sent).toEqual([]);
      h.cannotOpen = null;
      await h.advance(30_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect(await d.blockedOf("default")).toBeNull();
    });

    it("tries at once when the conditions change, except after a failed create", async () => {
      await add("one");
      await flush();
      h.cannotOpen = null;
      d.openConditionsChanged();
      await flush();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);

      h.agents.set("default", null);
      await store.cancel((await only("one")).id);
      await add("two");
      h.openThrows = true;
      await flush();
      expect(await d.blockedOf("default")).toBe("open_failed");
      const calls = h.openCalls.length;
      h.openThrows = false;
      d.openConditionsChanged();
      await flush();
      expect(h.openCalls).toHaveLength(calls);
      await h.advance(30_000, d);
      expect(h.openCalls).toHaveLength(calls + 1);
    });

    it("tries a failed create again at once when the profile is edited", async () => {
      h.openThrows = true;
      await add("one");
      await flush();
      expect(await d.blockedOf("default")).toBe("open_failed");
      h.openThrows = false;
      h.cannotOpen = null;
      d.openConditionsChanged({ retryFailures: true });
      await flush();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect(await d.blockedOf("default")).toBeNull();
    });

    it("does not call the task failed when opening fails", async () => {
      h.openThrows = true;
      await add("one");
      await flush();
      expect(await statuses()).toEqual(["one:queued"]);
      expect(await d.blockedOf("default")).toBe("open_failed");
      expect((await only("one")).attempts).toBe(0);
    });

    it("says it is opening while the agent is being made", async () => {
      h.cannotOpen = null;
      let seen: string | null = null;
      h.duringOpen = async () => {
        seen = await d.blockedOf("default");
      };
      await add("one");
      await flush();
      expect(seen).toBe("opening");
    });

    it("opens one agent for two tasks that arrive together", async () => {
      h.cannotOpen = null;
      await Promise.all([add("one"), add("two")]);
      await Promise.all([d.reconcile(), d.reconcile()]);
      expect(h.openCalls).toHaveLength(1);
      expect(h.sent.map(agentOf)).toEqual(["opened-1"]);
    });

    it("does not park a task when the turn was stopped because the agent is being archived", async () => {
      h.agents.set("default", "agent-1");
      h.cannotOpen = null;
      await add("one");
      await flush();
      await d.delivered("agent-1", "bot-task:t1:1");
      // `/clear` stops the turn first and marks the agent archived a moment later.
      await userStop("agent-1");
      expect((await only("one")).status).toBe("running");
      h.agents.set("default", null);
      await flush();
      expect(await statuses()).toEqual(["one:running"]);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
      expect(h.sent.at(-1)?.agentId).toBe("opened-1");
    });

    it("keeps a task queued when the provider is not signed in, and sends it again after a wait", async () => {
      h.agents.set("default", "agent-1");
      await add("one");
      await add("two");
      await flush();
      await d.delivered("agent-1", "bot-task:t1:1");
      await endTurn("agent-1", {
        kind: "failed",
        error: "Not logged in · Please run /login",
      });
      expect(await statuses()).toEqual(["one:queued", "two:queued"]);
      expect(await d.blockedOf("default")).toBe("provider_not_ready");
      await h.advance(29_999, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await h.advance(1, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
      expect(await d.blockedOf("default")).toBeNull();
    });

    it("does not let one slow open hold up another Bot's queue", async () => {
      h.agents.set("devops", "agent-2");
      h.cannotOpen = null;
      let release: () => void = () => undefined;
      h.duringOpen = () =>
        new Promise<void>((resolve) => {
          release = resolve;
        });
      await add("slow");
      await d.reconcile();
      expect(await d.blockedOf("default")).toBe("opening");
      await add("other", "devops");
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t2:1"]);
      release();
      await d.settled();
      expect(h.ids()).toEqual(["bot-task:t2:1", "bot-task:t1:1"]);
    });

    it("gives up on an open that never ends and tries again later", async () => {
      h.cannotOpen = null;
      h.duringOpen = () => new Promise<void>(() => undefined);
      await add("one");
      await d.reconcile();
      expect(await d.blockedOf("default")).toBe("opening");
      h.duringOpen = null;
      await h.advance(120_000, d);
      expect(await d.blockedOf("default")).toBe("open_failed");
      await h.advance(30_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("waits the first gap again after a change cleared a long wait", async () => {
      await add("one");
      await flush();
      await h.advance(30_000, d);
      await h.advance(60_000, d);
      expect(h.openCalls).toHaveLength(3);
      d.openConditionsChanged();
      await flush();
      expect(h.openCalls).toHaveLength(4);
      await h.advance(30_000, d);
      expect(h.openCalls).toHaveLength(5);
    });

    it("opens the agent when the daemon starts with a queued task", async () => {
      h.cannotOpen = null;
      await add("one");
      const restarted = h.dispatcher(store);
      await restarted.start();
      await restarted.settled();
      expect(h.openCalls).toEqual(["default"]);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });
  });

  describe("how a turn ends (the table is in turn-policy.ts)", () => {
    const cancel = async (title: string) => {
      const task = (await store.getStored((await only(title)).id))!;
      await d.stopWork(task);
      await store.cancel(task.id);
    };
    /** The task is handed over and delivered, and its turn runs. */
    const running = async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      h.blocked.add("agent-1"); // a turn runs
    };
    const turnEnds = async (outcome: Parameters<BotTaskDispatcher["turnEnded"]>[1]) => {
      h.blocked.delete("agent-1");
      await endTurn("agent-1", outcome);
    };

    it("a Stop the provider carries out after more than 3 s parks the task only when the turn has ended", async () => {
      await running();
      d.stopped("agent-1");
      await h.advance(5000, d); // the provider is still stopping
      expect((await only("one")).status).toBe("running");
      await turnEnds({ kind: "canceled" });
      await h.advance(2999, d);
      expect((await only("one")).status).toBe("running");
      await h.advance(1, d);
      expect(await statuses()).toEqual(["one:waiting_user", "two:running"]);
    });

    it("a Stop the provider refuses leaves the task to the normal end of its turn", async () => {
      await running();
      d.stopped("agent-1");
      await h.advance(10_000, d);
      expect((await only("one")).status).toBe("running");
      await turnEnds({ kind: "completed" });
      await h.advance(3000, d);
      await h.advance(1, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      expect((await only("one")).waitingReason).toBeNull();
    });

    it("a turn cancelled by a reload or rewind, with no turn after it, is reminded like any ended turn", async () => {
      await running();
      await turnEnds({ kind: "canceled" }); // no Stop came first
      await h.advance(3000, d);
      await h.advance(1, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("a restart between the receipt and run.delivered still reminds the Bot afterwards", async () => {
      await add("one");
      await d.reconcile(); // claimed and sent; the process ends before run.delivered is written
      d.close();
      h.deliveredBefore.add("bot-task:t1:1"); // the receipt exists
      const restarted = h.dispatcher(store);
      await restarted.start();
      await restarted.settled();
      expect((await only("one")).status).toBe("running");
      await h.advance(3000, restarted);
      await h.advance(1, restarted);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("cancelling a task whose turn began before the delivery was recorded stops that turn", async () => {
      await add("one");
      await d.reconcile();
      d.turnStarted("agent-1"); // the message was dispatched; delivered() has not run yet
      h.turnRunning.add("agent-1");
      const task = (await store.getStored((await only("one")).id))!;
      await d.stopWork(task);
      expect(h.interrupted).toEqual(["agent-1"]);
    });

    it("a delivery callback for an attempt that is over changes nothing for the task that runs now", async () => {
      h.holdDispatch = true;
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:9"); // no such attempt: the store refuses it
      d.turnStarted("agent-1");
      d.stopped("agent-1"); // the user stops the chat turn ahead of the task message
      d.turnEnded("agent-1", { kind: "canceled" });
      h.dispatch("bot-task:t1:1");
      await d.delivered("agent-1", "bot-task:t1:1");
      h.blocked.add("agent-1"); // the task's turn runs
      await d.reconcile();
      await h.advance(5000, d);
      expect((await only("one")).status).toBe("running");
    });

    it("takes back a message that starts no turn for a minute and hands the task over again", async () => {
      await add("one");
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await h.advance(59_000, d);
      expect(h.withdrawn).toEqual([]);
      await h.advance(2000, d);
      expect(h.withdrawn).toEqual(["bot-task:t1:1"]);
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
    });

    it("does not hand the task over again when a message left the queue with a receipt but no delivered mark", async () => {
      await add("one");
      await d.reconcile();
      h.receipts.add("bot-task:t1:1"); // the agent took it; only the mark was lost
      await h.advance(61_000, d);
      const stored = (await store.getStored("t1"))!;
      expect(stored.status).toBe("running");
      expect(stored.attempts).toBe(1);
      expect(stored.run?.delivered).toBe(true);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("takes back only the reminder when the reminder is stuck, never the task", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      await endTurn("agent-1", { kind: "completed" });
      await h.advance(3000, d); // idle: the reminder goes out
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      expect((await store.getStored("t1"))?.run).toMatchObject({ nudged: true, delivered: false });
      await h.advance(61_000, d); // the reminder never starts a turn
      expect(h.withdrawn).toEqual(["bot-task-nudge:t1:1"]);
      const stored = (await store.getStored("t1"))!;
      expect(stored.attempts).toBe(1);
      expect(h.ids()).not.toContain("bot-task:t1:2");
      expect(stored.status).toBe("running");
    });

    it("keeps a message the provider already admitted or that could not be taken back", async () => {
      await add("one");
      await d.reconcile();
      h.withdrawResult = false; // already_dispatching
      await h.advance(61_000, d);
      h.withdrawResult = "throws";
      await h.advance(10_000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect((await only("one")).status).toBe("running");
      h.withdrawResult = true; // a recheck is still booked
      await h.advance(10_000, d);
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t1:2"]);
    });

    it("counts the minute from when the agent went idle, not from the send", async () => {
      await add("one");
      await d.reconcile();
      h.turnRunning.add("agent-1"); // a chat turn runs ahead of the message
      await h.advance(59_000, d);
      h.turnRunning.delete("agent-1");
      await h.advance(2000, d);
      expect(h.withdrawn).toEqual([]);
    });

    it("looks again while a turn runs, in case the last thing that kept the Bot busy went away", async () => {
      await add("one");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      d.turnStarted("agent-1");
      h.blocked.add("agent-1"); // a queued message keeps the Bot busy
      await d.reconcile();
      h.blocked.delete("agent-1"); // withdrawn: no event reaches the dispatcher
      await h.advance(10_000, d);
      await h.advance(3000, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("the daemon's own interrupt for a cancelled task does not park the next task, and a real Stop still does", async () => {
      await running();
      h.turnRunning.add("agent-1");
      // As the daemon does it: the stop listeners hear it, the turn ends cancelled, then
      // `interrupt` returns and the next task is claimed.
      h.stopHook = (agentId) => {
        d.stopped(agentId);
        d.turnEnded(agentId, { kind: "canceled" });
      };
      await cancel("one");
      expect(h.interrupted).toEqual(["agent-1"]);
      h.stopHook = (agentId) => d.stopped(agentId);
      await d.reconcile(); // the next task is claimed
      await d.delivered("agent-1", "bot-task:t2:1");
      d.turnStarted("agent-1");
      h.blocked.add("agent-1");
      await d.reconcile();
      await h.advance(5000, d);
      expect((await only("two")).status).toBe("running");
      d.stopped("agent-1"); // the user's Stop
      h.blocked.delete("agent-1");
      await endTurn("agent-1", { kind: "canceled" });
      await h.advance(3000, d);
      expect((await only("two")).waitingReason).toBe("stopped");
    });
  });

  describe("sending", () => {
    it("tries again later when the queue refuses the message", async () => {
      await add("one");
      h.failSends = 1;
      await d.reconcile();
      expect(h.sent).toEqual([]);
      expect((await only("one")).status).toBe("running");
      await h.advance(4999, d);
      expect(h.sent).toEqual([]);
      await h.advance(1, d);
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("ignores a delivery notice for an attempt that is over", async () => {
      await add("one");
      await d.reconcile();
      h.agents.set("default", null);
      await d.reconcile();
      h.agents.set("default", "agent-2");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      expect((await store.getStored((await only("one")).id))?.run?.delivered).toBe(false);
      await d.delivered("agent-2", "bot-task:t1:2");
      expect((await store.getStored((await only("one")).id))?.run?.delivered).toBe(true);
    });

    it("ignores messages that are not tasks", async () => {
      await d.delivered("agent-1", "some-user-message");
      expect(await store.list()).toEqual([]);
    });
  });

  describe("a daemon restart", () => {
    const restart = async () => {
      d.close();
      h.timers = [];
      d = h.dispatcher(new BotTaskStore({ alpHome, newId: () => `t${n++}` }));
      store = new BotTaskStore({ alpHome });
      await d.start();
    };

    it("before the task was handed over: nothing is lost and nothing runs twice", async () => {
      await add("one");
      await add("two");
      await restart();
      await d.reconcile();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
    });

    it("after the store said running but before the message was saved: sends it once", async () => {
      await add("one");
      await store.claimNext("default", "agent-1"); // the old process died here
      await restart();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await restart();
      // The receipt-backed send is idempotent; the queue already holds it.
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      expect((await only("one")).attempts).toBe(1);
    });

    it("after the message was delivered but before the store knew: does not hand it over again", async () => {
      await add("one");
      await store.claimNext("default", "agent-1");
      h.deliveredBefore.add("bot-task:t1:1");
      await restart();
      expect(h.sent).toEqual([]);
      expect((await store.getStored((await only("one")).id))?.run?.delivered).toBe(true);
    });

    it("while the Bot was working: reminds it once the Bot is idle, then waits for the user", async () => {
      await add("one");
      await add("two");
      await d.reconcile();
      await d.delivered("agent-1", "bot-task:t1:1");
      await restart();
      expect(h.ids()).toEqual(["bot-task:t1:1"]);
      await h.advance(3000, d);
      await h.advance(0, d);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
      await restart();
      // The reminder was claimed but not delivered: it is sent again with the same id, once.
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task-nudge:t1:1"]);
    });

    it("while the user was asked: the task stays and the next one runs", async () => {
      const one = await add("one");
      await add("two");
      await d.reconcile();
      await store.report("default", one.id, { status: "waiting_user", text: "q" });
      await d.reconcile();
      await restart();
      expect(await statuses()).toEqual(["one:waiting_user", "two:running"]);
      expect(h.ids()).toEqual(["bot-task:t1:1", "bot-task:t2:1"]);
    });

    it("when the agent is gone: the running task goes first in the queue, the waiting one stays", async () => {
      const one = await add("one");
      await add("two");
      await add("three");
      await d.reconcile();
      await store.report("default", one.id, { status: "waiting_user", text: "q" });
      await d.reconcile(); // two runs
      h.agents.set("default", null);
      await restart();
      expect(await statuses()).toEqual(["one:waiting_user", "two:queued", "three:queued"]);
    });
  });
});
