import { parentAddressLabels } from "@alp/protocol/agent-labels";
import { describe, expect, it } from "vitest";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { buildBotMetadata, buildSpecialistMetadata } from "./bot-agent";
import { selectWorkingRows } from "./bot-working";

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
    labels: {},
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
  ["h2", "Paseo"],
]);
const bot = agent("bot", { metadata: buildBotMetadata() });
const ofBot = (serverId = "h1") => parentAddressLabels({ serverId, agentId: "bot" });

function select(sessions: Record<string, ReturnType<typeof session>>) {
  return selectWorkingRows({ sessions, hostLabels, untitled: "Untitled" });
}

describe("selectWorkingRows", () => {
  it("lists only children of the Bot, across hosts, with host and workspace labels", () => {
    const rows = select({
      h1: session([
        bot,
        agent("mine", { labels: ofBot() }),
        agent("main-agent"),
        agent("other-parent", {
          labels: parentAddressLabels({ serverId: "h1", agentId: "main-agent" }),
        }),
      ]),
      h2: session(
        [agent("remote", { labels: ofBot("h1"), workspaceId: "w9" })],
        [workspace({ id: "w9", name: "fix-x", projectDisplayName: "Site" })],
      ),
    });
    expect(rows.map((r) => [r.serverId, r.agentId, r.hostLabel, r.workspaceLabel])).toEqual([
      ["h1", "mine", "Laptop", "Alp · main"],
      ["h2", "remote", "Paseo", "Site · fix-x"],
    ]);
  });

  it("treats a parent label with no server as the same host", () => {
    const rows = select({
      h1: session([bot, agent("mine", { labels: { "paseo.parent-agent-id": "bot" } })]),
      h2: session([agent("elsewhere", { labels: { "paseo.parent-agent-id": "bot" } })]),
    });
    expect(rows.map((r) => r.agentId)).toEqual(["mine"]);
  });

  it("leaves out archived workers and the Bot itself, keeps workers of an archived Bot", () => {
    const archivedBot = agent("old-bot", { metadata: buildBotMetadata(), archivedAt: new Date() });
    const rows = select({
      h1: session([
        bot,
        archivedBot,
        agent("gone", { labels: ofBot(), archivedAt: new Date() }),
        agent("kept", { labels: parentAddressLabels({ serverId: "h1", agentId: "old-bot" }) }),
      ]),
    });
    expect(rows.map((r) => r.agentId)).toEqual(["kept"]);
  });

  it("maps statuses and orders waiting, error, running, done, newest first", () => {
    const at = (day: number) => new Date(2026, 0, day);
    const rows = select({
      h1: session([
        bot,
        agent("done-old", { labels: ofBot(), lastActivityAt: at(1) }),
        agent("done-new", { labels: ofBot(), lastActivityAt: at(5) }),
        agent("run", { labels: ofBot(), status: "running", lastActivityAt: at(2) }),
        agent("init", { labels: ofBot(), status: "initializing", lastActivityAt: at(3) }),
        agent("err", { labels: ofBot(), status: "error" }),
        agent("wait", {
          labels: ofBot(),
          status: "running",
          pendingPermissions: [{ id: "p" } as unknown as Agent["pendingPermissions"][number]],
        }),
      ]),
    });
    expect(rows.map((r) => [r.agentId, r.status])).toEqual([
      ["wait", "waiting"],
      ["err", "error"],
      ["init", "running"],
      ["run", "running"],
      ["done-new", "done"],
      ["done-old", "done"],
    ]);
  });

  it("returns nothing without a Bot and names the untitled worker", () => {
    expect(select({ h1: session([agent("a", { labels: ofBot() })]) })).toEqual([]);
    const [row] = select({ h1: session([bot, agent("t", { labels: ofBot(), title: null })]) });
    expect(row?.title).toBe("Untitled");
  });

  it("carries labels and ids only", () => {
    const [row] = select({
      h1: session([bot, agent("w", { labels: { ...ofBot(), secret: "s3cr3t" } })]),
    });
    expect(JSON.stringify(row)).not.toContain("s3cr3t");
  });
});

describe("selectWorkingRows by Bot", () => {
  const devops = agent("devops", { metadata: buildSpecialistMetadata("devops") });
  const sessions = {
    h1: session([
      bot,
      devops,
      agent("first-worker", { labels: ofBot() }),
      agent("devops-worker", {
        labels: parentAddressLabels({ serverId: "h1", agentId: "devops" }),
      }),
    ]),
  };

  it("shows a Bot only its own workers, so a new Bot's worker is not missed or shared", () => {
    const rowsOf = (botId: string) =>
      selectWorkingRows({ sessions, hostLabels, untitled: "Untitled", botId }).map(
        (row) => row.agentId,
      );
    expect(rowsOf("default")).toEqual(["first-worker"]);
    expect(rowsOf("devops")).toEqual(["devops-worker"]);
    expect(rowsOf("cafe")).toEqual([]);
  });

  it("keeps a Bot's workers after its own agent was archived by /clear", () => {
    const archived = agent("devops", {
      metadata: buildSpecialistMetadata("devops"),
      archivedAt: new Date(),
    });
    const rows = selectWorkingRows({
      sessions: {
        h1: session([
          archived,
          agent("w", { labels: parentAddressLabels({ serverId: "h1", agentId: "devops" }) }),
        ]),
      },
      hostLabels,
      untitled: "Untitled",
      botId: "devops",
    });
    expect(rows.map((row) => row.agentId)).toEqual(["w"]);
  });

  it("lists every Bot's workers when no Bot is named", () => {
    expect(
      select(sessions)
        .map((row) => row.agentId)
        .sort(),
    ).toEqual(["devops-worker", "first-worker"]);
  });
});

describe("selectWorkingRows with the same Bot id on two hosts", () => {
  it("counts only the parent on the host that holds the Bot", () => {
    const sameId = agent("ops-a", { metadata: buildSpecialistMetadata("ops") });
    const otherSameId = agent("ops-b", { metadata: buildSpecialistMetadata("ops") });
    const sessions = {
      h1: session([
        sameId,
        agent("w-a", { labels: parentAddressLabels({ serverId: "h1", agentId: "ops-a" }) }),
      ]),
      h2: session([
        otherSameId,
        agent("w-b", { labels: parentAddressLabels({ serverId: "h2", agentId: "ops-b" }) }),
      ]),
    };
    const rows = selectWorkingRows({
      sessions,
      hostLabels,
      untitled: "Untitled",
      botId: "ops",
      botServerId: "h1",
    });
    expect(rows.map((row) => row.agentId)).toEqual(["w-a"]);
  });
});
