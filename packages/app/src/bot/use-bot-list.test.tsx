/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import type { BotProfile } from "@alp/protocol/bots";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBotListStore } from "@/stores/bot-list-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { buildBotMetadata, buildSpecialistMetadata } from "./bot-agent";
import { useBotList, useOtherBotDirectoriesByHost } from "./use-bot-list";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

const mocks = vi.hoisted(() => ({
  hosts: [{ serverId: "s1", label: "Laptop" }],
  connected: new Set<string>(["s1"]),
  client: { listBotProfiles: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  isHostRuntimeConnected: (snapshot: { connected: boolean } | null) => snapshot?.connected === true,
  getHostRuntimeStore: () => ({
    getSnapshot: (serverId: string) => ({ connected: mocks.connected.has(serverId) }),
    getClient: (serverId: string) => (mocks.connected.has(serverId) ? mocks.client : null),
  }),
}));

function bot(id: string, overrides: Partial<BotProfile> = {}): BotProfile {
  return {
    id,
    name: id,
    icon: null,
    specialty: "",
    provider: null,
    model: null,
    projects: [],
    directory: `/home/u/alp-bots/${id}`,
    ...overrides,
  };
}

const namesOf = (bots: readonly BotProfile[]) => bots.map((candidate) => candidate.name);

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    title: id,
    status: "idle",
    createdAt: new Date(2026, 0, 1),
    cwd: "/x",
    labels: {},
    ...overrides,
  } as Agent;
}

function seed(features: Record<string, boolean>, agents: Agent[] = []) {
  const store = useSessionStore.getState();
  store.initializeSession("s1", null as unknown as DaemonClient);
  store.updateSessionServerInfo("s1", {
    serverId: "s1",
    hostname: "h",
    version: "1",
    features,
  } as never);
  store.setAgents("s1", new Map(agents.map((a) => [a.id, a])));
}

beforeEach(() => {
  mocks.connected = new Set(["s1"]);
  useBotProfileStore.setState({ directoryByHost: { s1: "/home/u/alp-bot" }, botHostId: "s1" });
});

afterEach(() => {
  useSessionStore.getState().clearSession("s1");
  useBotListStore.setState({ byHost: {}, edits: {} });
  vi.clearAllMocks();
});

describe("useBotList", () => {
  it("reads the Bot host's list once it is connected and supports several Bots", async () => {
    seed({ bots: true });
    mocks.client.listBotProfiles.mockResolvedValue({
      bots: [bot("default"), bot("devops")],
      botsDirectory: null,
    });
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useBotList();
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.serverId).toBe("s1");
    expect(result.current.bots.map((b) => b.id)).toEqual(["default", "devops"]);
    // A selector that built new objects would loop (React #185) long before this.
    expect(renders).toBeLessThan(10);
  });

  it("is not settled by a list cached before it mounted, only by its own read", async () => {
    seed({ bots: true });
    useBotListStore.getState().setBots("s1", [bot("default")]);
    let finish!: (listing: { bots: BotProfile[]; botsDirectory: string | null }) => void;
    mocks.client.listBotProfiles.mockReturnValue(
      new Promise<{ bots: BotProfile[]; botsDirectory: string | null }>(
        (resolve) => (finish = resolve),
      ),
    );
    const { result } = renderHook(() => useBotList());
    expect(result.current.status).toBe("ready");
    expect(result.current.settled).toBe(false);
    await act(async () => finish({ bots: [bot("default"), bot("cafe")], botsDirectory: null }));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.bots.map((b) => b.id)).toEqual(["default", "cafe"]);
  });

  it("asks nothing of a host without the capability and lists no Bots", async () => {
    seed({});
    const { result } = renderHook(() => useBotList());
    await Promise.resolve();
    expect(mocks.client.listBotProfiles).not.toHaveBeenCalled();
    expect(result.current.supported).toBe(false);
    expect(result.current.bots).toEqual([]);
  });

  it("finds the Bot host by its capability on a device that never opened the Bot", async () => {
    useBotProfileStore.setState({ directoryByHost: {}, botHostId: null });
    seed({ bots: true });
    mocks.client.listBotProfiles.mockResolvedValue({
      bots: [bot("default"), bot("devops")],
      botsDirectory: null,
    });
    const { result } = renderHook(() => useBotList());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.serverId).toBe("s1");
    expect(result.current.bots.map((b) => b.id)).toEqual(["default", "devops"]);
  });

  it("skips a connected host that cannot keep several Bots", () => {
    useBotProfileStore.setState({ directoryByHost: {}, botHostId: null });
    seed({});
    const { result } = renderHook(() => useBotList());
    expect(result.current.serverId).toBeNull();
    expect(mocks.client.listBotProfiles).not.toHaveBeenCalled();
  });

  it("shows no Bots while the Bot host is offline", () => {
    seed({ bots: true });
    mocks.connected = new Set();
    const { result } = renderHook(() => useBotList());
    expect(mocks.client.listBotProfiles).not.toHaveBeenCalled();
    // The host stays the Bot's; it reads as offline, with no Bots listed.
    expect(result.current.serverId).toBe("s1");
    expect(result.current.connected).toBe(false);
    expect(result.current.bots).toEqual([]);
  });

  it("reads again when a Bot's turn ends, so a rename in the chat reaches the list", async () => {
    seed({ bots: true }, [
      agent("a1", { metadata: buildSpecialistMetadata("devops"), status: "running" }),
    ]);
    mocks.client.listBotProfiles.mockResolvedValue({
      bots: [bot("default"), bot("devops")],
      botsDirectory: null,
    });
    const { result } = renderHook(() => useBotList());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const reads = mocks.client.listBotProfiles.mock.calls.length;
    mocks.client.listBotProfiles.mockResolvedValue({
      bots: [bot("default"), bot("devops", { name: "Ops" })],
      botsDirectory: null,
    });
    act(() => {
      useSessionStore
        .getState()
        .setAgents(
          "s1",
          new Map([
            ["a1", agent("a1", { metadata: buildSpecialistMetadata("devops"), status: "idle" })],
          ]),
        );
    });
    await waitFor(() => expect(namesOf(result.current.bots)).toEqual(["default", "Ops"]));
    expect(mocks.client.listBotProfiles.mock.calls.length).toBeGreaterThan(reads);
  });
});

describe("useOtherBotDirectoriesByHost", () => {
  it("covers the list and any live Bot agent, but not the first Bot", () => {
    seed({ bots: true }, [
      agent("first", { metadata: buildBotMetadata(), cwd: "/home/u/alp-bot" }),
      agent("fresh", { metadata: buildSpecialistMetadata("cafe"), cwd: "/home/u/alp-bots/cafe" }),
    ]);
    useBotListStore.getState().setBots("s1", [bot("default"), bot("devops")]);
    const { result } = renderHook(() => useOtherBotDirectoriesByHost());
    expect(result.current).toEqual({ s1: ["/home/u/alp-bots/devops", "/home/u/alp-bots/cafe"] });
  });
});

describe("the Bot host with two hosts that both hold the same Bots", () => {
  const holds = (serverId: string) => {
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null as unknown as DaemonClient);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: serverId,
      version: "1",
      features: { bots: true },
    } as never);
    store.setAgents(
      serverId,
      new Map([
        [`${serverId}-default`, agent(`${serverId}-default`, { metadata: buildBotMetadata() })],
        [
          `${serverId}-devops`,
          agent(`${serverId}-devops`, { metadata: buildSpecialistMetadata("devops") }),
        ],
      ]),
    );
  };

  beforeEach(() => {
    mocks.hosts = [
      { serverId: "A", label: "A" },
      { serverId: "B", label: "B" },
    ];
    // B reached the store first, as after a reload where A was slow to connect.
    holds("B");
    holds("A");
    useBotProfileStore.setState({ directoryByHost: {}, botHostId: null });
  });

  afterEach(() => {
    useSessionStore.getState().clearSession("A");
    useSessionStore.getState().clearSession("B");
    mocks.hosts = [{ serverId: "s1", label: "Laptop" }];
  });

  it("stays on the pinned host when it drops, and reads it as offline", () => {
    useBotProfileStore.setState({ botHostId: "A" });
    mocks.connected = new Set(["B"]);
    const { result } = renderHook(() => useBotList());
    expect(result.current.serverId).toBe("A");
    expect(result.current.connected).toBe(false);
    expect(result.current.bots).toEqual([]);
    expect(mocks.client.listBotProfiles).not.toHaveBeenCalled();
  });

  it("does not hop to B when an unpinned A drops after a reload", () => {
    mocks.connected = new Set(["B"]);
    const { result } = renderHook(() => useBotList());
    expect(result.current.serverId).toBe("A");
    expect(result.current.connected).toBe(false);
  });

  it("moves only when the pinned host is removed from the app", () => {
    useBotProfileStore.setState({ botHostId: "A" });
    mocks.hosts = [{ serverId: "B", label: "B" }];
    mocks.connected = new Set(["B"]);
    const { result } = renderHook(() => useBotList());
    expect(result.current.serverId).toBe("B");
  });
});
