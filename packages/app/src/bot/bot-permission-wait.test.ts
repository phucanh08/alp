import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { buildBotMetadata, buildSpecialistMetadata } from "./bot-agent";
import { botsAwaitingPermission, isTaskAwaitingPermission } from "./bot-permission-wait";

const request = { id: "p" } as unknown as Agent["pendingPermissions"][number];
function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    createdAt: new Date(2026, 0, 1),
    pendingPermissions: [],
    ...overrides,
  } as Agent;
}

describe("botsAwaitingPermission", () => {
  it("names the Bots whose live agent has a request open, once each", () => {
    const set = botsAwaitingPermission([
      agent("default", { metadata: buildBotMetadata(), pendingPermissions: [request, request] }),
      agent("devops", {
        metadata: buildSpecialistMetadata("devops"),
        pendingPermissions: [request],
      }),
      agent("cafe", { metadata: buildSpecialistMetadata("cafe") }),
      agent("worker", { pendingPermissions: [request] }),
      agent("old", {
        metadata: buildSpecialistMetadata("old"),
        pendingPermissions: [request],
        archivedAt: new Date(),
      }),
    ]);
    expect([...set].sort()).toEqual(["default", "devops"]);
  });

  it("also counts a request only the session's own list holds, as after a cache restore", () => {
    const set = botsAwaitingPermission(
      [agent("a1", { metadata: buildSpecialistMetadata("devops") })],
      [{ agentId: "a1" }, { agentId: "someone-else" }],
    );
    expect([...set]).toEqual(["devops"]);
  });

  it("marks only a running task of a Bot that waits", () => {
    const set = new Set(["devops"]);
    expect(isTaskAwaitingPermission({ botId: "devops", status: "running" }, set)).toBe(true);
    expect(isTaskAwaitingPermission({ botId: "devops", status: "queued" }, set)).toBe(false);
    expect(isTaskAwaitingPermission({ botId: "cafe", status: "running" }, set)).toBe(false);
  });
});
