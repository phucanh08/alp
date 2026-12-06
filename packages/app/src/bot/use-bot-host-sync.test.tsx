/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore } from "@/stores/session-store";
import { useBotHostSync } from "./use-bot-host-sync";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => HOSTS,
  getHostRuntimeStore: () => ({ getSnapshot: () => ({}), getClient: () => null }),
  isHostRuntimeConnected: () => true,
}));

const HOSTS = [{ serverId: "s1", label: "Laptop" }];

afterEach(() => {
  useSessionStore.getState().clearSession("s1");
  useBotProfileStore.setState({ directoryByHost: {} });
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
});
