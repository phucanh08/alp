import { WebSocket } from "ws";
import {
  DaemonClient as PublicDaemonClient,
  type WebSocketLike,
} from "@alp/client/internal/daemon-client";
import type { BotTask } from "@alp/protocol/bot-tasks";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { createTestAlpDaemon, type TestAlpDaemon } from "../../../test-utils/alp-daemon.js";
import { WebSocketRuntimeMetricsWindow } from "../../../websocket/runtime-metrics.js";

interface Update {
  tasks: BotTask[];
  queues: Array<{ botId: string; blocked: string | null }>;
}

/**
 * The daemon also pushes when what blocks a Bot's queue changes (the default Bot's agent cannot
 * open here), with the same tasks. These tests are about task changes, so such a push is dropped.
 */
function keepTaskChange(into: Update[], next: Update, last = into.at(-1)): void {
  if (last && JSON.stringify(last.tasks) === JSON.stringify(next.tasks)) return;
  into.push(next);
}
const poll = <T>(read: () => T) => expect.poll(read, { timeout: 15_000 });
const titlesOf = (tasks: Array<{ title: string }> | undefined) => tasks?.map(titleOf);
const titleOf = (task: { title: string }) => task.title;

/** A client that speaks the wire directly, so the test sees exactly which frames arrive. */
class RawPeer {
  readonly frames: Array<{ type?: string; message?: { type?: string; payload?: unknown } }> = [];
  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (data, binary) => {
      if (!binary) this.frames.push(JSON.parse(data.toString()));
    });
  }

  static async connect(
    port: number,
    clientId: string,
    sessionPermissions?: string[],
    ownedSubscriptions = true,
  ): Promise<RawPeer> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const peer = new RawPeer(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    socket.send(
      JSON.stringify({
        type: "hello",
        clientType: "browser",
        clientId,
        protocolVersion: 1,
        appVersion: "0.8.0",
        capabilities: ownedSubscriptions ? { owned_subscriptions: true } : {},
        ...(sessionPermissions ? { sessionPermissions } : {}),
      }),
    );
    await poll(() => peer.has("status")).toBe(true);
    return peer;
  }

  has(type: string): boolean {
    return this.frames.some((frame) => frame.message?.type === type);
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify({ type: "session", message }));
  }

  async subscribe(requestId: string): Promise<void> {
    this.send({
      type: "session.events.set_subscription.request",
      requestId,
      events: ["bot.tasks.update"],
    });
    await poll(() => this.has("session.events.set_subscription.response")).toBe(true);
  }

  updates(): Update[] {
    const kept: Update[] = [];
    for (const frame of this.frames) {
      if (frame.message?.type === "bot.tasks.update") {
        keepTaskChange(kept, frame.message.payload as Update);
      }
    }
    return kept;
  }

  close(): void {
    this.socket.terminate();
  }
}

/**
 * `bot.tasks.update` over a real WebSocket on a real daemon: only a client that subscribed to it
 * (through `session.events.set_subscription`) and may read gets it, and the daemon does not
 * count it as an undeliverable message.
 */
describe("bot.tasks.update is a subscribable event", () => {
  let daemon: TestAlpDaemon;
  let actor: PublicDaemonClient;
  let fakeHome: string;
  let realHome: string | undefined;
  let counter: ReturnType<typeof vi.spyOn>;
  const sockets: WebSocket[] = [];
  const opened: Array<{ close(): Promise<void> | void }> = [];

  const makeClient = (clientId: string, captureSockets = false) => {
    const client = new PublicDaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      clientId,
      appVersion: "0.8.0",
      reconnect: { enabled: false },
      webSocketFactory: (url) => {
        const socket = new WebSocket(url);
        if (captureSockets) sockets.push(socket);
        return socket as unknown as WebSocketLike;
      },
    });
    opened.push(client);
    return client;
  };
  const rejections = () =>
    counter.mock.calls.filter(([name]) => name === "applicationJsonRejected").length;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 400));

  beforeEach(async () => {
    realHome = process.env.HOME;
    fakeHome = createTempDirSync("alp-bot-events-home-");
    process.env.HOME = fakeHome;
    counter = vi.spyOn(WebSocketRuntimeMetricsWindow.prototype, "incrementCounter");
    daemon = await createTestAlpDaemon({ mcpEnabled: false });
    actor = makeClient("events-actor");
    await actor.connect();
  });
  afterEach(async () => {
    for (const client of opened.splice(0)) await client.close();
    sockets.length = 0;
    await daemon.close();
    counter.mockRestore();
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
    removeTempDirSync(fakeHome);
  });

  test("a subscribed client hears a task added, changed and cancelled; the daemon rejects nothing", async () => {
    const watcher = makeClient("events-watcher");
    await watcher.connect();
    expect(watcher.supportsBotTasks()).toBe(true);
    const updates: Update[] = [];
    const snapshots: string[] = [];
    const observation = watcher.observeBotTasks();
    observation.subscribe({
      snapshot: (payload) => snapshots.push(payload.subscriptionId ?? ""),
      update: (message) => {
        if (message.type === "bot.tasks.update") keepTaskChange(updates, message.payload);
      },
      error: () => undefined,
    });
    // Subscribe first, then list: nothing between the two is missed.
    await poll(() => snapshots.length).toBe(1);
    // A change after the subscription and before the list is neither lost nor shown twice.
    const early = await actor.createBotTask({ botId: "default", title: "early" });
    const listed = await watcher.listBotTasks({ botId: "default" });
    expect(titlesOf(listed.tasks)).toEqual(["early"]);
    await poll(() => updates.length).toBe(1);
    expect(updates[0]?.tasks[0]?.id).toBe(early.id);
    await actor.cancelBotTask(early.id);
    await poll(() => updates.length).toBe(2);
    updates.length = 0;

    const task = await actor.createBotTask({ botId: "default", title: "first" });
    await poll(() => updates.length).toBe(1);
    expect(updates[0]).toMatchObject({
      tasks: [
        { title: "early", status: "cancelled" },
        { id: task.id, title: "first", status: "queued" },
      ],
      queues: [{ botId: "default" }],
    });

    await actor.updateBotTask({ id: task.id, title: "renamed" });
    await poll(() => updates.at(-1)?.tasks[1]?.title).toBe("renamed");
    await actor.cancelBotTask(task.id);
    await poll(() => updates.at(-1)?.tasks[1]?.status).toBe("cancelled");
    await actor.requeueBotTask(task.id);
    await poll(() => updates.at(-1)?.tasks[1]?.status).toBe("queued");
    expect(rejections()).toBe(0);
  }, 60_000);

  test("a client that did not subscribe hears nothing, even after it listed tasks", async () => {
    const quiet = await RawPeer.connect(daemon.port, "events-quiet");
    quiet.send({ type: "bot.tasks.list.request", requestId: "list-1", botId: "default" });
    await poll(() => quiet.has("bot.tasks.list.response")).toBe(true);

    await actor.createBotTask({ botId: "default", title: "one" });
    const added = await actor.createBotTask({ botId: "default", title: "two" });
    await actor.cancelBotTask(added.id);
    await flush();
    expect(quiet.updates()).toEqual([]);
    expect(rejections()).toBe(0);
    quiet.close();
  }, 60_000);

  test("a client that cannot own subscriptions is not sent the event even when it asks", async () => {
    const legacy = await RawPeer.connect(daemon.port, "events-legacy", undefined, false);
    const modern = await RawPeer.connect(daemon.port, "events-modern");
    await legacy.subscribe("legacy");
    await modern.subscribe("modern");
    await actor.createBotTask({ botId: "default", title: "one" });
    await poll(() => modern.updates().length).toBe(1);
    await flush();
    expect(legacy.updates()).toEqual([]);
    expect(rejections()).toBe(0);
    legacy.close();
    modern.close();
  }, 60_000);

  test("a client without the right to read hears nothing", async () => {
    const blind = await RawPeer.connect(daemon.port, "events-blind", ["daemon.read"]);
    const reader = await RawPeer.connect(daemon.port, "events-reader", [
      "daemon.read",
      "workspace.read",
    ]);
    await blind.subscribe("blind");
    await reader.subscribe("reader");

    await actor.createBotTask({ botId: "default", title: "secret" });
    await poll(() => reader.updates().length).toBe(1);
    await flush();
    expect(blind.updates()).toEqual([]);
    expect(JSON.stringify(blind.frames)).not.toContain("secret");
    expect(rejections()).toBe(0);
    blind.close();
    reader.close();
  }, 60_000);

  test("after a reconnect the client subscribes again, and a list after it catches up", async () => {
    const watcher = makeClient("events-reconnect", true);
    await watcher.connect();
    const updates: Update[] = [];
    const snapshots: string[] = [];
    watcher.observeBotTasks().subscribe({
      snapshot: (payload) => snapshots.push(payload.subscriptionId ?? ""),
      update: (message) => {
        if (message.type === "bot.tasks.update") keepTaskChange(updates, message.payload);
      },
      error: () => undefined,
    });
    await poll(() => snapshots.length).toBe(1);
    await actor.createBotTask({ botId: "default", title: "before" });
    await poll(() => updates.length).toBe(1);

    sockets[0]!.terminate();
    await poll(() => watcher.getConnectionState().status).not.toBe("connected");
    // Missed while the connection was down: only a list brings it back.
    await actor.createBotTask({ botId: "default", title: "during" });
    await watcher.connect();
    await poll(() => snapshots.length).toBe(2);
    expect(snapshots[1]).not.toBe(snapshots[0]);
    expect(titlesOf((await watcher.listBotTasks({ botId: "default" })).tasks)).toEqual([
      "before",
      "during",
    ]);

    await actor.createBotTask({ botId: "default", title: "after" });
    await poll(() => titlesOf(updates.at(-1)?.tasks)).toEqual(["before", "during", "after"]);
    expect(rejections()).toBe(0);
  }, 60_000);

  test("after the subscription is released the daemon stops sending", async () => {
    const watcher = makeClient("events-release");
    await watcher.connect();
    const updates: Update[] = [];
    const observation = watcher.observeBotTasks();
    observation.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "bot.tasks.update") keepTaskChange(updates, message.payload);
      },
      error: () => undefined,
    });
    await actor.createBotTask({ botId: "default", title: "one" });
    await poll(() => updates.length).toBe(1);
    await observation.release();
    await actor.createBotTask({ botId: "default", title: "two" });
    await flush();
    expect(updates).toHaveLength(1);
    expect(rejections()).toBe(0);
  }, 60_000);
});
