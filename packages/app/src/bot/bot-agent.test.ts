import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { BOT_METADATA_KEY, buildBotMetadata, findBotAgent, resolveBotTarget } from "./bot-agent";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return { id, createdAt: new Date(2026, 0, 1), ...overrides } as Agent;
}

describe("findBotAgent", () => {
  it("returns null when no agent carries the bot metadata", () => {
    expect(findBotAgent([agent("a"), agent("b", { metadata: { other: "x" } })])).toBeNull();
  });

  it("finds the agent created with the bot metadata", () => {
    const bot = agent("bot", { metadata: buildBotMetadata() });
    expect(findBotAgent([agent("a"), bot])?.id).toBe("bot");
    expect(Object.keys(buildBotMetadata())).toEqual([BOT_METADATA_KEY]);
  });

  it("ignores an archived bot so first use starts again", () => {
    const archived = agent("old", { metadata: buildBotMetadata(), archivedAt: new Date() });
    expect(findBotAgent([archived])).toBeNull();
  });

  it("keeps the oldest live bot when there are several", () => {
    const older = agent("older", { metadata: buildBotMetadata(), createdAt: new Date(2026, 0, 1) });
    const newer = agent("newer", { metadata: buildBotMetadata(), createdAt: new Date(2026, 5, 1) });
    expect(findBotAgent([newer, older])?.id).toBe("older");
  });
});

describe("resolveBotTarget", () => {
  const bot = (id: string) =>
    agent(id, { metadata: buildBotMetadata(), workspaceId: "w1" }) as Agent;
  const base = {
    pendingWorkspaceDraftId: () => null,
    pendingNewWorkspaceDraftId: () => null,
    newDraftId: () => "fresh",
  };

  it("reopens the Bot of the active host", () => {
    const target = resolveBotTarget({
      ...base,
      active: { serverId: "a", workspaceId: "w" },
      agentsByServer: new Map([
        ["a", [bot("b1")]],
        ["b", [bot("b2")]],
      ]),
    });
    expect(target).toEqual({ kind: "agent", serverId: "a", agentId: "b1", workspaceId: "w1" });
  });

  it("scopes per host: another host's Bot does not satisfy the active host", () => {
    const target = resolveBotTarget({
      ...base,
      active: { serverId: "a", workspaceId: "w" },
      agentsByServer: new Map([
        ["a", []],
        ["b", [bot("b2")]],
      ]),
    });
    expect(target).toEqual({
      kind: "workspace-draft",
      serverId: "a",
      workspaceId: "w",
      draftId: "fresh",
    });
  });

  it("reuses the pending workspace draft", () => {
    const target = resolveBotTarget({
      ...base,
      pendingWorkspaceDraftId: () => "pending",
      active: { serverId: "a", workspaceId: "w" },
      agentsByServer: new Map([["a", []]]),
    });
    expect(target).toMatchObject({ kind: "workspace-draft", draftId: "pending" });
  });

  it("from Home reopens an existing Bot instead of creating a second one", () => {
    const target = resolveBotTarget({
      ...base,
      active: null,
      agentsByServer: new Map([["b", [bot("b2")]]]),
    });
    expect(target).toMatchObject({ kind: "agent", serverId: "b", agentId: "b2" });
  });

  it("from Home with no Bot opens the New workspace picker, reusing a pending draft", () => {
    const none = resolveBotTarget({ ...base, active: null, agentsByServer: new Map() });
    expect(none).toEqual({ kind: "new-workspace-draft", draftId: "fresh" });
    const pending = resolveBotTarget({
      ...base,
      pendingNewWorkspaceDraftId: () => "p",
      active: null,
      agentsByServer: new Map(),
    });
    expect(pending).toEqual({ kind: "new-workspace-draft", draftId: "p" });
  });
});
