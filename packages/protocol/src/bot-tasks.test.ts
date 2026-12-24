import { describe, expect, it } from "vitest";

import { BOT_TASK_STATUSES, BotTaskSchema } from "./bot-tasks.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

const task = {
  id: "t1",
  botId: "default",
  number: 1,
  title: "Deploy",
  description: "",
  createdBy: { kind: "user" },
  status: "queued",
  question: null,
  result: null,
  error: null,
  replies: [],
  attempts: 0,
  createdAt: "2026-12-22T00:00:00.000Z",
  updatedAt: "2026-12-22T00:00:00.000Z",
};

describe("Bot task messages", () => {
  it("keeps the six statuses of the record", () => {
    expect(BOT_TASK_STATUSES).toEqual([
      "queued",
      "running",
      "waiting_user",
      "done",
      "failed",
      "cancelled",
    ]);
  });

  it("reads a task from a daemon that predates waitingReason, and a reason it does not know", () => {
    expect(BotTaskSchema.parse(task).waitingReason).toBeUndefined();
    expect(BotTaskSchema.parse({ ...task, waitingReason: "no_report" }).waitingReason).toBe(
      "no_report",
    );
    expect(BotTaskSchema.parse({ ...task, waitingReason: "from_the_future" }).waitingReason).toBe(
      "from_the_future",
    );
  });

  it("records an agent as the creator", () => {
    expect(
      BotTaskSchema.parse({ ...task, createdBy: { kind: "agent", agentId: "main-1" } }).createdBy,
    ).toEqual({ kind: "agent", agentId: "main-1" });
    expect(BotTaskSchema.safeParse({ ...task, createdBy: { kind: "bot" } }).success).toBe(false);
  });

  it("parses the seven requests", () => {
    const requests = [
      { type: "bot.tasks.list.request", requestId: "1" },
      { type: "bot.tasks.list.request", requestId: "1", botId: "default" },
      { type: "bot.task.create.request", requestId: "1", botId: "default", title: "x" },
      { type: "bot.task.update.request", requestId: "1", id: "t1", title: "y" },
      { type: "bot.task.cancel.request", requestId: "1", id: "t1" },
      { type: "bot.task.move.request", requestId: "1", id: "t1", to: "first" },
      { type: "bot.task.requeue.request", requestId: "1", id: "t1" },
      { type: "bot.task.reply.request", requestId: "1", id: "t1", replyId: "r1", text: "ok" },
    ];
    for (const request of requests) {
      expect(SessionInboundMessageSchema.parse(request)).toMatchObject(request);
    }
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "bot.task.move.request",
        requestId: "1",
        id: "t1",
        to: "last",
      }).success,
    ).toBe(false);
  });

  it("parses a response and the update event", () => {
    expect(
      SessionOutboundMessageSchema.parse({
        type: "bot.task.reply.response",
        payload: { requestId: "1", task, error: null },
      }),
    ).toMatchObject({ type: "bot.task.reply.response" });
    expect(
      SessionOutboundMessageSchema.parse({
        type: "bot.tasks.list.response",
        payload: {
          requestId: "1",
          tasks: [task],
          queues: [{ botId: "default", blocked: "no_agent" }],
          error: null,
        },
      }),
    ).toMatchObject({ type: "bot.tasks.list.response" });
    expect(
      SessionOutboundMessageSchema.parse({
        type: "bot.tasks.update",
        payload: { tasks: [task], queues: [{ botId: "default", blocked: null }] },
      }),
    ).toMatchObject({ type: "bot.tasks.update" });
  });

  it("advertises the capability as an optional server_info feature, so an older daemon or client parses", () => {
    const base = {
      type: "status",
      payload: { status: "server_info", serverId: "srv", hostname: null, version: null },
    };
    // A daemon from before Bot tasks sends no flag; a client reads that as "not supported".
    const older = SessionOutboundMessageSchema.parse({
      ...base,
      payload: { ...base.payload, features: { bots: true } },
    }) as { payload: { features?: { botTasks?: boolean } } };
    expect(older.payload.features?.botTasks).toBeUndefined();
    const newer = SessionOutboundMessageSchema.parse({
      ...base,
      payload: { ...base.payload, features: { bots: true, botTasks: true } },
    }) as { payload: { features?: { botTasks?: boolean } } };
    expect(newer.payload.features?.botTasks).toBe(true);
  });
});
