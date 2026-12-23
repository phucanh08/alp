/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { buildBotMetadata, buildSpecialistMetadata } from "./bot-agent";
import { useExistingBotAgent } from "./use-existing-bot-agent";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

function agent(id: string, metadata: Agent["metadata"]): Agent {
  return { id, createdAt: new Date(2026, 0, 1), metadata } as Agent;
}

function seed(serverId: string, agents: Agent[]) {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null as unknown as DaemonClient);
  store.setAgents(serverId, new Map(agents.map((a) => [a.id, a])));
}

afterEach(() => {
  useSessionStore.getState().clearSession("A");
  useSessionStore.getState().clearSession("B");
});

describe("useExistingBotAgent with the same Bot on two hosts", () => {
  // B reaches the store before A, as after a reload where A was slow to connect.
  const both = () => {
    seed("B", [
      agent("b-default", buildBotMetadata()),
      agent("b-devops", buildSpecialistMetadata("devops")),
    ]);
    seed("A", [
      agent("a-default", buildBotMetadata()),
      agent("a-devops", buildSpecialistMetadata("devops")),
    ]);
  };

  it("takes the agent of the host that holds the Bot, whatever order the store has", () => {
    both();
    expect(renderHook(() => useExistingBotAgent("default", "A")).result.current).toEqual({
      serverId: "A",
      agentId: "a-default",
    });
    expect(renderHook(() => useExistingBotAgent("devops", "A")).result.current).toEqual({
      serverId: "A",
      agentId: "a-devops",
    });
  });

  it("never falls back to another host's agent, and has none without a host", () => {
    seed("B", [agent("b-default", buildBotMetadata())]);
    expect(renderHook(() => useExistingBotAgent("default", "A")).result.current).toBeNull();
    expect(renderHook(() => useExistingBotAgent("default", null)).result.current).toBeNull();
  });
});
