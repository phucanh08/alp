import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBotTaskStore } from "@/stores/bot-task-store";
import {
  acquireBotTaskSync,
  BOT_TASK_POLL_MS,
  refreshBotTasks,
  type BotTaskSyncClient,
} from "./bot-task-sync";

function task(botId: string, number: number, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: `${botId}-${number}`,
    botId,
    number,
    title: `Việc ${number}`,
    description: "",
    createdBy: { kind: "user" },
    status: "queued",
    question: null,
    result: null,
    error: null,
    replies: [],
    attempts: 0,
    createdAt: "2026-12-22T10:00:00.000Z",
    updatedAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

const queue = (botId: string, blocked: string | null = null): BotTaskQueue => ({ botId, blocked });

class FakeClient implements BotTaskSyncClient {
  list = vi.fn<() => Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }>>();
  private updateHandlers = new Set<(message: never) => void>();
  private statusListeners = new Set<(state: { status: string }) => void>();
  status = "connected";

  listBotTasks() {
    return this.list();
  }
  on(_type: "bot.tasks.update", handler: (message: never) => void) {
    this.updateHandlers.add(handler);
    return () => this.updateHandlers.delete(handler);
  }
  subscribeConnectionStatus(listener: (state: { status: string }) => void) {
    this.statusListeners.add(listener);
    listener({ status: this.status });
    return () => this.statusListeners.delete(listener);
  }
  push(tasks: BotTask[], queues: BotTaskQueue[]) {
    for (const handler of this.updateHandlers) {
      handler({ type: "bot.tasks.update", payload: { tasks, queues } } as never);
    }
  }
  setStatus(status: string) {
    this.status = status;
    for (const listener of this.statusListeners) listener({ status });
  }
  get updateListeners() {
    return this.updateHandlers.size;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const entry = () => useBotTaskStore.getState().byHost.s1;

beforeEach(() => {
  useBotTaskStore.setState({ byHost: {}, changes: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("acquireBotTaskSync", () => {
  it("lists once on connect and applies updates for the Bots they name", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({
      tasks: [task("default", 1), task("devops", 1)],
      queues: [queue("default"), queue("devops")],
    });
    const release = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.list).toHaveBeenCalledTimes(1);
    expect(entry().tasks.map((t) => t.id)).toEqual(["default-1", "devops-1"]);

    client.push(
      [task("devops", 1, { status: "waiting_user" }), task("devops", 2)],
      [queue("devops", "no_agent")],
    );
    expect(
      entry()
        .tasks.map((t) => `${t.id}:${t.status}`)
        .sort(),
    ).toEqual(["default-1:queued", "devops-1:waiting_user", "devops-2:queued"]);
    expect(entry().queues.find((q) => q.botId === "devops")?.blocked).toBe("no_agent");
    release();
  });

  it("lists again after the connection comes back, so the list is right again", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValueOnce({ tasks: [task("devops", 1)], queues: [queue("devops")] });
    const release = acquireBotTaskSync("s1", client);
    await flush();

    client.setStatus("disconnected");
    client.list.mockResolvedValueOnce({
      tasks: [task("devops", 1, { status: "done" }), task("devops", 2)],
      queues: [queue("devops")],
    });
    client.setStatus("connected");
    await flush();

    expect(client.list).toHaveBeenCalledTimes(2);
    expect(entry().tasks.map((t) => `${t.number}:${t.status}`)).toEqual(["1:done", "2:queued"]);
    release();
  });

  it("waits for a connection before it lists", async () => {
    const client = new FakeClient();
    client.status = "connecting";
    client.list.mockResolvedValue({ tasks: [], queues: [] });
    const release = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.list).not.toHaveBeenCalled();
    client.setStatus("connected");
    await flush();
    expect(client.list).toHaveBeenCalledTimes(1);
    release();
  });

  it("shares one subscription between holders and stops with the last release", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({ tasks: [], queues: [] });
    const releaseA = acquireBotTaskSync("s1", client);
    const releaseB = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.updateListeners).toBe(1);
    expect(client.list).toHaveBeenCalledTimes(1);
    releaseA();
    releaseA();
    expect(client.updateListeners).toBe(1);
    releaseB();
    expect(client.updateListeners).toBe(0);
  });
});

describe("while the daemon's push does not arrive", () => {
  it("reads the list again on an interval, only while connected, and stops on release", async () => {
    vi.useFakeTimers();
    try {
      const client = new FakeClient();
      client.list.mockResolvedValue({ tasks: [task("devops", 1)], queues: [queue("devops")] });
      const release = acquireBotTaskSync("s1", client);
      await vi.advanceTimersByTimeAsync(0);
      expect(client.list).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(BOT_TASK_POLL_MS);
      expect(client.list).toHaveBeenCalledTimes(2);

      client.setStatus("disconnected");
      await vi.advanceTimersByTimeAsync(BOT_TASK_POLL_MS * 2);
      expect(client.list).toHaveBeenCalledTimes(2);

      release();
      client.setStatus("connected");
      await vi.advanceTimersByTimeAsync(BOT_TASK_POLL_MS * 2);
      expect(client.list).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

function slowFailingRead(): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(new Error("timed out")), BOT_TASK_POLL_MS + 1000);
  });
}

describe("a read slower than the poll", () => {
  it("ends, and shows its failure, instead of being asked again every tick", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = new FakeClient();
      client.list.mockImplementation(slowFailingRead);
      const release = acquireBotTaskSync("s1", client);
      await vi.advanceTimersByTimeAsync(BOT_TASK_POLL_MS * 3);
      expect(entry().status).toBe("failed");
      expect(entry().error).toBe("timed out");
      expect(client.list.mock.calls.length).toBeLessThanOrEqual(3);
      release();
      // Let a read still out end, so it does not hold the host's slot for the next test.
      await vi.advanceTimersByTimeAsync(BOT_TASK_POLL_MS * 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("refreshBotTasks", () => {
  it("does not put back an older list over an update that arrived while it was out", async () => {
    const client = new FakeClient();
    let resolveList: (value: { tasks: BotTask[]; queues: BotTaskQueue[] }) => void = () => {};
    client.list
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveList = resolve as typeof resolveList)),
      )
      .mockResolvedValueOnce({
        tasks: [task("devops", 1, { status: "waiting_user" })],
        queues: [queue("devops")],
      });
    const done = refreshBotTasks("s1", client);
    useBotTaskStore
      .getState()
      .applyUpdate("s1", [task("devops", 1, { status: "waiting_user" })], [queue("devops")]);
    resolveList({ tasks: [task("devops", 1)], queues: [queue("devops")] });
    await done;
    expect(entry().tasks[0].status).toBe("waiting_user");
    expect(client.list).toHaveBeenCalledTimes(2);
  });

  it("does not swallow a read asked for while the one before it fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = new FakeClient();
    const after = new FakeClient();
    let failFirst: (error: Error) => void = () => {};
    before.list.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failFirst = reject)),
    );
    after.list.mockResolvedValueOnce({ tasks: [task("devops", 7)], queues: [queue("devops")] });

    const first = refreshBotTasks("s1", before);
    // The connection came back with a new client while the old read was still out.
    const second = refreshBotTasks("s1", after);
    failFirst(new Error("connection closed"));
    await Promise.all([first, second]);

    expect(after.list).toHaveBeenCalledTimes(1);
    expect(entry().status).toBe("ready");
    expect(entry().tasks.map((t) => t.number)).toEqual([7]);
  });

  it("keeps the last good list and says why when a read fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = new FakeClient();
    client.list.mockResolvedValueOnce({ tasks: [task("devops", 1)], queues: [queue("devops")] });
    await refreshBotTasks("s1", client);
    client.list.mockRejectedValueOnce(new Error("offline"));
    await refreshBotTasks("s1", client);
    expect(entry().status).toBe("failed");
    expect(entry().error).toBe("offline");
    expect(entry().tasks).toHaveLength(1);
    // A read in the background does not flip a failed screen to "loading" and back.
    const seen: string[] = [];
    const stop = useBotTaskStore.subscribe((state) => seen.push(state.byHost.s1.status));
    client.list.mockRejectedValueOnce(new Error("offline"));
    await refreshBotTasks("s1", client);
    stop();
    expect(seen).not.toContain("loading");
    client.list.mockResolvedValueOnce({ tasks: [], queues: [] });
    await refreshBotTasks("s1", client);
    expect(entry().status).toBe("ready");
    expect(entry().error).toBeNull();
  });
});

describe("the task store", () => {
  it("ignores a returned task older than the one it holds", () => {
    useBotTaskStore
      .getState()
      .setList(
        "s1",
        [task("devops", 1, { updatedAt: "2026-12-22T11:00:00.000Z", status: "queued" })],
        [],
      );
    useBotTaskStore
      .getState()
      .upsertTask(
        "s1",
        task("devops", 1, { updatedAt: "2026-12-22T10:00:00.000Z", status: "waiting_user" }),
      );
    expect(entry().tasks[0].status).toBe("queued");
    useBotTaskStore
      .getState()
      .upsertTask(
        "s1",
        task("devops", 1, { updatedAt: "2026-12-22T12:00:00.000Z", status: "running" }),
      );
    expect(entry().tasks[0].status).toBe("running");
  });
});
