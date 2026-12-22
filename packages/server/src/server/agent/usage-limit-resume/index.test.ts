import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@alp/protocol/agent-labels";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { MessageReceipts } from "../../message-receipts/index.js";
import { formatAgentMessage, formatSystemNotificationPrompt } from "../agent-messages/index.js";
import type { AgentUsageLimit } from "../agent-sdk-types.js";
import { AgentBackgroundWorkStore } from "../background-work/index.js";
import {
  createJsonUsageLimitResumeStore,
  createUsageLimitResume,
  type UsageLimitResumeEnd,
} from "./index.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-10T08:00:00.000Z");
const iso = (time: number) => new Date(time).toISOString();

class Clock {
  time = START;
  private timers = new Set<{ at: number; callback: () => void }>();
  now = () => this.time;
  setTimer = (delayMs: number, callback: () => void) => {
    const timer = { at: this.time + delayMs, callback };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  };
  async advanceTo(target: number): Promise<void> {
    await settle();
    for (;;) {
      const [next] = [...this.timers].sort((left, right) => left.at - right.at);
      if (!next || next.at > target) break;
      this.timers.delete(next);
      this.time = Math.max(this.time, next.at);
      next.callback();
      // The module sets its next timer once everything this one caused has been saved.
      for (let wait = 0; this.timers.size === 0 && wait < 50; wait += 1)
        await new Promise((resolve) => setImmediate(resolve));
      if (this.timers.size === 0) await settle();
    }
    this.time = target;
    await settle();
  }
  advance = (ms: number) => this.advanceTo(this.time + ms);
  /** The machine sleeps: time passes and no timer runs. Timers then have their delay left. */
  sleep(ms: number): void {
    this.time += ms;
    for (const timer of this.timers) timer.at += ms;
  }
}

/** Store writes are real files, so one turn of the event loop is not enough. */
async function settle(): Promise<void> {
  for (let round = 0; round < 4; round += 1) await new Promise((resolve) => setTimeout(resolve, 2));
}

let root: string;
let clock: Clock;
let daemon: ReturnType<typeof bootDaemon>;

beforeEach(async () => {
  root = await createTempDir("usage-limit-resume-", { cleanup: "manual" });
  clock = new Clock();
  daemon = bootDaemon();
  await daemon.resume.restore();
  await daemon.resume.start();
});
afterEach(async () => {
  await daemon.resume.close();
  await removeTempDir(root);
});

const agent = (id: string, labels: Record<string, string> = {}) => ({
  id,
  provider: "claude",
  labels,
});

function bootDaemon(queue = new Map<string, { agentId: string; text: string }>()) {
  const work = new AgentBackgroundWorkStore();
  const receipts = new MessageReceipts(join(root, "receipts"));
  const sent: Array<{ agentId: string; id: string; at: number }> = [];
  const busy = new Set<string>();
  const gone = new Set<string>();
  const hooks: { onLookup?: (agentId: string) => void } = {};
  const ends: UsageLimitResumeEnd[] = [];
  const fingerprints = new Map<string, string>();
  const resume = createUsageLimitResume({
    store: createJsonUsageLimitResumeStore(root),
    logger: createTestLogger(),
    backgroundWork: work,
    receipts: () => receipts,
    messages: () => ({
      enqueue: async (message) => {
        const id = message.messageId!;
        fingerprints.set(id, message.fingerprint!);
        if (!queue.has(id)) sent.push({ agentId: message.recipientId, id, at: clock.time });
        queue.set(id, { agentId: message.recipientId, text: message.text });
        return {
          status: "queued",
          messageId: id,
          activeTurnBehavior: "queue",
          guidance: "",
          dispatched: new Promise(() => undefined),
        };
      },
      withdrawPending: (agentId, matches) => {
        if (!matches({ kind: "usage-limit-reset" })) return 0;
        const ids = [...queue].flatMap(([id, entry]) => (entry.agentId === agentId ? [id] : []));
        for (const id of ids) queue.delete(id);
        return ids.length;
      },
    }),
    mayResume: async (agentId) => {
      hooks.onLookup?.(agentId);
      return !gone.has(agentId);
    },
    isBusy: (agentId) => busy.has(agentId),
    now: clock.now,
    setTimer: clock.setTimer,
  });
  resume.onEnded((_agentId, reason) => ends.push(reason));

  let turnStartedAt = new Date(clock.time);
  function begin(agentId: string, prompt: string): void {
    resume.promptAccepted(agentId, prompt);
    busy.add(agentId);
    turnStartedAt = new Date(clock.time);
  }
  async function finish(
    target: ReturnType<typeof agent>,
    outcome: { limit: AgentUsageLimit } | "completed" | "failed" | "refused",
  ): Promise<void> {
    busy.delete(target.id);
    const event =
      outcome === "completed"
        ? ({ type: "turn_completed", provider: "claude" } as const)
        : ({
            type: "turn_failed",
            provider: "claude",
            error: "failed",
            ...(typeof outcome === "object" ? { usageLimit: outcome.limit } : {}),
          } as const);
    await resume.turnEnded(target, {
      event,
      startedAt: outcome === "refused" ? null : turnStartedAt,
    });
  }
  return {
    resume,
    work,
    queue,
    sent,
    busy,
    gone,
    hooks,
    ends,
    begin,
    finish,
    /** The turn of a prompt, from the moment the provider takes it to its end. */
    async turn(
      target: ReturnType<typeof agent>,
      prompt: string,
      outcome: Parameters<typeof finish>[1],
    ) {
      begin(target.id, prompt);
      await finish(target, outcome);
    },
    /** The queue hands its continuation to the provider, and a receipt records that. */
    async deliver(agentId: string): Promise<void> {
      const [id, message] = [...queue].find(([, entry]) => entry.agentId === agentId)!;
      queue.delete(id);
      begin(
        agentId,
        formatAgentMessage({ id, source: { kind: "usage-limit-reset" }, text: message.text }),
      );
      await receipts.complete({ agentId, messageId: id, fingerprint: fingerprints.get(id)! });
    },
  };
}

async function restart(): Promise<void> {
  const { queue } = daemon;
  await daemon.resume.close();
  daemon = bootDaemon(queue);
  await daemon.resume.restore();
  await daemon.resume.start();
  await settle();
}

const main = agent("main");
const limitFor = (ms: number) => ({ limit: { resetsAt: iso(clock.time + ms) } });
const UNKNOWN = { limit: { resetsAt: null } };
const automated = () => formatSystemNotificationPrompt("Heartbeat");

describe("after a usage limit", () => {
  test("continues once, one minute after the reset", async () => {
    await daemon.turn(main, "build it", limitFor(2 * HOUR));
    await clock.advance(2 * HOUR);
    expect(daemon.sent).toEqual([]);
    await clock.advance(MINUTE);
    expect(daemon.sent).toMatchObject([{ agentId: "main", at: START + 2 * HOUR + MINUTE }]);
    await daemon.deliver("main");
    expect(daemon.resume.isWaiting("main")).toBe(false);
    await daemon.finish(main, "completed");
    await clock.advance(48 * HOUR);
    expect(daemon.sent).toHaveLength(1);
    expect(daemon.ends).toEqual(["resumed"]);
  });

  test("leaves subagents, private helpers and Hub executions to their creator", async () => {
    const child = agent("child", { [PARENT_AGENT_ID_LABEL]: "main" });
    await daemon.turn(child, "part", limitFor(HOUR));
    await daemon.turn({ ...agent("helper"), internal: true } as never, "name it", limitFor(HOUR));
    await daemon.turn({ ...agent("hub"), owner: { kind: "daemon" } } as never, "x", limitFor(HOUR));
    await clock.advance(3 * HOUR);
    expect(daemon.sent).toEqual([]);
  });

  test("ignores failures that are not a usage limit", async () => {
    await daemon.turn(main, "build it", "failed");
    expect(daemon.resume.isWaiting("main")).toBe(false);
  });

  test("shows the wait as background work that names the time and can be canceled", async () => {
    await daemon.turn(main, "build it", limitFor(2 * HOUR));
    const resumesAt = iso(START + 2 * HOUR + MINUTE);
    expect(daemon.work.summary("main")).toEqual({ count: 1, usageLimitResumesAt: resumesAt });
    const [item] = daemon.work.list("main");
    expect(item).toMatchObject({ kind: "usage-limit", resumesAt, canStop: true });
    await daemon.work.stopDaemon("main", item!.id, item!.stopToken!);
    expect(daemon.work.summary("main")).toBeUndefined();
    await clock.advance(3 * HOUR);
    expect(daemon.sent).toEqual([]);
    expect(daemon.ends).toEqual(["canceled"]);
  });

  test("agents that are due together start apart", async () => {
    for (const id of ["a", "b", "c"]) await daemon.turn(agent(id), "build it", limitFor(HOUR));
    await clock.advance(HOUR + 2 * MINUTE);
    const times = daemon.sent.map((entry) => entry.at - START - HOUR - MINUTE);
    expect(daemon.sent.map((entry) => entry.agentId).sort()).toEqual(["a", "b", "c"]);
    expect(times).toEqual([0, 10_000, 20_000]);
  });
});

describe("restart and sleep", () => {
  test("a pending resume survives a restart and keeps its time", async () => {
    await daemon.turn(main, "build it", limitFor(2 * HOUR));
    await restart();
    expect(daemon.work.summary("main")?.usageLimitResumesAt).toBe(iso(START + 2 * HOUR + MINUTE));
    await clock.advance(2 * HOUR);
    expect(daemon.sent).toEqual([]);
    await clock.advance(MINUTE);
    expect(daemon.sent).toHaveLength(1);
  });

  test("an overdue resume runs as soon as the daemon is back", async () => {
    await daemon.turn(main, "build it", limitFor(2 * HOUR));
    await daemon.resume.close();
    clock.time += 10 * HOUR;
    daemon = bootDaemon();
    await daemon.resume.restore();
    await daemon.resume.start();
    await clock.advance(0);
    expect(daemon.sent).toMatchObject([{ at: START + 10 * HOUR }]);
  });

  test("a machine that slept past the reset resumes within a minute of waking", async () => {
    await daemon.turn(main, "build it", limitFor(5 * HOUR));
    await settle();
    clock.sleep(9 * HOUR);
    await clock.advance(MINUTE);
    expect(daemon.sent).toHaveLength(1);
  });

  test("a restart with the continuation still queued does not send a second one", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    expect(daemon.queue.size).toBe(1);
    await restart();
    expect(daemon.sent).toEqual([]);
    expect(daemon.queue.size).toBe(1);
  });

  test("a restart between saving the decision and queueing the message still sends it", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    daemon.queue.clear();
    await restart();
    expect(daemon.sent).toHaveLength(1);
  });

  test("a restart after delivery does not repeat the continuation", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    const saved = await readFile(join(root, "usage-limit-resumes.json"), "utf8");
    expect(saved).toContain('"sent"');
    await daemon.deliver("main");
    await settle();
    // The crash hit before the record moved on: only the delivery receipt knows.
    await daemon.resume.close();
    await writeFile(join(root, "usage-limit-resumes.json"), saved);
    daemon = bootDaemon();
    await daemon.resume.restore();
    await daemon.resume.start();
    await clock.advance(24 * HOUR);
    expect(daemon.sent).toEqual([]);
    expect(daemon.ends).toEqual(["resumed"]);
  });

  test("a person's queued prompt sent while the daemon starts still ends the wait", async () => {
    await daemon.turn(main, "build it", limitFor(2 * HOUR));
    await daemon.resume.close();
    daemon = bootDaemon(daemon.queue);
    await daemon.resume.restore();
    await daemon.turn(main, "never mind", "completed");
    await daemon.resume.start();
    await clock.advance(3 * HOUR);
    expect(daemon.ends).toEqual(["prompted"]);
    expect(daemon.sent).toEqual([]);
  });

  test("an agent deleted while the daemon was off is dropped", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await daemon.resume.close();
    daemon = bootDaemon();
    daemon.gone.add("main");
    await daemon.resume.restore();
    await daemon.resume.start();
    await clock.advance(2 * HOUR);
    expect(daemon.sent).toEqual([]);
    expect(daemon.ends).toEqual(["removed"]);
  });
});

describe("still limited", () => {
  test("waits for the new reset under a new message", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    await daemon.deliver("main");
    await daemon.finish(main, limitFor(5 * HOUR));
    expect(daemon.resume.isWaiting("main")).toBe(true);
    const secondReset = clock.time + 5 * HOUR;
    await clock.advance(5 * HOUR);
    expect(daemon.sent).toHaveLength(1);
    await clock.advance(MINUTE);
    expect(daemon.sent[1]).toMatchObject({ at: secondReset + MINUTE });
    expect(daemon.sent[1]!.id).not.toBe(daemon.sent[0]!.id);
  });

  test("an unknown reset uses the account's used-up window", async () => {
    const window = { id: "w", label: "w", summary: true, remainingPct: 0, tone: "danger" } as const;
    daemon.resume.observeUsage("claude", [
      { ...window, usedPct: 100, resetsAt: iso(START + 3 * HOUR) },
      { ...window, id: "weekly", usedPct: 40, resetsAt: iso(START + 90 * HOUR) },
    ] as never);
    await daemon.turn(main, "build it", UNKNOWN);
    expect(daemon.resume.waitOf("main")?.resumeAt).toBe(iso(START + 3 * HOUR + MINUTE));
  });

  test("without any reset it retries ever more slowly and stops after a week", async () => {
    await daemon.turn(main, "build it", UNKNOWN);
    const delays: number[] = [];
    let last = clock.time;
    while (daemon.resume.isWaiting("main")) {
      await clock.advanceTo(Date.parse(daemon.resume.waitOf("main")!.resumeAt));
      await settle();
      delays.push((clock.time - last) / MINUTE);
      last = clock.time;
      await daemon.deliver("main");
      await daemon.finish(main, UNKNOWN);
    }
    expect(delays).toEqual([30, 60, 120, 240, 480, 960, 1440, 1440, 1440, 1440, 1440, 1440]);
    expect(daemon.ends).toEqual(["gave_up"]);
    await clock.advance(100 * HOUR);
    expect(daemon.sent).toHaveLength(12);
  });

  test("a provider that keeps naming a reset that already passed cannot cause a fast loop", async () => {
    await daemon.turn(main, "build it", limitFor(0));
    const stuckReset = { limit: { resetsAt: iso(START) } };
    await clock.advance(MINUTE);
    expect(daemon.sent).toHaveLength(1);
    await daemon.deliver("main");
    await daemon.finish(main, stuckReset);
    await clock.advance(29 * MINUTE);
    expect(daemon.sent).toHaveLength(1);
    await clock.advance(MINUTE);
    expect(daemon.sent).toHaveLength(2);
  });

  test("work done before the next limit starts the count again", async () => {
    await daemon.turn(main, "build it", UNKNOWN);
    for (let round = 0; round < 15; round += 1) {
      await clock.advance(31 * MINUTE);
      await daemon.deliver("main");
      daemon.resume.turnWorked("main");
      await daemon.finish(main, UNKNOWN);
    }
    expect(daemon.sent).toHaveLength(15);
    expect(daemon.resume.isWaiting("main")).toBe(true);
  });

  test("a continuation the provider refuses to start is tried again later", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    const [[id, message]] = [...daemon.queue] as [[string, { agentId: string; text: string }]];
    await daemon.deliver("main");
    await daemon.finish(main, "refused");
    // The queue keeps a refused message, held.
    daemon.queue.set(id, message);
    await clock.advance(4 * MINUTE);
    expect(daemon.queue.size).toBe(0);
    expect(daemon.resume.isWaiting("main")).toBe(true);
    await clock.advance(2 * MINUTE);
    expect(daemon.sent).toHaveLength(2);
  });

  test("an agent that cannot be reopened is given up within the hour", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    // Nothing takes the message out of the queue.
    await clock.advance(2 * HOUR);
    expect(daemon.sent).toHaveLength(4);
    expect(daemon.ends).toEqual(["gave_up"]);
    expect(daemon.queue.size).toBe(0);
  });

  test("a continuation that fails before doing anything is tried three more times", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    for (const minutes of [2, 10, 30]) {
      await daemon.deliver("main");
      await daemon.finish(main, "failed");
      expect(daemon.resume.waitOf("main")?.resumeAt).toBe(iso(clock.time + minutes * MINUTE));
      await clock.advance(minutes * MINUTE);
    }
    await daemon.deliver("main");
    await daemon.finish(main, "failed");
    expect(daemon.ends).toEqual(["resumed"]);
    await clock.advance(48 * HOUR);
    expect(daemon.sent).toHaveLength(4);
  });

  test("a continuation that fails after doing some work is not repeated", async () => {
    await daemon.turn(main, "build it", limitFor(HOUR));
    await clock.advance(HOUR + MINUTE);
    await daemon.deliver("main");
    daemon.resume.turnWorked("main");
    await daemon.finish(main, "failed");
    expect(daemon.ends).toEqual(["resumed"]);
    await clock.advance(48 * HOUR);
    expect(daemon.sent).toHaveLength(1);
  });
});

describe("the wait ends", () => {
  beforeEach(() => daemon.turn(main, "build it", limitFor(2 * HOUR)));
  const expectNothingSent = async () => {
    await clock.advance(5 * HOUR);
    expect(daemon.sent).toEqual([]);
  };

  test("when a person sends a prompt", async () => {
    await daemon.turn(main, "do something else", "completed");
    expect(daemon.ends).toEqual(["prompted"]);
    await expectNothingSent();
  });

  test("and starts over when that prompt hits the limit too", async () => {
    await daemon.turn(main, "do something else", limitFor(2 * HOUR));
    await clock.advance(2 * HOUR + MINUTE);
    expect(daemon.sent).toHaveLength(1);
  });

  test("when Stop is pressed", async () => {
    daemon.resume.stopped("main");
    await expectNothingSent();
  });

  test("when Stop is pressed while the daemon is about to continue", async () => {
    daemon.hooks.onLookup = (agentId) => daemon.resume.stopped(agentId);
    await expectNothingSent();
    expect(daemon.ends).toEqual(["stopped"]);
    expect(daemon.resume.isWaiting("main")).toBe(false);
  });

  test("when the agent is archived or deleted", async () => {
    await daemon.resume.remove("main");
    await expectNothingSent();
  });

  test("when an automated turn succeeds before the reset", async () => {
    await clock.advance(HOUR);
    await daemon.turn(main, automated(), "completed");
    expect(daemon.ends).toEqual(["recovered"]);
    await expectNothingSent();
  });

  test("and a continuation already in the queue is taken back", async () => {
    await clock.advance(2 * HOUR + MINUTE);
    expect(daemon.queue.size).toBe(1);
    daemon.resume.stopped("main");
    await settle();
    expect(daemon.queue.size).toBe(0);
  });
});

describe("automated prompts while limited", () => {
  beforeEach(() => daemon.turn(main, "build it", limitFor(2 * HOUR)));
  const reset = { limit: { resetsAt: iso(START + 2 * HOUR) } };

  test("that hit the limit do not lose or repeat the resume", async () => {
    for (let count = 0; count < 5; count += 1) {
      await clock.advance(10 * MINUTE);
      await daemon.turn(main, automated(), reset);
    }
    await clock.advanceTo(START + 2 * HOUR + MINUTE);
    await settle();
    expect(daemon.sent).toHaveLength(1);
  });

  test("that fail for another reason do not lose it either", async () => {
    await daemon.turn(main, automated(), "failed");
    await clock.advance(2 * HOUR + MINUTE);
    expect(daemon.sent).toHaveLength(1);
  });

  test("do not push an unknown reset further away", async () => {
    const other = agent("other");
    await daemon.turn(other, "build it", UNKNOWN);
    const before = daemon.resume.waitOf("other");
    await clock.advance(20 * MINUTE);
    await daemon.turn(other, automated(), UNKNOWN);
    expect(daemon.resume.waitOf("other")).toEqual(before);
  });

  test("a turn in flight at the reset delays the continuation and its success replaces it", async () => {
    await clock.advance(2 * HOUR - MINUTE);
    daemon.begin("main", automated());
    await clock.advance(10 * MINUTE);
    expect(daemon.sent).toEqual([]);
    await daemon.finish(main, "completed");
    await clock.advance(HOUR);
    expect(daemon.sent).toEqual([]);
  });

  test("a turn in flight at the reset that fails is followed by one continuation", async () => {
    await clock.advance(2 * HOUR - MINUTE);
    daemon.begin("main", automated());
    await clock.advance(10 * MINUTE);
    await daemon.finish(main, "failed");
    await clock.advance(MINUTE);
    await daemon.deliver("main");
    await daemon.finish(main, "completed");
    await clock.advance(5 * HOUR);
    expect(daemon.sent).toHaveLength(1);
  });

  test("a turn that started after the reset does not stand in for the unfinished work", async () => {
    await clock.advance(2 * HOUR + 10_000);
    await daemon.turn(main, automated(), "completed");
    await clock.advance(5 * MINUTE);
    expect(daemon.sent).toHaveLength(1);
  });
});
