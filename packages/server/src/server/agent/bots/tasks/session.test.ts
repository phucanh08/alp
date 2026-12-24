import type { SessionOutboundMessage } from "@alp/protocol/messages";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { BotDelegation } from "./delegation.js";
import { BotTaskService } from "./service.js";
import { BotTaskStore } from "./store.js";
import { BotTasksSession } from "./session.js";

const logger = pino({ level: "silent" });

const callers: Record<
  string,
  { metadata: object; labels: Record<string, string>; projectRoot: string }
> = {
  "main-1": { metadata: {}, labels: {}, projectRoot: "/project" },
  "worker-1": {
    metadata: {},
    labels: { "paseo.parent-agent-id": "main-1" },
    projectRoot: "/project",
  },
  "stray-1": { metadata: {}, labels: {}, projectRoot: "/elsewhere" },
};

describe("BotTasksSession", () => {
  let alpHome: string;
  let store: BotTaskStore;
  let emitted: SessionOutboundMessage[];
  let session: BotTasksSession;
  let n: number;
  let blockedNow: string | null;
  let blockedListeners: Array<(botId: string) => void>;
  let delegation: BotDelegation;

  const send = async (msg: Record<string, unknown>) => {
    await session.dispatch(msg as never);
  };
  const last = () => emitted.at(-1) as { type: string; payload: Record<string, unknown> };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** For a push that must come: a fixed wait is too short on a busy machine. */
  const pushed = () =>
    vi.waitFor(() =>
      expect(emitted.some((message) => message.type === "bot.tasks.update")).toBe(true),
    );

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-session-", { cleanup: "manual" });
    n = 1;
    emitted = [];
    blockedNow = null;
    blockedListeners = [];
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    const service = new BotTaskService({
      store,
      dispatcher: {
        poke: () => undefined,
        blockedOf: async () => blockedNow,
        onBlockedChange: (listener) => {
          blockedListeners.push(listener);
          return () => {
            blockedListeners = blockedListeners.filter((entry) => entry !== listener);
          };
        },
      },
      runtime: { withdraw: async () => undefined },
      hasBot: async (botId) => botId === "default",
      logger,
    });
    delegation = new BotDelegation({
      service,
      bots: {
        list: async () => [
          {
            id: "default",
            name: null,
            icon: null,
            specialty: "",
            provider: null,
            model: null,
            projects: ["/project"],
            directory: "/d",
          },
        ],
      },
      callerOf: async (id) => callers[id] ?? null,
    });
    session = new BotTasksSession({
      host: { emit: (message) => emitted.push(message) },
      service,
      delegation,
      logger,
    });
  });
  afterEach(() => {
    session.dispose();
    removeTempDirSync(alpHome);
  });

  it("ignores everything when the daemon keeps no Bot tasks", () => {
    const off = new BotTasksSession({ host: { emit: vi.fn() }, service: undefined, logger });
    expect(off.dispatch({ type: "bot.tasks.list.request", requestId: "1" })).toBeUndefined();
  });

  it("ignores messages that are not about tasks", () => {
    expect(session.dispatch({ type: "bot.profiles.list.request", requestId: "1" })).toBeUndefined();
  });

  it("adds a task as the user, then lists it", async () => {
    await send({
      type: "bot.task.create.request",
      requestId: "r1",
      botId: "default",
      title: " Deploy ",
      description: "to staging",
    });
    expect(last()).toMatchObject({
      type: "bot.task.create.response",
      payload: {
        requestId: "r1",
        error: null,
        task: { number: 1, title: "Deploy", createdBy: { kind: "user" }, status: "queued" },
      },
    });
    await send({ type: "bot.tasks.list.request", requestId: "r2" });
    expect(last()).toMatchObject({
      type: "bot.tasks.list.response",
      payload: {
        requestId: "r2",
        tasks: [{ title: "Deploy" }],
        queues: [{ botId: "default", blocked: null }],
        error: null,
      },
    });
  });

  it("pushes the queue when what keeps a Bot's queue from moving changes", async () => {
    session.observe(true); // a client subscribed to bot.tasks.update
    await send({ type: "bot.tasks.list.request", requestId: "r1" });
    emitted.length = 0;
    blockedNow = "no_ready_provider";
    for (const listener of blockedListeners) listener("default");
    await pushed();
    expect(last()).toMatchObject({
      type: "bot.tasks.update",
      payload: { queues: [{ botId: "default", blocked: "no_ready_provider" }] },
    });
    session.observe(false);
    expect(blockedListeners).toEqual([]);
  });

  it("a client that only listed hears nothing when the queue is blocked", async () => {
    await send({ type: "bot.tasks.list.request", requestId: "r1" });
    emitted.length = 0;
    blockedNow = "no_ready_provider";
    for (const listener of blockedListeners) listener("default");
    await flush();
    expect(emitted).toEqual([]);
  });

  it("answers an error instead of throwing", async () => {
    await send({ type: "bot.task.create.request", requestId: "r1", botId: "ghost", title: "x" });
    expect(last()).toMatchObject({
      type: "bot.task.create.response",
      payload: { requestId: "r1", task: null, error: expect.stringContaining("ghost") },
    });
    await send({ type: "bot.task.cancel.request", requestId: "r2", id: "missing" });
    expect(last().payload).toMatchObject({ task: null, error: expect.stringContaining("missing") });
  });

  it("runs the whole user side: edit, first, cancel, retry, answer", async () => {
    const add = (title: string) =>
      store.create({ botId: "default", title, createdBy: { kind: "user" } });
    const one = await add("one");
    const two = await add("two");
    await send({ type: "bot.task.update.request", requestId: "1", id: one.id, title: "uno" });
    expect(last().payload.task.title).toBe("uno");
    await send({ type: "bot.task.move.request", requestId: "2", id: two.id, to: "first" });
    expect((await store.list("default")).map((task) => task.title)).toEqual(["two", "uno"]);
    await send({ type: "bot.task.cancel.request", requestId: "3", id: two.id });
    expect(last().payload.task.status).toBe("cancelled");
    await send({ type: "bot.task.requeue.request", requestId: "4", id: two.id });
    expect(last().payload.task.status).toBe("queued");

    await store.claimNext("default", "a");
    const running = (await store.running())[0]!;
    await store.report("default", running.id, { status: "waiting_user", text: "which?" });
    await send({
      type: "bot.task.reply.request",
      requestId: "5",
      id: running.id,
      replyId: "c1",
      text: "staging",
    });
    expect(last().payload.task).toMatchObject({ status: "queued", replies: [{ id: "c1" }] });
    await send({
      type: "bot.task.reply.request",
      requestId: "6",
      id: running.id,
      replyId: "c1",
      text: "staging",
    });
    expect(last().payload.task.replies).toHaveLength(1);
  });

  it("pushes the changed Bot's whole list while an event subscription wants it, and stops after", async () => {
    session.observe(true);
    emitted.length = 0;
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await pushed();
    expect(last()).toMatchObject({
      type: "bot.tasks.update",
      payload: {
        tasks: [{ title: "a" }],
        queues: [{ botId: "default", blocked: null }],
      },
    });
    session.observe(false);
    emitted.length = 0;
    await store.create({ botId: "default", title: "b", createdBy: { kind: "user" } });
    await flush();
    expect(emitted).toEqual([]);
  });

  it("stops pushing when the session ends, and asking twice listens once", async () => {
    session.observe(true);
    session.observe(true);
    emitted.length = 0;
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await pushed();
    await flush();
    expect(emitted.filter((message) => message.type === "bot.tasks.update")).toHaveLength(1);
    session.dispose();
    emitted.length = 0;
    await store.create({ botId: "default", title: "b", createdBy: { kind: "user" } });
    await flush();
    expect(emitted).toEqual([]);
  });

  it("does not push to a client that listed but did not subscribe", async () => {
    await send({ type: "bot.tasks.list.request", requestId: "1" });
    emitted.length = 0;
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await flush();
    expect(emitted).toEqual([]);
  });

  it("never answers a list with tasks older than an update it sends after it", async () => {
    session.observe(true);
    emitted.length = 0;
    const service = (session as unknown as { options: { service: BotTaskService } }).options
      .service;
    const read = service.list.bind(service);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The list reads the (empty) store, then is held while a task is added.
    vi.spyOn(service, "list").mockImplementationOnce(async (botId) => {
      const before = await read(botId);
      await gate;
      return before;
    });
    const listing = send({ type: "bot.tasks.list.request", requestId: "1" });
    await flush();
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await flush();
    release();
    await listing;
    await pushed();
    const order = emitted.map((message) => message.type);
    expect(order).toEqual(["bot.tasks.list.response", "bot.tasks.update"]);
    // What arrives last is the newest.
    expect((emitted.at(-1) as { payload: { tasks: unknown[] } }).payload.tasks).toHaveLength(1);
  });

  it("drops a push that was waiting when the subscription ended", async () => {
    session.observe(true);
    emitted.length = 0;
    const service = (session as unknown as { options: { service: BotTaskService } }).options
      .service;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const snapshot = service.snapshot.bind(service);
    vi.spyOn(service, "snapshot").mockImplementationOnce(async (botIds) => {
      await gate;
      return snapshot(botIds);
    });
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await flush();
    session.observe(false);
    session.observe(true);
    release();
    await flush();
    expect(emitted).toEqual([]);
  });

  describe("a request from an agent that runs the CLI", () => {
    const create = (callerAgentId: string, over: Record<string, unknown> = {}) =>
      send({
        type: "bot.task.create.request",
        requestId: "r1",
        botId: "default",
        title: "Deploy",
        callerAgentId,
        ...over,
      });

    it("adds the task as that agent, under the Main's rules", async () => {
      await create("main-1");
      expect(last()).toMatchObject({
        payload: { error: null, task: { createdBy: { kind: "agent", agentId: "main-1" } } },
      });
    });

    it.each([
      ["a worker", "worker-1", /Only a Main/],
      ["an agent in another project", "stray-1", /does not look after this project/],
      ["an agent the daemon does not know", "ghost", /Only a Main/],
    ])("refuses %s, and adds nothing", async (_name, agentId, message) => {
      await create(agentId);
      expect(last()).toMatchObject({ payload: { task: null } });
      expect(String(last().payload.error)).toMatch(message);
      expect(await store.list()).toEqual([]);
    });

    it("cancels only a task that agent gave", async () => {
      await create("main-1");
      const mine = (await store.list())[0]!;
      const users = await store.create({
        botId: "default",
        title: "users",
        createdBy: { kind: "user" },
      });
      await send({
        type: "bot.task.cancel.request",
        requestId: "r2",
        id: users.id,
        callerAgentId: "main-1",
      });
      expect(last()).toMatchObject({ payload: { task: null } });
      expect((await store.get(users.id))?.status).toBe("queued");
      await send({
        type: "bot.task.cancel.request",
        requestId: "r3",
        id: mine.id,
        callerAgentId: "main-1",
      });
      expect(last()).toMatchObject({ payload: { task: { status: "cancelled" }, error: null } });
    });

    it("keeps the user's own requests as they were", async () => {
      await send({
        type: "bot.task.create.request",
        requestId: "r1",
        botId: "default",
        title: "mine",
      });
      const mine = (await store.list())[0]!;
      expect(mine.createdBy).toEqual({ kind: "user" });
      await send({ type: "bot.task.cancel.request", requestId: "r2", id: mine.id });
      expect(last()).toMatchObject({ payload: { task: { status: "cancelled" } } });
    });

    it("says so when the daemon has no rules for agents", async () => {
      const off = new BotTasksSession({
        host: { emit: (message) => emitted.push(message) },
        service: (session as unknown as { options: { service: BotTaskService } }).options.service,
        logger,
      });
      await off.dispatch({
        type: "bot.task.create.request",
        requestId: "r9",
        botId: "default",
        title: "x",
        callerAgentId: "main-1",
      } as never);
      expect(last()).toMatchObject({ payload: { task: null } });
      expect(await store.list()).toEqual([]);
    });
  });
});
