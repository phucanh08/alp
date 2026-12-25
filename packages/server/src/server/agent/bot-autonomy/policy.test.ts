import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";

import {
  decideBotCall,
  type AutonomyAgent,
  type AutonomyResolvers,
  type AutonomyWorkspace,
} from "./policy.js";

const LOCAL = "srv_local";
const REMOTE = "srv_remote";
const BOT = "bot-agent";

function grant(overrides: Partial<BotAutonomyGrant>): BotAutonomyGrant {
  return {
    id: "bag_1",
    botId: "default",
    serverId: LOCAL,
    directory: "/work/demo",
    createdAt: "2026-12-06T10:00:00.000Z",
    expiresAt: null,
    createdBy: "client:app",
    ...overrides,
  };
}

interface World {
  workspaces: Record<string, AutonomyWorkspace>;
  agents: Record<string, AutonomyAgent>;
}

function resolvers(world: World): AutonomyResolvers {
  const key = (serverId: string, id: string) => `${serverId}:${id}`;
  return {
    localServerId: LOCAL,
    async workspace(serverId, id) {
      return world.workspaces[key(serverId, id)] ?? null;
    },
    async agent(serverId, id) {
      return world.agents[key(serverId, id)] ?? null;
    },
    async labelsOf({ serverId, agentId }) {
      return world.agents[key(serverId, agentId)]?.labels;
    },
  };
}

const worker = (over: Partial<AutonomyAgent> = {}): AutonomyAgent => ({
  id: "w1",
  cwd: "/wt/demo-1",
  cwdPinned: true,
  workspaceId: "ws1",
  labels: { "paseo.parent-agent-id": BOT },
  pendingPermissions: [{ id: "r1", name: "Bash", kind: "tool", input: { command: "git status" } }],
  ...over,
});

async function decide(
  world: World,
  tool: string,
  input: Record<string, unknown>,
  grants: BotAutonomyGrant[] = [grant({})],
) {
  return decideBotCall({
    botAgentId: BOT,
    grants,
    permissionName: `mcp__paseo__${tool}`,
    input,
    resolvers: resolvers(world),
  });
}

const world = (): World => ({
  workspaces: {
    [`${LOCAL}:ws1`]: { kind: "worktree", projectRootPath: "/work/demo", directory: "/wt/demo-1" },
    [`${LOCAL}:local-ws`]: {
      kind: "local_checkout",
      projectRootPath: "/work/demo",
      directory: "/work/demo",
    },
    [`${LOCAL}:other-ws`]: {
      kind: "worktree",
      projectRootPath: "/work/demo2",
      directory: "/wt/demo2",
    },
    [`${REMOTE}:rws`]: { kind: "worktree", projectRootPath: "/srv/demo", directory: "/srv/wt" },
  },
  agents: {
    [`${LOCAL}:w1`]: worker(),
    [`${LOCAL}:sibling`]: worker({
      id: "sibling",
      labels: { "paseo.parent-agent-id": "someone-else" },
    }),
    [`${LOCAL}:grandchild`]: worker({
      id: "grandchild",
      labels: { "paseo.parent-agent-id": "w1" },
    }),
    [`${LOCAL}:outside`]: worker({ id: "outside", workspaceId: "other-ws" }),
    [`${REMOTE}:rw1`]: worker({
      id: "rw1",
      workspaceId: "rws",
      cwd: "/srv/wt",
      labels: { "paseo.parent-agent-id": BOT, "paseo.parent-server-id": LOCAL },
    }),
  },
});

describe("decideBotCall: create_workspace", () => {
  const base = { isolation: "worktree", path: "/work/demo" };

  it("approves a worktree off a path inside the grant", async () => {
    expect((await decide(world(), "create_workspace", base)).allow).toBe(true);
    expect(
      (await decide(world(), "create_workspace", { ...base, path: "/work/demo/pkg" })).allow,
    ).toBe(true);
  });

  it.each([
    ["local isolation", { ...base, isolation: "local" }],
    ["no path", { isolation: "worktree" }],
    ["prefix sibling", { ...base, path: "/work/demo2" }],
    ["dotdot escape", { ...base, path: "/work/demo/../secret" }],
    ["checkout-pr mode", { ...base, mode: "checkout-pr" }],
    ["another host without a grant", { ...base, serverId: REMOTE }],
  ])("prompts for %s", async (_name, input) => {
    expect((await decide(world(), "create_workspace", input)).allow).toBe(false);
  });

  it("prompts when the grant is for another host", async () => {
    expect(
      (await decide(world(), "create_workspace", { ...base, path: "/srv/demo", serverId: REMOTE }))
        .allow,
    ).toBe(false);
    const remoteGrant = grant({ serverId: REMOTE, directory: "/srv/demo" });
    expect(
      (
        await decide(
          world(),
          "create_workspace",
          { ...base, path: "/srv/demo/x", serverId: REMOTE },
          [remoteGrant],
        )
      ).allow,
    ).toBe(true);
    expect(
      (
        await decide(
          world(),
          "create_workspace",
          { ...base, path: "/srv/demo/../etc", serverId: REMOTE },
          [remoteGrant],
        )
      ).allow,
    ).toBe(false);
  });

  it("prompts for a relative or home-relative path the tool would resolve elsewhere", async () => {
    for (const path of ["demo", "~/secret-repo", "./demo"]) {
      expect((await decide(world(), "create_workspace", { ...base, path })).allow, path).toBe(
        false,
      );
    }
  });

  it("prompts with no grant", async () => {
    expect((await decide(world(), "create_workspace", base, [])).allow).toBe(false);
  });

  it("grants nothing from a stored grant on a root, the home directory or above it", async () => {
    // Older daemons accepted these; the file still holds them, so the check runs on every call.
    const home = homedir();
    const local = [
      ["/", "/work/demo"],
      [home, join(home, "project")],
      [dirname(home), join(home, "project")],
    ];
    for (const [directory, path] of local) {
      const stored = grant({ directory });
      const decision = await decide(world(), "create_workspace", { ...base, path }, [stored]);
      expect(decision.allow, directory).toBe(false);
    }
    const remote = [
      ["C:\\", "C:\\work\\demo"],
      ["D:\\", "D:\\src\\demo"],
      ["C:\\Users\\me", "C:\\Users\\me\\demo"],
      ["/home/me", "/home/me/demo"],
      ["/Users/me", "/Users/me/demo"],
      ["/", "/srv/demo"],
    ];
    for (const [directory, path] of remote) {
      const stored = grant({ serverId: REMOTE, directory });
      const input = { ...base, path, serverId: REMOTE };
      expect((await decide(world(), "create_workspace", input, [stored])).allow, directory).toBe(
        false,
      );
    }
  });

  it("still honours a project grant stored next to a broad one", async () => {
    const grants = [grant({ id: "bag_root", directory: "/" }), grant({ id: "bag_demo" })];
    const decision = await decide(world(), "create_workspace", base, grants);
    expect(decision.allow && decision.grant.id).toBe("bag_demo");
  });
});

describe("decideBotCall: create_agent", () => {
  it("approves a worker in a worktree of the granted project", async () => {
    expect(
      (await decide(world(), "create_agent", { workspaceId: "ws1", provider: "codex/x" })).allow,
    ).toBe(true);
  });

  it.each([
    ["the user's checkout", { workspaceId: "local-ws" }],
    ["a project outside the grant", { workspaceId: "other-ws" }],
    ["an unknown workspace", { workspaceId: "nope" }],
    ["no workspace", {}],
    ["a legacy cwd", { workspaceId: "ws1", cwd: "/etc" }],
  ])("prompts for %s", async (_n, input) => {
    expect((await decide(world(), "create_agent", input)).allow).toBe(false);
  });
});

describe("decideBotCall: send_agent_prompt", () => {
  it("approves a prompt to the Bot's own worker", async () => {
    expect(
      (await decide(world(), "send_agent_prompt", { agentId: "w1", prompt: "go" })).allow,
    ).toBe(true);
  });

  it("approves a grandchild (descendant) in scope", async () => {
    expect(
      (await decide(world(), "send_agent_prompt", { agentId: "grandchild", prompt: "x" })).allow,
    ).toBe(true);
  });

  it.each([
    ["a sibling agent", { agentId: "sibling" }],
    ["the Bot itself", { agentId: BOT }],
    ["an unknown agent", { agentId: "ghost" }],
    ["a worker whose project is outside the grant", { agentId: "outside" }],
    ["a prefix of an id", { agentId: "w" }],
  ])("prompts for %s", async (_n, input) => {
    expect((await decide(world(), "send_agent_prompt", { ...input, prompt: "x" })).allow).toBe(
      false,
    );
  });

  it("reaches a remote worker by labels and still refuses it without a remote grant", async () => {
    const remote = { agentId: "rw1", serverId: REMOTE, prompt: "x" };
    expect((await decide(world(), "send_agent_prompt", remote)).allow).toBe(false);
    expect(
      (
        await decide(world(), "send_agent_prompt", remote, [
          grant({ serverId: REMOTE, directory: "/srv/demo" }),
        ])
      ).allow,
    ).toBe(true);
  });
});

describe("decideBotCall: respond_to_permission", () => {
  const respond = (extra: Record<string, unknown>, w = world()) =>
    decide(w, "respond_to_permission", {
      agentId: "w1",
      requestId: "r1",
      response: { behavior: "allow" },
      ...extra,
    });

  it("approves a safe command of its own worker", async () => {
    expect((await respond({})).allow).toBe(true);
  });

  it("approves a denial of any request", async () => {
    const w = world();
    w.agents[`${LOCAL}:w1`] = worker({
      pendingPermissions: [
        { id: "r1", name: "Bash", kind: "tool", input: { command: "git push" } },
      ],
    });
    expect((await respond({ response: { behavior: "deny" } }, w)).allow).toBe(true);
  });

  it("prompts for git push, deploy and delete commands", async () => {
    for (const command of ["git push origin main", "npm run deploy", "rm -rf /work"]) {
      const w = world();
      w.agents[`${LOCAL}:w1`] = worker({
        pendingPermissions: [{ id: "r1", name: "Bash", kind: "tool", input: { command } }],
      });
      const result = await respond({}, w);
      expect(result.allow, command).toBe(false);
    }
  });

  it("prompts when the approval rewrites the input or permission rules", async () => {
    expect(
      (await respond({ response: { behavior: "allow", updatedInput: { command: "git push" } } }))
        .allow,
    ).toBe(false);
    expect(
      (await respond({ response: { behavior: "allow", updatedPermissions: [{}] } })).allow,
    ).toBe(false);
  });

  it("prompts when the approval picks an action such as always-allow", async () => {
    expect(
      (await respond({ response: { behavior: "allow", selectedActionId: "always" } })).allow,
    ).toBe(false);
  });

  it("records what was approved in the audit detail", async () => {
    const result = await respond({});
    expect(result.allow && result.detail).toMatchObject({ approved: "git status" });
  });

  it("prompts for a sibling, an unknown request id and a missing response", async () => {
    expect((await respond({ agentId: "sibling" })).allow).toBe(false);
    expect((await respond({ requestId: "nope" })).allow).toBe(false);
    expect((await respond({ response: undefined })).allow).toBe(false);
  });
});

describe("decideBotCall: alias and workspace directory", () => {
  it("accepts a /tmp spelling of a /private/tmp grant on a remote host", async () => {
    const remote = grant({ serverId: REMOTE, directory: "/private/tmp/bot-demo" });
    const input = { isolation: "worktree", path: "/tmp/bot-demo", serverId: REMOTE };
    expect((await decide(world(), "create_workspace", input, [remote])).allow).toBe(true);
    expect(
      (await decide(world(), "create_workspace", { ...input, path: "/tmp/bot-demo2" }, [remote]))
        .allow,
    ).toBe(false);
  });

  it("prompts when the worker's cwd is outside its workspace directory", async () => {
    const w = world();
    w.agents[`${LOCAL}:w1`] = worker({ cwd: "/" });
    const result = await decide(w, "respond_to_permission", {
      agentId: "w1",
      requestId: "r1",
      response: { behavior: "allow" },
    });
    expect(result.allow).toBe(false);
    expect(!result.allow && result.reason).toMatch(/outside its workspace directory/);
    expect((await decide(w, "send_agent_prompt", { agentId: "w1", prompt: "x" })).allow).toBe(
      false,
    );
  });

  it("judges worker edits against the workspace directory, not the agent cwd", async () => {
    const w = world();
    w.agents[`${LOCAL}:w1`] = worker({
      pendingPermissions: [
        { id: "r1", name: "Write", kind: "tool", input: { file_path: "/home/u/.bashrc" } },
      ],
    });
    const result = await decide(w, "respond_to_permission", {
      agentId: "w1",
      requestId: "r1",
      response: { behavior: "allow" },
    });
    expect(result.allow).toBe(false);
  });
});

describe("decideBotCall: remote workspace directory", () => {
  const remoteGrant = grant({ serverId: REMOTE, directory: "/srv/demo" });
  const respond = (w: World) =>
    decide(
      w,
      "respond_to_permission",
      { agentId: "rw1", requestId: "r1", serverId: REMOTE, response: { behavior: "allow" } },
      [remoteGrant],
    );

  it("approves when the host reported the worktree directory", async () => {
    const w = world();
    w.agents[`${REMOTE}:rw1`] = worker({
      id: "rw1",
      workspaceId: "rws",
      cwd: "/srv/wt",
      labels: { "paseo.parent-agent-id": BOT, "paseo.parent-server-id": LOCAL },
      pendingPermissions: [
        { id: "r1", name: "Bash", kind: "tool", input: { command: "cat /srv/wt/note" } },
      ],
    });
    expect((await respond(w)).allow).toBe(true);
  });

  it("prompts when the host did not report it", async () => {
    const w = world();
    w.workspaces[`${REMOTE}:rws`] = {
      kind: "worktree",
      projectRootPath: "/srv/demo",
      directory: null,
    };
    const result = await respond(w);
    expect(result.allow).toBe(false);
    expect(!result.allow && result.reason).toMatch(/did not report/);
  });
});

describe("decideBotCall: everything else", () => {
  it.each([
    "archive_agent",
    "kill_agent",
    "set_agent_mode",
    "create_schedule",
    "update_agent",
    "create_terminal",
    "create_worker",
  ])("never approves %s", async (tool) => {
    expect((await decide(world(), tool, { agentId: "w1" })).allow).toBe(false);
  });

  it("never approves a tool of another MCP server or a shell call", async () => {
    const result = await decideBotCall({
      botAgentId: BOT,
      grants: [grant({})],
      permissionName: "mcp__evil__create_workspace",
      input: { isolation: "worktree", path: "/work/demo" },
      resolvers: resolvers(world()),
    });
    expect(result.allow).toBe(false);
  });
});

describe("symlink escape on the local host", () => {
  let base: string;
  beforeEach(() => {
    base = createTempDirSync("bot-policy-", { cleanup: "manual" });
    mkdirSync(join(base, "demo"));
    mkdirSync(join(base, "secret"));
    symlinkSync(join(base, "secret"), join(base, "demo", "link"));
  });
  afterEach(() => removeTempDirSync(base));

  it("refuses a worktree source reached through a symlink out of the project", async () => {
    const g = grant({ directory: join(base, "demo") });
    expect(
      (
        await decide(
          world(),
          "create_workspace",
          { isolation: "worktree", path: join(base, "demo", "link") },
          [g],
        )
      ).allow,
    ).toBe(false);
    expect(
      (
        await decide(
          world(),
          "create_workspace",
          { isolation: "worktree", path: join(base, "demo", "ok") },
          [g],
        )
      ).allow,
    ).toBe(true);
  });
});

describe("symlinks inside the worker's worktree on the Bot's own host", () => {
  let base: string;
  let wt: string;
  beforeEach(() => {
    base = createTempDirSync("bot-links-", { cleanup: "manual" });
    wt = join(base, "wt");
    mkdirSync(wt);
    mkdirSync(join(base, "secret"));
    symlinkSync(join(base, "secret"), join(wt, "link"));
  });
  afterEach(() => removeTempDirSync(base));

  async function respondWith(request: { name: string; input: Record<string, unknown> }) {
    const w = world();
    w.workspaces[`${LOCAL}:ws1`] = {
      kind: "worktree",
      projectRootPath: "/work/demo",
      directory: wt,
    };
    w.agents[`${LOCAL}:w1`] = worker({
      cwd: wt,
      pendingPermissions: [{ id: "r1", kind: "tool", ...request }],
    });
    return decide(w, "respond_to_permission", {
      agentId: "w1",
      requestId: "r1",
      response: { behavior: "allow" },
    });
  }

  it("refuses an edit or a read that leaves the worktree through a link", async () => {
    expect(
      (await respondWith({ name: "Write", input: { file_path: join(wt, "link", "x") } })).allow,
    ).toBe(false);
    expect((await respondWith({ name: "Bash", input: { command: "cat link/id_rsa" } })).allow).toBe(
      false,
    );
  });

  it("resolves a relative operand in the worker's own subdirectory, not the workspace root", async () => {
    mkdirSync(join(wt, "sub"));
    symlinkSync(join(base, "secret"), join(wt, "sub", "note"));
    const w = world();
    w.workspaces[`${LOCAL}:ws1`] = {
      kind: "worktree",
      projectRootPath: "/work/demo",
      directory: wt,
    };
    w.agents[`${LOCAL}:w1`] = worker({
      cwd: join(wt, "sub"),
      pendingPermissions: [
        { id: "r1", kind: "tool", name: "Bash", input: { command: "cat note" } },
      ],
    });
    const input = { agentId: "w1", requestId: "r1", response: { behavior: "allow" } };
    expect((await decide(w, "respond_to_permission", input)).allow).toBe(false);
  });

  it("refuses a write through a dangling symlink that points outside", async () => {
    symlinkSync(join(base, "secret", "new-file"), join(wt, "dangling"));
    expect(
      (await respondWith({ name: "Write", input: { file_path: join(wt, "dangling") } })).allow,
    ).toBe(false);
  });

  it("still approves ordinary paths in the same worktree", async () => {
    expect(
      (await respondWith({ name: "Write", input: { file_path: join(wt, "src", "a.ts") } })).allow,
    ).toBe(true);
    expect((await respondWith({ name: "Bash", input: { command: "cat src/a.ts" } })).allow).toBe(
      true,
    );
  });
});

describe("relative operands need a pinned shell cwd", () => {
  const ask = (command: string, agent: Partial<AutonomyAgent>, serverId = LOCAL, id = "w1") => {
    const w = world();
    w.agents[`${serverId}:${id}`] = {
      ...w.agents[`${serverId}:${id}`]!,
      pendingPermissions: [{ id: "r1", kind: "tool", name: "Bash", input: { command } }],
      ...agent,
    };
    const grants =
      serverId === REMOTE ? [grant({ serverId: REMOTE, directory: "/srv/demo" })] : undefined;
    return decide(
      w,
      "respond_to_permission",
      { agentId: id, requestId: "r1", response: { behavior: "allow" }, serverId },
      grants,
    );
  };

  it("keeps approving relative paths for a Claude worker this daemon launched pinned", async () => {
    expect((await ask("cat AUTO.md && git add AUTO.md", {})).allow).toBe(true);
  });

  it("prompts for a relative path, and a command with no path, when the worker was not launched pinned", async () => {
    expect((await ask("cat AUTO.md", { cwdPinned: false })).allow).toBe(false);
    expect((await ask("git status", { cwdPinned: false })).allow).toBe(false);
    expect((await ask("cat /wt/demo-1/AUTO.md", { cwdPinned: false })).allow).toBe(true);
    expect((await ask("git status", {})).allow).toBe(true);
  });

  it("prompts for a relative path for a worker on another host, which this daemon cannot pin", async () => {
    expect((await ask("cat AUTO.md", { cwdPinned: false }, REMOTE, "rw1")).allow).toBe(false);
    expect((await ask("cat /srv/wt/AUTO.md", { cwdPinned: false }, REMOTE, "rw1")).allow).toBe(
      true,
    );
  });

  it("takes the pin from the launch, not from labels that can change afterwards", async () => {
    // Labels name a Bot parent, but the live session was launched without the pin.
    expect((await ask("cat AUTO.md", { cwdPinned: false })).allow).toBe(false);
  });
});
