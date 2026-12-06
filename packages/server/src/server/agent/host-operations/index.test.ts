import { DaemonClient } from "@alp/client/internal/daemon-client";
import { afterEach, expect, test } from "vitest";

import { createAgentCallerPolicy } from "../agent-caller-policy.js";
import { createHostResolver, type HostOperations } from "./index.js";

type Handler = ((event?: unknown) => void) | null;

/** A connected host from before background agents: background workspaces, no background agents. */
class OlderHostSocket {
  readyState = 1;
  readonly requests: Array<Record<string, unknown>> = [];
  onopen: Handler = null;
  onmessage: Handler = null;
  onclose: Handler = null;
  onerror: Handler = null;
  private readonly createSent = Promise.withResolvers<Record<string, unknown>>();
  private readonly workspaceCreateSent = Promise.withResolvers<Record<string, unknown>>();

  constructor() {
    queueMicrotask(() => this.onopen?.());
  }

  createRequest(): Promise<Record<string, unknown>> {
    return this.createSent.promise;
  }

  workspaceCreateRequest(): Promise<Record<string, unknown>> {
    return this.workspaceCreateSent.promise;
  }

  send(data: string): void {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      this.reply({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "srv_older",
          hostname: null,
          version: null,
          features: {
            providerUsageList: true,
            providersSnapshotCwd: true,
            ownedSubscriptions: true,
            backgroundWorkspaces: true,
          },
        },
      });
      return;
    }
    if (frame.type !== "session") return;
    const message = frame.message;
    this.requests.push(message);
    if (message.type === "fetch_workspaces_request") {
      this.reply({
        type: "fetch_workspaces_response",
        payload: {
          requestId: message.requestId,
          entries: [workspace],
          pageInfo: emptyPage,
        },
      });
    }
    if (message.type === "create_agent_request") this.createSent.resolve(message);
    if (message.type === "workspace.create.request") this.workspaceCreateSent.resolve(message);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: "closed" });
  }

  private reply(message: object): void {
    this.onmessage?.({ data: JSON.stringify({ type: "session", message }) });
  }
}

const emptyPage = { nextCursor: null, prevCursor: null, hasMore: false };

const workspace = {
  id: "workspace_older",
  projectId: "project_older",
  projectDisplayName: "Older",
  projectRootPath: "/repo/older",
  workspaceDirectory: "/repo/older",
  projectKind: "git",
  workspaceKind: "directory",
  name: "older",
  archivingAt: null,
  status: "done",
  statusEnteredAt: null,
  activityAt: "2026-05-16T00:00:00.000Z",
  scripts: [],
  gitRuntime: null,
  githubRuntime: null,
};

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function olderHost() {
  const socket = new OlderHostSocket();
  const client = new DaemonClient({
    url: "ws://older.test",
    clientId: "older-host-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();
  return { client, socket };
}

interface Caller {
  background: boolean;
  provider: string;
  currentModeId: string | null;
}

function resolverFor(client: DaemonClient, caller: Caller | null) {
  return createHostResolver({
    serverId: "origin",
    callerAgentId: caller ? "caller" : undefined,
    caller: () => caller,
    callerPolicy: {
      assertMutableLabels() {},
      async assertLineage() {},
      async assertWithinCeiling() {},
    },
    local: {} as HostOperations,
    hosts: () => ({
      directory: async () => ({ self: { serverId: "origin", label: "Origin" }, hosts: [] }),
      use: (_serverId, action) => action(client),
    }),
  });
}

const visibleCodexCaller: Caller = {
  background: false,
  provider: "codex",
  currentModeId: "full-access",
};

const createArgs = {
  workspaceId: workspace.id,
  provider: "codex/gpt-5.4",
  title: "Helper",
  initialPrompt: "Summarize",
};

test("a visible caller still creates agents on a host without background agents", async () => {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, visibleCodexCaller).use("srv_older", (host) =>
    host.createAgent(createArgs, {} as never),
  );
  creating.catch(() => {});

  const request = await socket.createRequest();
  expect(request).toMatchObject({ workspaceId: workspace.id });
  expect(request).not.toHaveProperty("background");
});

test("a background caller's remote child asks the host to update instead of turning visible", async () => {
  const { client, socket } = await olderHost();

  await expect(
    resolverFor(client, { ...visibleCodexCaller, background: true }).use("srv_older", (host) =>
      host.createAgent(createArgs, {} as never),
    ),
  ).rejects.toThrow("Update the host to use background agents.");
  expect(socket.requests.map((request) => request.type)).not.toContain("create_agent_request");
});

async function forwardedMode(caller: Caller | null, args: Record<string, unknown> = createArgs) {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, caller).use("srv_older", (host) =>
    host.createAgent(args, {} as never),
  );
  creating.catch(() => {});
  const request = (await socket.createRequest()) as { config: { modeId?: string } };
  return request.config.modeId;
}

test("a remote child of the same provider starts in its caller's mode", async () => {
  expect(await forwardedMode(visibleCodexCaller)).toBe("full-access");
});

test("an explicit mode wins over the caller's mode on a remote host", async () => {
  expect(
    await forwardedMode(visibleCodexCaller, { ...createArgs, settings: { modeId: "auto" } }),
  ).toBe("auto");
});

test("a remote child of another provider leaves its mode to the host", async () => {
  expect(await forwardedMode({ ...visibleCodexCaller, provider: "claude" })).toBeUndefined();
});

test("a remote create without a caller agent leaves its mode to the host", async () => {
  expect(await forwardedMode(null)).toBeUndefined();
});

async function forwardedWorktreeSource(args: Record<string, unknown>) {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, null).use("srv_older", (host) =>
    host.createWorkspace({ isolation: "worktree", path: "/repo/older", ...args }, {} as never),
  );
  creating.catch(() => {});
  const request = (await socket.workspaceCreateRequest()) as { source: Record<string, unknown> };
  return request.source;
}

test("a remote worktree for a pull request without a mode checks the pull request out", async () => {
  expect(await forwardedWorktreeSource({ prNumber: 42 })).toMatchObject({
    action: "checkout",
    githubPrNumber: 42,
  });
});

test("a remote worktree without a mode or pull request branches off", async () => {
  expect(await forwardedWorktreeSource({ baseBranch: "main" })).toMatchObject({
    action: "branch-off",
  });
});

test("a remote worktree that branches off a pull request is refused, as on the local host", async () => {
  const { client, socket } = await olderHost();

  await expect(
    resolverFor(client, null).use("srv_older", (host) =>
      host.createWorkspace(
        { isolation: "worktree", path: "/repo/older", mode: "branch-off", prNumber: 42 },
        {} as never,
      ),
    ),
  ).rejects.toThrow("branch, prNumber, and forge require a checkout mode");
  expect(socket.requests.map((request) => request.type)).not.toContain("workspace.create.request");
});

test("remote updateWorkspace requires an explicit workspaceId and forwards metadata and title", async () => {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  let storedTitle: string | null = null;
  let storedMetadata: Record<string, unknown> = { keep: true, drop: 1 };
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern",
              hostname: null,
              version: null,
              features: {
                providerUsageList: true,
                providersSnapshotCwd: true,
                ownedSubscriptions: true,
                backgroundWorkspaces: true,
                creationLifecycle: true,
                entityMetadata: true,
              },
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "workspace.metadata.update.request") {
      socket.requests.push(frame.message);
      const next = { ...storedMetadata };
      for (const [k, v] of Object.entries(frame.message.patch as Record<string, unknown>)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      storedMetadata = next;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "workspace.metadata.update.response",
            payload: {
              requestId: frame.message.requestId,
              workspaceId: frame.message.workspaceId,
              accepted: true,
              metadata: storedMetadata,
              error: null,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "workspace.title.set.request") {
      socket.requests.push(frame.message);
      storedTitle = frame.message.title;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "workspace.title.set.response",
            payload: {
              requestId: frame.message.requestId,
              workspaceId: frame.message.workspaceId,
              accepted: true,
              title: storedTitle,
              error: null,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_workspaces_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_workspaces_response",
            payload: {
              requestId: frame.message.requestId,
              entries: [{ ...workspace, title: storedTitle, metadata: storedMetadata }],
              pageInfo: emptyPage,
            },
          },
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: "ws://modern.test",
    clientId: "modern-host-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();

  await expect(
    resolverFor(client, visibleCodexCaller).use("srv_modern", (host) =>
      host.updateWorkspace({ metadata: { issues: ["#1"] } }, {} as never),
    ),
  ).rejects.toThrow("workspaceId is required when targeting a remote host");

  const updated = await resolverFor(client, visibleCodexCaller).use("srv_modern", (host) =>
    host.updateWorkspace(
      {
        workspaceId: workspace.id,
        title: "Remote title",
        metadata: { issues: ["#1", "#2"], drop: null },
      },
      {} as never,
    ),
  );
  expect(updated.structuredContent).toMatchObject({
    workspaceId: workspace.id,
    title: "Remote title",
    metadata: { keep: true, issues: ["#1", "#2"] },
  });
});

test("remote createWorkspace strips null metadata keys before forwarding", async () => {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern",
              hostname: null,
              version: null,
              features: {
                providerUsageList: true,
                providersSnapshotCwd: true,
                ownedSubscriptions: true,
                backgroundWorkspaces: true,
                creationLifecycle: true,
                entityMetadata: true,
              },
            },
          },
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: "ws://modern-create.test",
    clientId: "modern-create-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();

  const creating = resolverFor(client, null).use("srv_modern", (host) =>
    host.createWorkspace(
      {
        isolation: "local",
        path: "/repo/modern",
        metadata: { issues: ["#1"], body: null },
      },
      {} as never,
    ),
  );
  creating.catch(() => {});

  const request = (await socket.workspaceCreateRequest()) as {
    metadata?: Record<string, unknown>;
  };
  expect(request.metadata).toEqual({ issues: ["#1"] });
});

// Cross-host permission relay: the destination does not check lineage, so the caller's daemon does.
interface RemoteAgent {
  id: string;
  labels: Record<string, string>;
}

function permissionRelay(agents: RemoteAgent[]) {
  const responded: Array<{ agentId: string; requestId: string }> = [];
  const client = {
    async fetchAgent(id: string) {
      const agent = agents.find((candidate) => candidate.id === id);
      return agent ? { agent } : null;
    },
    async respondToPermissionAndWait(agentId: string, requestId: string) {
      responded.push({ agentId, requestId });
    },
  };
  const resolver = createHostResolver({
    serverId: "origin",
    callerAgentId: "bot",
    caller: () => null,
    callerPolicy: createAgentCallerPolicy({
      callerAgentId: "bot",
      serverId: "origin",
      agentManager: { getAgent: () => undefined, effectiveOptionsFor: () => ({}) },
      agentStorage: { get: async () => null },
      providerSnapshotManager: {} as never,
    }),
    local: {} as HostOperations,
    hosts: () => ({
      directory: async () => ({ self: { serverId: "origin", label: "Origin" }, hosts: [] }),
      use: (_serverId, action) => action(client as never),
    }),
  });
  const respond = (agentId: string) =>
    resolver.use("srv_remote", (host) =>
      host.respondToPermission(
        { agentId, requestId: "req-1", response: { behavior: "allow" } },
        {} as never,
      ),
    );
  return { respond, responded };
}

const parentOf = (agentId: string, serverId = "origin") => ({
  "paseo.parent-agent-id": agentId,
  "paseo.parent-server-id": serverId,
});

test("the caller answers a permission of its own remote child", async () => {
  const { respond, responded } = permissionRelay([{ id: "worker", labels: parentOf("bot") }]);
  await respond("worker");
  expect(responded).toEqual([{ agentId: "worker", requestId: "req-1" }]);
});

test("the caller answers a permission of its remote grandchild", async () => {
  const { respond, responded } = permissionRelay([
    { id: "worker", labels: parentOf("bot") },
    { id: "grandchild", labels: parentOf("worker", "srv_remote") },
  ]);
  await respond("grandchild");
  expect(responded).toHaveLength(1);
});

test("a remote agent the caller did not create is refused", async () => {
  const { respond, responded } = permissionRelay([{ id: "stranger", labels: {} }]);
  await expect(respond("stranger")).rejects.toThrow("target must be a descendant agent");
  expect(responded).toEqual([]);
});

test("a remote child of another agent, a sibling, is refused", async () => {
  const { respond, responded } = permissionRelay([
    { id: "sibling", labels: parentOf("other-agent") },
  ]);
  await expect(respond("sibling")).rejects.toThrow("target must be a descendant agent");
  expect(responded).toEqual([]);
});

test("a parent claimed by a label on another server is not the caller", async () => {
  const { respond, responded } = permissionRelay([
    { id: "spoof", labels: parentOf("bot", "srv_elsewhere") },
  ]);
  await expect(respond("spoof")).rejects.toThrow("target must be a descendant agent");
  expect(responded).toEqual([]);
});

test("the caller's remote parent is refused", async () => {
  const { respond, responded } = permissionRelay([
    { id: "parent", labels: {} },
    { id: "bot", labels: parentOf("parent", "srv_remote") },
  ]);
  await expect(respond("parent")).rejects.toThrow("target must be a descendant agent");
  expect(responded).toEqual([]);
});
