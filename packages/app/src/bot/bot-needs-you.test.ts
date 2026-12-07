import { describe, expect, it } from "vitest";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { buildBotMetadata } from "./bot-agent";
import { selectNeedsYouRows } from "./bot-needs-you";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    title: id,
    status: "idle",
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    lastActivityAt: new Date(2026, 0, 1),
    createdAt: new Date(2026, 0, 1),
    workspaceId: "w1",
    ...overrides,
  } as Agent;
}

function workspace(overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return { id: "w1", name: "main", projectDisplayName: "Alp", ...overrides } as WorkspaceDescriptor;
}

function session(agents: Agent[], workspaces: WorkspaceDescriptor[] = [workspace()]) {
  return {
    agents: new Map(agents.map((a) => [a.id, a])),
    workspaces: new Map(workspaces.map((w) => [w.id, w])),
  };
}

const hostLabels = new Map([
  ["h1", "Laptop"],
  ["h2", "Server"],
]);

function select(sessions: Record<string, ReturnType<typeof session>>) {
  return selectNeedsYouRows({ sessions, hostLabels, untitled: "Untitled" });
}

describe("selectNeedsYouRows", () => {
  it("lists a pending permission, an error and an unseen finished agent", () => {
    const rows = select({
      h1: session([
        agent("perm", {
          pendingPermissions: [
            {
              id: "p",
              request: { command: "rm -rf /secret" },
            } as unknown as Agent["pendingPermissions"][number],
          ],
        }),
        agent("err", { status: "error", requiresAttention: true, attentionReason: "error" }),
        agent("done", { requiresAttention: true, attentionReason: "finished" }),
        agent("quiet"),
      ]),
    });
    expect(rows.map((r) => [r.agentId, r.reason])).toEqual([
      ["perm", "permission"],
      ["err", "error"],
      ["done", "finished"],
    ]);
  });

  it("spans hosts and names the host and workspace", () => {
    const rows = select({
      h1: session([agent("a", { requiresAttention: true, attentionReason: "finished" })]),
      h2: session(
        [agent("b", { requiresAttention: true, attentionReason: "finished", workspaceId: "w9" })],
        [workspace({ id: "w9", name: "feature", projectDisplayName: "Site" })],
      ),
    });
    expect(rows).toHaveLength(2);
    const b = rows.find((r) => r.agentId === "b");
    expect(b).toMatchObject({
      serverId: "h2",
      hostLabel: "Server",
      workspaceLabel: "Site · feature",
    });
    expect(rows.find((r) => r.agentId === "a")?.workspaceLabel).toBe("Alp · main");
  });

  it("excludes the Bot, archived and background agents", () => {
    const attention = { requiresAttention: true, attentionReason: "finished" as const };
    const rows = select({
      h1: session([
        agent("bot", { ...attention, metadata: buildBotMetadata() }),
        agent("old", { ...attention, archivedAt: new Date() }),
        agent("bg", { ...attention, background: true }),
        agent("ok", attention),
      ]),
    });
    expect(rows.map((r) => r.agentId)).toEqual(["ok"]);
  });

  it("carries labels and ids only, never the permission request", () => {
    const rows = select({
      h1: session([
        agent("perm", {
          pendingPermissions: [
            {
              id: "p",
              request: { command: "rm -rf /secret" },
            } as unknown as Agent["pendingPermissions"][number],
          ],
        }),
      ]),
    });
    expect(JSON.stringify(rows)).not.toContain("rm -rf");
    expect(Object.keys(rows[0]).sort()).toEqual(
      [
        "agentId",
        "hostLabel",
        "key",
        "reason",
        "serverId",
        "title",
        "workspaceId",
        "workspaceLabel",
      ].sort(),
    );
  });

  it("orders by reason, then newest first, and falls back for untitled agents", () => {
    const rows = select({
      h1: session([
        agent("old", {
          title: null,
          requiresAttention: true,
          attentionReason: "finished",
          attentionTimestamp: new Date(2026, 1, 1),
        }),
        agent("new", {
          requiresAttention: true,
          attentionReason: "finished",
          attentionTimestamp: new Date(2026, 2, 1),
        }),
      ]),
    });
    expect(rows.map((r) => r.agentId)).toEqual(["new", "old"]);
    expect(rows[1].title).toBe("Untitled");
  });
});
