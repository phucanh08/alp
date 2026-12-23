import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore } from "@/stores/session-store";
import { buildBotMetadata } from "./bot-agent";
import { saveBotProfileToHost } from "./save-bot-profile";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

const mocks = vi.hoisted(() => ({
  hosts: [
    { serverId: "a", label: "A" },
    { serverId: "b", label: "B" },
  ],
  asked: [] as string[],
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getHosts: () => mocks.hosts,
    getSnapshot: (serverId: string) => ({ serverId }),
    getClient: (serverId: string) => {
      mocks.asked.push(serverId);
      return null;
    },
  }),
  isHostRuntimeConnected: () => true,
}));

afterEach(() => {
  mocks.asked.length = 0;
  useSessionStore.getState().clearSession("b");
  useBotProfileStore.setState({ directoryByHost: {}, botHostId: null });
});

describe("saveBotProfileToHost", () => {
  it("writes to the host that holds the Bot, by the rule every other place uses", () => {
    // Both hosts are connected and A comes first, but the Bot's agent is on B.
    useSessionStore.getState().initializeSession("b", null as unknown as DaemonClient);
    useSessionStore
      .getState()
      .setAgents(
        "b",
        new Map([
          ["bot", { id: "bot", createdAt: new Date(), metadata: buildBotMetadata() } as never],
        ]),
      );
    saveBotProfileToHost();
    return Promise.resolve().then(() => expect(mocks.asked).toEqual(["b"]));
  });
});
