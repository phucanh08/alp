/**
 * @vitest-environment jsdom
 */
import type { BotTask } from "@alp/protocol/bot-tasks";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { useSessionStore } from "@/stores/session-store";
import {
  BotTaskAddUnverifiedError,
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

describe("adding a task twice after a lost answer", () => {
  const input = { botId: "devops", title: "New job", description: "" };

  it("does not create it again when the list shows the first try was saved", async () => {
    seedHost({ botTasks: true });
    useBotTaskStore.getState().setList("s1", [task("old")], []);
    mocks.client.listBotTasks.mockResolvedValue({
      tasks: [task("old"), task("new", { title: "New job", number: 2 })],
      queues: [],
    });
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add({ ...input, retry: { seen: new Set(["old"]), drafts: [input] } });
    expect(mocks.client.createBotTask).not.toHaveBeenCalled();
  });

  it("creates it when the list shows it is missing", async () => {
    seedHost({ botTasks: true });
    useBotTaskStore.getState().setList("s1", [task("old")], []);
    mocks.client.listBotTasks.mockResolvedValue({ tasks: [task("old")], queues: [] });
    mocks.client.createBotTask.mockResolvedValue(task("new", { title: "New job", number: 2 }));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add({ ...input, retry: { seen: new Set(["old"]), drafts: [input] } });
    expect(mocks.client.createBotTask).toHaveBeenCalledTimes(1);
  });

  it("refuses to create it blindly when the list cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    seedHost({ botTasks: true });
    mocks.client.listBotTasks.mockRejectedValue(new Error("offline"));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await expect(
      actions.add({ ...input, retry: { seen: new Set(), drafts: [input] } }),
    ).rejects.toBeInstanceOf(BotTaskAddUnverifiedError);
    expect(mocks.client.createBotTask).not.toHaveBeenCalled();
  });

  it("edits the saved task to the new words when the user changed them before retrying", async () => {
    seedHost({ botTasks: true });
    useBotTaskStore.getState().setList("s1", [task("old")], []);
    mocks.client.listBotTasks.mockResolvedValue({
      tasks: [task("old"), task("new", { title: "New job", number: 2 })],
      queues: [],
    });
    mocks.client.updateBotTask.mockResolvedValue(task("new", { title: "New job v2", number: 2 }));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add({
      botId: "devops",
      title: "New job v2",
      description: "",
      retry: { seen: new Set(["old"]), drafts: [input, { title: "New job v2", description: "" }] },
    });
    expect(mocks.client.createBotTask).not.toHaveBeenCalled();
    expect(mocks.client.updateBotTask).toHaveBeenCalledWith({
      id: "new",
      title: "New job v2",
      description: "",
    });
  });

  it("creates it straight away on a first try", async () => {
    seedHost({ botTasks: true });
    mocks.client.createBotTask.mockResolvedValue(task("new", { title: "New job" }));
    const actions = renderHook(() => useBotTaskActions("s1")).result.current;
    await actions.add(input);
    expect(mocks.client.createBotTask).toHaveBeenCalledTimes(1);
    // The only read is the one after the create, to put the queue in order.
    const reads = mocks.client.listBotTasks.mock.invocationCallOrder;
    const creates = mocks.client.createBotTask.mock.invocationCallOrder;
    expect(reads.every((order) => order > creates[0])).toBe(true);
  });
});
