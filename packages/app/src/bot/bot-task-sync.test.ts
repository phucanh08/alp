import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBotTaskStore } from "@/stores/bot-task-store";
import {
  acquireBotTaskSync,
  refreshBotTasks,
  type BotTaskObservation,
  type BotTaskSyncClient,
} from "./bot-task-sync";

type Observer = Parameters<BotTaskObservation["subscribe"]>[0];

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

/** A client whose `observeBotTasks` behaves like the real one: snapshot on subscribe and reconnect. */
class FakeClient implements BotTaskSyncClient {
  list = vi.fn<() => Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }>>();
  observeCalls = 0;
  released = 0;
  observeError: Error | null = null;
  private observers = new Set<Observer>();

  listBotTasks() {
    return this.list();
  }
  observeBotTasks(): BotTaskObservation {
    this.observeCalls += 1;
    if (this.observeError) throw this.observeError;
    return {
      subscribe: (observer) => {
        this.observers.add(observer);
        // The first snapshot comes with the subscription, as on a connected client.
        observer.snapshot({});
        return () => {
          this.observers.delete(observer);
        };
      },
      release: async () => {
        this.released += 1;
      },
    };
  }
  /** A reconnect: the subscription is made again and its snapshot runs again. */
  reconnect() {
    for (const observer of this.observers) observer.snapshot({});
  }
  push(tasks: BotTask[], queues: BotTaskQueue[]) {
    for (const observer of this.observers) {
      observer.update({ type: "bot.tasks.update", payload: { tasks, queues } });
    }
  }
  fail(error: Error) {
    for (const observer of this.observers) observer.error?.(error);
  }
  get subscribers() {
    return this.observers.size;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const entry = () => useBotTaskStore.getState().byHost.s1;

beforeEach(() => {
  useBotTaskStore.setState({ byHost: {}, changes: {} });
});
afterEach(() => vi.restoreAllMocks());

describe("acquireBotTaskSync", () => {
  it("lists once after subscribing and applies updates for the Bots they name", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({
      tasks: [task("default", 1), task("devops", 1)],
      queues: [queue("default"), queue("devops")],
    });
    const release = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.observeCalls).toBe(1);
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

  it("reads the list again each time the subscription comes back, and never on a timer", async () => {
    vi.useFakeTimers();
    try {
      const client = new FakeClient();
      client.list.mockResolvedValueOnce({ tasks: [task("devops", 1)], queues: [queue("devops")] });
      const release = acquireBotTaskSync("s1", client);
      await vi.advanceTimersByTimeAsync(0);
      expect(client.list).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.list).toHaveBeenCalledTimes(1);

      client.list.mockResolvedValueOnce({
        tasks: [task("devops", 1, { status: "done" }), task("devops", 2)],
        queues: [queue("devops")],
      });
      client.reconnect();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.list).toHaveBeenCalledTimes(2);
      expect(entry().tasks.map((t) => `${t.number}:${t.status}`)).toEqual(["1:done", "2:queued"]);
      release();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares one subscription between holders and releases it with the last one", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({ tasks: [], queues: [] });
    const releaseA = acquireBotTaskSync("s1", client);
    const releaseB = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.observeCalls).toBe(1);
    expect(client.list).toHaveBeenCalledTimes(1);
    releaseA();
    releaseA();
    expect(client.subscribers).toBe(1);
    releaseB();
    expect(client.subscribers).toBe(0);
    expect(client.released).toBe(1);
  });

  it("says why when the host cannot push, and when the subscription fails", async () => {
    const old = new FakeClient();
    old.observeError = new Error("Update the host to see Bot tasks live.");
    acquireBotTaskSync("s1", old)();
    expect(entry().status).toBe("failed");
    expect(entry().error).toBe("Update the host to see Bot tasks live.");

    useBotTaskStore.setState({ byHost: {}, changes: {} });
    const client = new FakeClient();
    client.list.mockResolvedValue({ tasks: [], queues: [] });
    const release = acquireBotTaskSync("s1", client);
    await flush();
    client.fail(new Error("not allowed"));
    expect(entry().error).toBe("not allowed");
    release();
  });

  it("keeps the failure after an update and reads the whole list again, which ends it", async () => {
    const client = new FakeClient();
    client.list.mockRejectedValueOnce(new Error("busy"));
    client.list.mockResolvedValue({ tasks: [], queues: [{ botId: "cafe", blocked: null }] });
    const release = acquireBotTaskSync("s1", client);
    await flush();
    expect(entry().status).toBe("failed");
    client.push([], [{ botId: "devops", blocked: null }]);
    // The update alone does not say the other Bots' lists are known.
    expect(entry().status).toBe("failed");
    await flush();
    expect(client.list).toHaveBeenCalledTimes(2);
    expect(entry().status).toBe("ready");
    expect(entry().error).toBeNull();
    release();
  });

  it("subscribes again for the same client after a failed subscribe or a failed subscription", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({ tasks: [], queues: [] });
    client.observeError = new Error("offline");
    acquireBotTaskSync("s1", client);
    expect(entry().status).toBe("failed");

    // The connection came back: the next holder gets a live subscription, not the dead one.
    client.observeError = null;
    const release = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.subscribers).toBe(1);
    client.fail(new Error("timed out"));
    const again = acquireBotTaskSync("s1", client);
    await flush();
    expect(client.observeCalls).toBe(3);
    release();
    again();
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
