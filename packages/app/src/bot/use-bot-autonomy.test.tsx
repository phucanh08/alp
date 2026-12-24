/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { useAutonomyProjects, useBotAutonomy } from "./use-bot-autonomy";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

const mocks = vi.hoisted(() => ({
  client: {
    listBotAutonomyGrants: vi.fn(),
    createBotAutonomyGrant: vi.fn(),
    revokeBotAutonomyGrant: vi.fn(),
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => HOSTS,
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
}));

const HOSTS = [{ serverId: "s1", label: "Laptop" }];
const GRANT = {
  id: "bag_1",
  botId: "default",
  serverId: "s1",
  directory: "/work/demo",
  createdAt: "2026-12-06T10:00:00.000Z",
  expiresAt: null,
  createdBy: "client:app",
};

function seed(features: Record<string, boolean>) {
  const store = useSessionStore.getState();
  store.initializeSession("s1", null as unknown as DaemonClient);
  store.updateSessionServerInfo("s1", {
    serverId: "s1",
    hostname: "h",
    version: "1",
    features,
  } as never);
}

afterEach(() => {
  useSessionStore.getState().clearSession("s1");
  vi.clearAllMocks();
});

describe("useBotAutonomy", () => {
  it("does nothing on a host without the botAutonomy capability", async () => {
    seed({});
    const { result } = renderHook(() => useBotAutonomy("s1", "default"));
    expect(result.current.supported).toBe(false);
    await Promise.resolve();
    expect(mocks.client.listBotAutonomyGrants).not.toHaveBeenCalled();
  });

  it("lists grants, grants through the client and revokes, refreshing after each", async () => {
    seed({ botAutonomy: true });
    mocks.client.listBotAutonomyGrants.mockResolvedValue([GRANT]);
    mocks.client.createBotAutonomyGrant.mockResolvedValue(GRANT);
    mocks.client.revokeBotAutonomyGrant.mockResolvedValue(true);
    const { result } = renderHook(() => useBotAutonomy("s1", "default"));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.rows[0]).toMatchObject({
      id: "bag_1",
      hostLabel: "Laptop",
      name: "demo",
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.grant({
        serverId: "s1",
        directory: "/work/demo",
        expiresInMs: null,
      });
    });
    expect(ok).toBe(true);
    expect(mocks.client.createBotAutonomyGrant).toHaveBeenCalledWith({
      serverId: "s1",
      directory: "/work/demo",
      expiresInMs: null,
    });

    mocks.client.listBotAutonomyGrants.mockResolvedValue([]);
    await act(async () => {
      await result.current.revoke("bag_1");
    });
    expect(mocks.client.revokeBotAutonomyGrant).toHaveBeenCalledWith("bag_1");
    expect(result.current.rows).toEqual([]);
  });

  it("asks for and grants one Bot's grants only on a host with several Bots", async () => {
    seed({ botAutonomy: true, bots: true });
    mocks.client.listBotAutonomyGrants.mockResolvedValue([]);
    mocks.client.createBotAutonomyGrant.mockResolvedValue(GRANT);
    const { result } = renderHook(() => useBotAutonomy("s1", "devops"));
    await waitFor(() =>
      expect(mocks.client.listBotAutonomyGrants).toHaveBeenCalledWith({ botId: "devops" }),
    );
    await act(async () => {
      await result.current.grant({ serverId: "s1", directory: "/work/demo", expiresInMs: null });
    });
    expect(mocks.client.createBotAutonomyGrant).toHaveBeenCalledWith({
      botId: "devops",
      serverId: "s1",
      directory: "/work/demo",
      expiresInMs: null,
    });
  });

  it("sends no Bot id to a host that does not know several Bots", async () => {
    seed({ botAutonomy: true });
    mocks.client.listBotAutonomyGrants.mockResolvedValue([]);
    renderHook(() => useBotAutonomy("s1", "default"));
    await waitFor(() => expect(mocks.client.listBotAutonomyGrants).toHaveBeenCalled());
    expect(mocks.client.listBotAutonomyGrants).toHaveBeenCalledWith({ botId: undefined });
  });

  it("reports a failed grant instead of throwing", async () => {
    seed({ botAutonomy: true });
    mocks.client.listBotAutonomyGrants.mockResolvedValue([]);
    mocks.client.createBotAutonomyGrant.mockRejectedValue(
      new Error("Grant directory does not exist"),
    );
    const { result } = renderHook(() => useBotAutonomy("s1", "default"));
    let ok = true;
    await act(async () => {
      ok = await result.current.grant({ serverId: "s1", directory: "/nope", expiresInMs: null });
    });
    expect(ok).toBe(false);
    expect(result.current.error).toBe("Grant directory does not exist");
  });

  it("renders once, without looping, against the real session store", () => {
    seed({ botAutonomy: true });
    mocks.client.listBotAutonomyGrants.mockResolvedValue([]);
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return { projects: useAutonomyProjects(), autonomy: useBotAutonomy("s1", "default") };
    });
    // A selector that built new objects would loop here (React #185) before the assertion runs.
    expect(renders).toBeLessThanOrEqual(3);
    act(() => {
      useSessionStore.setState({ agentLastActivity: new Map() });
    });
    expect(renders).toBeLessThanOrEqual(4);
  });
});
