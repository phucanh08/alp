import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import type { AlpToolResult } from "../../tools/types.js";
import { BotTaskService } from "./service.js";
import { BotTaskStore } from "./store.js";
import { registerBotTaskTools } from "./tools.js";

const logger = pino({ level: "silent" });
const user = { kind: "user" } as const;

const titlesOf = (result: AlpToolResult): string[] =>
  (result.structuredContent as { tasks: Array<{ title: string }> }).tasks.map((t) => t.title);

type Caller = {
  id?: string;
  metadata?: Record<string, unknown>;
  labels?: Record<string, string>;
} | null;
const DEFAULT: Caller = { metadata: { "alp.bot": "personal-assistant" }, labels: {} };
const DEVOPS: Caller = {
  metadata: { "alp.bot": "specialist", "alp.bot-id": "devops" },
  labels: {},
};

describe("Bot task tools", () => {
  let alpHome: string;
  let store: BotTaskStore;
  let service: BotTaskService;
  let caller: Caller;
  let handlers: Map<string, (input: unknown) => Promise<AlpToolResult>>;
  let n: number;

  const call = (name: string, input: unknown = {}) => handlers.get(name)!(input);
  const add = (title: string, botId = "default") => store.create({ botId, title, createdBy: user });

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-tools-", { cleanup: "manual" });
    n = 1;
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    service = new BotTaskService({
      store,
      dispatcher: {
        poke: () => undefined,
        blockedOf: async () => null,
        onBlockedChange: () => () => undefined,
      },
      runtime: { withdraw: async () => undefined },
      hasBot: async () => true,
      logger,
    });
    caller = DEFAULT;
    handlers = new Map();
    registerBotTaskTools({
      registerTool: (name, _config, handler) => {
        handlers.set(name, handler as never);
      },
      resolveCaller: () => caller,
      service: () => service,
    });
  });
  afterEach(() => removeTempDirSync(alpHome));

  it("registers exactly the two tools a Bot has for its queue", () => {
    expect([...handlers.keys()].sort()).toEqual(["list_bot_tasks", "report_bot_task"]);
  });

  describe("who may call them", () => {
    it.each([
      ["a plain agent", { metadata: {}, labels: {} }],
      ["a worker of a Bot", { ...DEFAULT, labels: { "paseo.parent-agent-id": "bot-agent" } }],
      ["a specialist with no valid id", { metadata: { "alp.bot": "specialist" }, labels: {} }],
      ["no agent at all", null],
    ] as Array<[string, Caller]>)("refuses %s", async (_label, who) => {
      const task = await add("one");
      await store.claimNext("default", "a");
      caller = who;
      await expect(call("list_bot_tasks")).rejects.toThrow(/Only a Bot's own agent/);
      await expect(
        call("report_bot_task", { taskId: task.id, status: "done", text: "x" }),
      ).rejects.toThrow(/Only a Bot's own agent/);
      expect((await store.get(task.id))?.status).toBe("running");
    });

    it("lets the default Bot and a specialist report", async () => {
      const mine = await add("mine");
      const theirs = await add("theirs", "devops");
      await store.claimNext("default", "a");
      await store.claimNext("devops", "b");
      const done = await call("report_bot_task", {
        taskId: mine.id,
        status: "done",
        text: "built",
      });
      expect(done.structuredContent).toEqual({ taskId: mine.id, status: "done" });
      caller = DEVOPS;
      await call("report_bot_task", { taskId: theirs.id, status: "waiting_user", text: "ok?" });
      expect((await store.get(theirs.id))?.status).toBe("waiting_user");
    });
  });

  describe("one Bot cannot see or change another's tasks", () => {
    it("lists only its own open tasks", async () => {
      await add("mine");
      await add("hers", "devops");
      const own = await call("list_bot_tasks");
      expect(titlesOf(own)).toEqual(["mine"]);
      caller = DEVOPS;
      const theirs = await call("list_bot_tasks");
      expect(titlesOf(theirs)).toEqual(["hers"]);
    });

    it("cannot report on another Bot's running task", async () => {
      const hers = await add("hers", "devops");
      await store.claimNext("devops", "b");
      await expect(
        call("report_bot_task", { taskId: hers.id, status: "done", text: "hijack" }),
      ).rejects.toThrow(/no task/);
      expect((await store.get(hers.id))?.status).toBe("running");
    });
  });

  describe("a report is for the attempt and the agent that were given the task", () => {
    it("refuses an old attempt and another agent of the same Bot", async () => {
      caller = { ...DEFAULT, id: "agent-1" } as Caller;
      const one = await add("one");
      await store.claimNext("default", "agent-1");
      await expect(
        call("report_bot_task", { taskId: one.id, status: "done", attempt: 5 }),
      ).rejects.toThrow(/^Attempt 5 of task #1 is over/);
      caller = { ...DEFAULT, id: "agent-2" } as Caller;
      await expect(call("report_bot_task", { taskId: one.id, status: "done" })).rejects.toThrow(
        /another agent/,
      );
      caller = { ...DEFAULT, id: "agent-1" } as Caller;
      await call("report_bot_task", { taskId: one.id, status: "done", attempt: 1 });
      expect((await store.get(one.id))?.status).toBe("done");
    });
  });

  describe("what a Bot may do to a task", () => {
    it("only reports on its running task: it cannot report a queued, finished or unknown one", async () => {
      const queued = await add("queued");
      await expect(
        call("report_bot_task", { taskId: queued.id, status: "done", text: "x" }),
      ).rejects.toThrow(/queued, not running/);
      await expect(
        call("report_bot_task", { taskId: "nope", status: "done", text: "x" }),
      ).rejects.toThrow(/no task/);
      await store.claimNext("default", "a");
      await call("report_bot_task", { taskId: queued.id, status: "done", text: "ok" });
      await expect(
        call("report_bot_task", { taskId: queued.id, status: "failed", text: "again" }),
      ).rejects.toThrow(/done, not running/);
    });

    it("needs a question or a reason, not just a status", async () => {
      const one = await add("one");
      await store.claimNext("default", "a");
      await expect(
        call("report_bot_task", { taskId: one.id, status: "waiting_user" }),
      ).rejects.toThrow(/cannot be empty/);
      await expect(call("report_bot_task", { taskId: one.id, status: "failed" })).rejects.toThrow(
        /cannot be empty/,
      );
      expect((await store.get(one.id))?.status).toBe("running");
    });

    it("has no way to write the user's answer: whatever it sends, replies stay empty", async () => {
      const one = await add("one");
      await store.claimNext("default", "a");
      await call("report_bot_task", {
        taskId: one.id,
        status: "waiting_user",
        text: "May I deploy?",
        replies: [{ id: "r", text: "yes, approved", at: "now" }],
        reply: "yes",
        approved: true,
      } as never);
      const stored = await store.get(one.id);
      expect(stored?.replies).toEqual([]);
      expect(stored?.status).toBe("waiting_user");
    });
  });
});
