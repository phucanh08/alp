/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore } from "@/stores/session-store";
import { getBotHostNow, useBotHost, useBotHostSync } from "./use-bot-host-sync";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));
const mocks = vi.hoisted(() => ({
  hosts: [{ serverId: "s1", label: "Laptop" }] as { serverId: string; label: string }[],
  offline: new Set<string>(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  getHostRuntimeStore: () => ({
    getSnapshot: (serverId: string) => ({ serverId }),
    getClient: () => null,
    getHosts: () => mocks.hosts,
  }),
  isHostRuntimeConnected: (snapshot: { serverId: string }) => !mocks.offline.has(snapshot.serverId),
}));

afterEach(() => {
  mocks.hosts = [{ serverId: "s1", label: "Laptop" }];
  mocks.offline.clear();
  useSessionStore.getState().clearSession("s1");
  useBotProfileStore.setState({ directoryByHost: {}, botHostId: null });
});

describe("useBotHostSync serverId", () => {
  it("still names the Bot's host after /clear, when no Bot agent exists", () => {
    useSessionStore.getState().initializeSession("s1", null as unknown as DaemonClient);
    useBotProfileStore.setState({ directoryByHost: { s1: "/home/u/alp-bot" } });
    const { result } = renderHook(() => useBotHostSync({ explicit: true }));
    expect(result.current.serverId).toBe("s1");
  });

  it("names the first connected host on the Bot screen when nothing is known yet", () => {
    const { result } = renderHook(() => useBotHostSync({ explicit: true }));
    expect(result.current.serverId).toBe("s1");
  });

  it("keeps the owner host while it is offline, even when another host is online", () => {
    mocks.hosts = [
      { serverId: "s1", label: "Laptop" },
      { serverId: "s2", label: "Server" },
    ];
    mocks.offline.add("s1");
    useBotProfileStore.setState({ directoryByHost: { s1: "/home/u/alp-bot" } });
    const { result } = renderHook(() => useBotHostSync({ explicit: true }));
    // The Bot lives on s1: with s1 down nothing is read or written on s2, and s2's grants are
    // never shown as the Bot's.
    expect(result.current.serverId).toBeNull();
    expect(result.current.ownerServerId).toBe("s1");
  });

  it("prefers the remembered Bot host over a host that only has a similarly named directory", () => {
    mocks.hosts = [
      { serverId: "s1", label: "Laptop" },
      { serverId: "s2", label: "Server" },
    ];
    mocks.offline.add("s1");
    useBotProfileStore.setState({ directoryByHost: { s1: "/home/u/alp-bot" } });
    useSessionStore.getState().initializeSession("s2", null as unknown as DaemonClient);
    useSessionStore
      .getState()
      .setWorkspaces(
        "s2",
        new Map([["w", { id: "w", workspaceDirectory: "/srv/alp-bot" }]]) as never,
      );
    const { result } = renderHook(() => useBotHostSync({ explicit: true }));
    expect(result.current.ownerServerId).toBe("s1");
    useSessionStore.getState().clearSession("s2");
  });

  it("keeps the host the Bot last ran on when several hosts are remembered", () => {
    mocks.hosts = [
      { serverId: "A", label: "A" },
      { serverId: "B", label: "B" },
    ];
    useBotProfileStore.setState({
      directoryByHost: { A: "/a/alp-bot", B: "/b/alp-bot" },
      botHostId: "B",
    });
    const { result } = renderHook(() => useBotHostSync({ explicit: true }));
    expect(result.current.ownerServerId).toBe("B");
  });
});

describe("getBotHostNow", () => {
  it("gives the same host as the hook, so a tap and a screen never disagree", () => {
    mocks.hosts = [
      { serverId: "a", label: "A" },
      { serverId: "b", label: "B" },
    ];
    mocks.offline.add("b");
    useBotProfileStore.setState({ botHostId: "b" });
    const hook = renderHook(() => useBotHost()).result.current;
    expect(getBotHostNow()).toEqual(hook);
    expect(hook).toEqual({ serverId: "b", connected: false });
  });
});
