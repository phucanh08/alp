/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { parentAddressLabels } from "@alp/protocol/agent-labels";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { buildBotMetadata } from "./bot-agent";
import { getBotCopy } from "./bot-copy";
import { useNeedsYouRows, useWorkingRows } from "./use-bot-rows";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => HOSTS,
}));

const HOSTS = [{ serverId: "s1", label: "Laptop" }];
const SERVER = "s1";
const copy = getBotCopy("en");

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    title: id,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    lastActivityAt: new Date(2026, 0, 1),
    createdAt: new Date(2026, 0, 1),
    workspaceId: "w1",
    labels: {},
    ...overrides,
  } as Agent;
}

function seed(agents: Agent[]) {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER, null as unknown as DaemonClient);
  store.setAgents(SERVER, new Map(agents.map((a) => [a.id, a])));
}

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER);
});

describe("Bot screen row hooks", () => {
  it("render once, without looping, against the real session store", () => {
    seed([
      agent("bot", { metadata: buildBotMetadata() }),
      agent("w", { labels: parentAddressLabels({ serverId: SERVER, agentId: "bot" }) }),
      agent("n", { requiresAttention: true, attentionReason: "finished" }),
    ]);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return { working: useWorkingRows(copy, "default"), needs: useNeedsYouRows(copy) };
    });
    // A selector that built new objects would re-render on every store notification and
    // throw "Maximum update depth exceeded" (React #185) before getting here.
    expect(renders).toBeLessThanOrEqual(2);
    expect(result.current.working.map((r) => r.agentId)).toEqual(["w"]);
    expect(result.current.needs.map((r) => r.agentId)).toEqual(["n"]);
  });

  it("keep the same rows while the store changes elsewhere, and update when an agent changes", () => {
    seed([
      agent("bot", { metadata: buildBotMetadata() }),
      agent("w", { labels: parentAddressLabels({ serverId: SERVER, agentId: "bot" }) }),
    ]);
    const { result } = renderHook(() => useWorkingRows(copy, "default"));
    const first = result.current;
    act(() => {
      useSessionStore.setState({ agentLastActivity: new Map() });
    });
    expect(result.current).toBe(first);
    act(() => {
      useSessionStore.getState().setAgents(
        SERVER,
        new Map([
          ["bot", agent("bot", { metadata: buildBotMetadata() })],
          [
            "w",
            agent("w", {
              status: "running",
              labels: parentAddressLabels({ serverId: SERVER, agentId: "bot" }),
            }),
          ],
        ]),
      );
    });
    expect(result.current[0]?.status).toBe("running");
  });
});
