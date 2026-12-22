import type { SessionOutboundMessage } from "@alp/protocol/messages";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { BotTaskService } from "./service.js";
import { BotTaskStore } from "./store.js";
import { BotTasksSession } from "./session.js";

const logger = pino({ level: "silent" });

describe("BotTasksSession", () => {
  let alpHome: string;
  let store: BotTaskStore;
  let emitted: SessionOutboundMessage[];
  let session: BotTasksSession;
  let n: number;
  let blockedNow: string | null;
  let blockedListeners: Array<(botId: string) => void>;

  const send = async (msg: Record<string, unknown>) => {
    await session.dispatch(msg as never);
  };
  const last = () => emitted.at(-1) as { type: string; payload: Record<string, unknown> };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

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
    session = new BotTasksSession({
      host: { emit: (message) => emitted.push(message) },
      service,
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
    await send({ type: "bot.tasks.list.request", requestId: "r1" });
    emitted.length = 0;
    blockedNow = "no_ready_provider";
    for (const listener of blockedListeners) listener("default");
    await flush();
    expect(last()).toMatchObject({
      type: "bot.tasks.update",
      payload: { queues: [{ botId: "default", blocked: "no_ready_provider" }] },
    });
    session.dispose();
    expect(blockedListeners).toEqual([]);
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

  it("pushes the changed Bot's whole list to a client that listed, until it is disposed", async () => {
    await send({ type: "bot.tasks.list.request", requestId: "1" });
    emitted.length = 0;
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await flush();
    expect(last()).toMatchObject({
      type: "bot.tasks.update",
      payload: {
        tasks: [{ title: "a" }],
        queues: [{ botId: "default", blocked: null }],
      },
    });
    session.dispose();
    emitted.length = 0;
    await store.create({ botId: "default", title: "b", createdBy: { kind: "user" } });
    await flush();
    expect(emitted).toEqual([]);
  });

  it("does not push to a client that never listed", async () => {
    await store.create({ botId: "default", title: "a", createdBy: { kind: "user" } });
    await flush();
    expect(emitted).toEqual([]);
  });
});
