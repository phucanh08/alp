/**
 * @vitest-environment jsdom
 */
import type { BotTask } from "@alp/protocol/bot-tasks";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { useSessionStore } from "@/stores/session-store";
import {
  BotTaskAddedEarlierError,
  useBotTaskActions,
  useBotTaskNeedsUserCounts,
  useBotTasks,
} from "./use-bot-tasks";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

const mocks = vi.hoisted(() => ({
  client: {
    listBotTasks: vi.fn(),
    createBotTask: vi.fn(),
    updateBotTask: vi.fn(),
    observeBotTasks: vi.fn(() => ({
      subscribe: (observer: { snapshot: (value: unknown) => void }) => {
        observer.snapshot({});
        return () => {};
      },
      release: async () => {},
    })),
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeIsConnected: () => true,
}));

function task(id: string, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id,
    botId: "devops",
    number: 1,
    title: "Renew SSL",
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

function seedHost(features: Record<string, boolean>) {
  useSessionStore.setState({
    sessions: { s1: { serverInfo: { features } } as never },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  useBotTaskStore.setState({ byHost: {}, changes: {} });
  mocks.client.listBotTasks.mockResolvedValue({ tasks: [], queues: [] });
});

describe("a host without botTasks", () => {
  it("has no tasks, no counts and never asks the daemon, even if the store holds some", async () => {
    seedHost({ bots: true });
    useBotTaskStore.getState().setList("s1", [task("a", { status: "waiting_user" })], []);
    const tasks = renderHook(() => useBotTasks("s1", "devops"));
    const counts = renderHook(() => useBotTaskNeedsUserCounts("s1"));
    await act(async () => {});
    expect(tasks.result.current.supported).toBe(false);
    expect(tasks.result.current.tasks).toEqual([]);
    expect(tasks.result.current.status).toBe("idle");
    expect(counts.result.current.size).toBe(0);
    expect(mocks.client.listBotTasks).not.toHaveBeenCalled();
    expect(mocks.client.observeBotTasks).not.toHaveBeenCalled();
  });

  it("starts reading as soon as the host says it has tasks", async () => {
    seedHost({ bots: true, botTasks: true });
    mocks.client.listBotTasks.mockResolvedValue({
      tasks: [task("a", { status: "waiting_user" })],
      queues: [{ botId: "devops", blocked: "no_agent" }],
    });
    const tasks = renderHook(() => useBotTasks("s1", "devops"));
    await act(async () => {});
    expect(tasks.result.current.supported).toBe(true);
    expect(tasks.result.current.blocked).toBe("no_agent");
    expect(tasks.result.current.tasks).toHaveLength(1);
  });
});

describe("adding a task with the client's own key", () => {
  const input = { botId: "devops", title: "New job", description: "", clientTaskId: "key-1" };

  it("sends the key with the create and reads nothing before it", async () => {
    seedHost({ botTasks: true });
    mocks.client.createBotTask.mockResolvedValue(task("new", { title: "New job" }));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add(input);
    expect(mocks.client.createBotTask).toHaveBeenCalledWith({
      botId: "devops",
      title: "New job",
      description: "",
      clientTaskId: "key-1",
    });
    expect(mocks.client.updateBotTask).not.toHaveBeenCalled();
    // The only read is the one after the create, to put the queue in order.
    const reads = mocks.client.listBotTasks.mock.invocationCallOrder;
    const creates = mocks.client.createBotTask.mock.invocationCallOrder;
    expect(reads.every((order) => order > creates[0])).toBe(true);
  });

  it("edits the task the key already made to the new words when the user changed them", async () => {
    seedHost({ botTasks: true });
    // The daemon answers the repeated key with the task it made from the first words.
    mocks.client.createBotTask.mockResolvedValue(
      task("new", { title: "New job", description: "" }),
    );
    mocks.client.updateBotTask.mockResolvedValue(task("new", { title: "New job v2" }));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add({ ...input, title: "New job v2" });
    expect(mocks.client.updateBotTask).toHaveBeenCalledWith({
      id: "new",
      title: "New job v2",
      description: "",
    });
  });

  it("says the earlier try was saved and is already running, and edits nothing", async () => {
    seedHost({ botTasks: true });
    // The key made a task that has since started; the new words cannot go into it.
    mocks.client.createBotTask.mockResolvedValue(
      task("new", { title: "New job", status: "running" }),
    );
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await expect(actions.add({ ...input, title: "New job v2" })).rejects.toBeInstanceOf(
      BotTaskAddedEarlierError,
    );
    expect(mocks.client.updateBotTask).not.toHaveBeenCalled();
  });

  it("treats any state but queued as an earlier add that went on", async () => {
    seedHost({ botTasks: true });
    for (const status of ["waiting_user", "failed", "cancelled"] as const) {
      mocks.client.createBotTask.mockResolvedValueOnce(task("new", { title: "New job", status }));
      const actions = renderHook(() => useBotTaskActions("s1")).result.current;
      await expect(actions.add({ ...input, title: "New job v2" })).rejects.toBeInstanceOf(
        BotTaskAddedEarlierError,
      );
    }
    expect(mocks.client.updateBotTask).not.toHaveBeenCalled();
  });
});
