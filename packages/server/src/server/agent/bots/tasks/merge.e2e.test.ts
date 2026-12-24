import { readFileSync } from "node:fs";
import { join } from "node:path";
import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";
import {
  DaemonClient as PublicDaemonClient,
  type WebSocketLike,
} from "@alp/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentPromptInput, AgentSessionConfig } from "../../agent-sdk-types.js";
import { createTestAlpDaemon, type TestAlpDaemon } from "../../../test-utils/alp-daemon.js";
import { createTestAgentClients } from "../../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import {
  createTempDirSync,
  removeTempDir,
  removeTempDirSync,
} from "../../../../test-utils/temp-dir.js";

interface Mcp {
  callTool: (input: { name: string; args?: Record<string, unknown> }) => Promise<{
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  }>;
  close: () => Promise<void>;
}

/** What a model does: report with the attempt the task message names. */
function withAttempt<T extends { args?: Record<string, unknown> | undefined }>(
  prompt: string,
  input: T,
): T {
  const attempt = Number(/attempt (\d+)/.exec(prompt)?.[1] ?? 1);
  return { ...input, args: { attempt, ...input.args } };
}

const textOf = (prompt: AgentPromptInput): string =>
  typeof prompt === "string"
    ? prompt
    : prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n");

/**
 * Where "a Main gives a Bot a task" meets "the daemon opens the Bot's agent": a real daemon, a
 * fake provider, the real MCP tools. The test plays the models only.
 */
describe("Main-to-Bot tasks with a Bot the daemon opens", () => {
  let daemon: TestAlpDaemon;
  let client: DaemonClient;
  let homeRoot: string | null;
  let fakeHome: string;
  let realHome: string | undefined;
  let mainId: string;
  let resultsSeen: string[];
  let botPrompts: string[];
  let lastConfig: AgentSessionConfig | null;
  let behave: (text: string, bot: Mcp) => Promise<void>;
  let providersAvailable: boolean;
  let hangCreate: boolean;
  let createHold: Promise<void>;
  let createsStarted: number;
  let started: AgentSessionConfig[];

  const open = async (server: { url: string; headers: Record<string, string> }): Promise<Mcp> => {
    const raw = await experimental_createMCPClient({
      transport: new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: server.headers },
      }),
    });
    return { callTool: Reflect.get(raw, "callTool").bind(raw), close: () => raw.close() };
  };
  const mcpOf = (config: AgentSessionConfig) =>
    open(
      (config.mcpServers as Record<string, { url: string; headers: Record<string, string> }>)
        .paseo!,
    );
  const asAgent = async <T>(agentId: string, run: (mcp: Mcp) => Promise<T>): Promise<T> => {
    const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
    expect(token).toBeTruthy();
    const mcp = await open({
      url: `http://127.0.0.1:${daemon.port}/_internal/mcp/agents`,
      headers: { Authorization: `Bearer ${token}` },
    });
    try {
      return await run(mcp);
    } finally {
      await mcp.close();
    }
  };

  const clients = () => {
    const built = createTestAgentClients({
      supportsMcpServers: true,
      interruptEndsCanceled: true,
      beforeCreateSession: async () => {
        createsStarted += 1;
        if (hangCreate) await createHold;
      },
      modes: [
        {
          id: "acceptEdits",
          label: "Accept edits",
          description: "Edits inside the directory go through",
          colorTier: "moderate",
          permissionTier: "moderate",
        },
      ],
      onStartTurn: (_prompt, config) => {
        lastConfig = config;
        started.push(config);
      },
      beforeTurnComplete: async (prompt) => {
        const text = textOf(prompt);
        if (text.includes("that you gave to")) resultsSeen.push(text);
        if (!text.includes("Report with the report_bot_task tool") || !lastConfig) return;
        botPrompts.push(text);
        const mcp = await mcpOf(lastConfig).catch(() => null);
        if (!mcp) return;
        try {
          await behave(text, {
            ...mcp,
            callTool: (input) => mcp.callTool(withAttempt(text, input)),
          });
        } finally {
          await mcp.close();
        }
      },
    });
    for (const agentClient of Object.values(built)) {
      agentClient.isAvailable = async () => providersAvailable;
    }
    return built;
  };

  const startDaemon = async () => {
    daemon = await createTestAlpDaemon({
      mcpEnabled: true,
      agentClients: clients(),
      ...(homeRoot ? { alpHomeRoot: homeRoot, cleanup: false } : { cleanup: false }),
    });
    homeRoot = daemon.alpHome.replace(/\/\.alp$/, "");
    client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.8.0" });
    await client.connect();
  };
  /** A Bot that was never opened, looking after the project the Main works in. */
  const makeBotAndMain = async () => {
    await client.createBot({ name: "Dee", specialty: "deploys", provider: "claude" });
    await client.updateBot({ id: "dee", projects: [daemon.workDir] });
    mainId = (await client.createAgent({ provider: "claude", cwd: daemon.workDir, title: "Main" }))
      .id;
  };
  const give = (title: string) =>
    asAgent(mainId, async (main) => {
      const result = await main.callTool({ name: "give_bot_task", args: { botId: "dee", title } });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return result.structuredContent as { taskId: string };
    });
  const taskId = (text: string): string => /task id ([0-9a-f-]+)/.exec(text)?.[1] ?? "";
  const done = (text: string) => async (prompt: string, bot: Mcp) => {
    await bot.callTool({
      name: "report_bot_task",
      args: { taskId: taskId(prompt), status: "done", text },
    });
  };
  const liveAgents = async () =>
    (await daemon.daemon.agentStorage.listActive()).filter(
      (record) => record.metadata?.["alp.bot-id"] === "dee",
    );
  const archivedBotAgents = async () =>
    (await daemon.daemon.agentStorage.listAll()).filter(
      (record) => record.archivedAt && record.metadata?.["alp.bot-id"] === "dee",
    );
  const stored = (id: string) =>
    (
      JSON.parse(readFileSync(join(daemon.alpHome, "bots", "tasks.json"), "utf8")) as {
        tasks: Array<{
          id: string;
          status: string;
          attempts: number;
          resultDelivery?: { state: string; attempt: number } | null;
        }>;
      }
    ).tasks.find((task) => task.id === id);
  const quiet = (ms = 3000) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(() => {
    realHome = process.env.HOME;
    fakeHome = createTempDirSync("alp-merge-home-");
    process.env.HOME = fakeHome;
    homeRoot = null;
    resultsSeen = [];
    botPrompts = [];
    lastConfig = null;
    started = [];
    providersAvailable = true;
    hangCreate = false;
    createHold = new Promise<void>(() => undefined);
    createsStarted = 0;
    behave = async () => undefined;
  });
  afterEach(async () => {
    await client?.close().catch(() => undefined);
    await daemon?.close();
    if (homeRoot) await removeTempDir(homeRoot);
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
    removeTempDirSync(fakeHome);
  });

  test("a Main gives a task to a Bot nobody opened: the daemon opens it, the Bot works, the Main hears once", async () => {
    behave = done("deployed");
    await startDaemon();
    await makeBotAndMain();
    expect(await liveAgents()).toEqual([]);

    const given = await give("ship it");
    await expect.poll(() => resultsSeen.length, { timeout: 60_000 }).toBe(1);
    expect(resultsSeen[0]).toContain("deployed");
    await expect
      .poll(() => stored(given.taskId)?.resultDelivery?.state, { timeout: 15_000 })
      .toBe("delivered");
    await quiet();
    expect(resultsSeen).toHaveLength(1);
    expect(await liveAgents()).toHaveLength(1);
    expect(stored(given.taskId)).toMatchObject({ status: "done", attempts: 1 });
  }, 120_000);

  test("a task released when its agent is lost sends the Main nothing; the new attempt's result carries its attempt", async () => {
    let first = true;
    let letGo: () => void = () => undefined;
    behave = async (text, bot) => {
      if (first) {
        first = false;
        await new Promise<void>((resolve) => {
          letGo = resolve;
        });
        return;
      }
      await done("second try")(text, bot);
    };
    await startDaemon();
    await makeBotAndMain();
    const given = await give("long job");
    await expect.poll(() => botPrompts.length, { timeout: 60_000 }).toBe(1);
    const [agent] = await liveAgents();

    await client.archiveAgent(agent!.id); // /clear: the daemon releases the task
    letGo();
    await expect.poll(() => stored(given.taskId)?.status, { timeout: 60_000 }).toBe("done");
    // The release made no result; the one the Main got is for attempt 2, once.
    await expect.poll(() => resultsSeen.length, { timeout: 30_000 }).toBe(1);
    expect(resultsSeen[0]).toContain("second try");
    expect(resultsSeen[0]).toContain(`bot-task-result:${given.taskId}:2`);
    expect(stored(given.taskId)?.resultDelivery).toMatchObject({ attempt: 2 });
    await quiet();
    expect(resultsSeen).toHaveLength(1);
  }, 120_000);

  test("a task waiting for a provider to be ready sends the Main nothing, then runs and reports once", async () => {
    behave = done("late");
    await startDaemon();
    await makeBotAndMain();
    providersAvailable = false; // the Main already exists; the Bot's provider goes away
    const given = await give("wait for it");
    await expect
      .poll(async () => (await client.listBotTasks({ botId: "dee" })).queues[0]?.blocked, {
        timeout: 30_000,
      })
      .toBe("provider_not_ready");
    expect(resultsSeen).toEqual([]);
    expect(stored(given.taskId)?.resultDelivery ?? null).toBeNull();

    providersAvailable = true;
    await client.refreshProvidersSnapshot();
    await expect.poll(() => resultsSeen.length, { timeout: 60_000 }).toBe(1);
    expect(resultsSeen[0]).toContain(`bot-task-result:${given.taskId}:1`);
  }, 120_000);

  test("a subscribed client hears when a Bot's queue becomes blocked and when it is free again", async () => {
    behave = done("fine");
    await startDaemon();
    await makeBotAndMain();
    const watcher = new PublicDaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      clientId: "merge-watcher",
      appVersion: "0.8.0",
      reconnect: { enabled: false },
      webSocketFactory: (url) => new WebSocket(url) as unknown as WebSocketLike,
    });
    await watcher.connect();
    const blocked: Array<string | null> = [];
    let snapshots = 0;
    watcher.observeBotTasks().subscribe({
      snapshot: () => {
        snapshots += 1;
      },
      update: (message) => {
        if (message.type !== "bot.tasks.update") return;
        const queue = message.payload.queues.find((entry) => entry.botId === "dee");
        if (queue) blocked.push(queue.blocked);
      },
      error: () => undefined,
    });
    try {
      await expect.poll(() => snapshots, { timeout: 15_000 }).toBe(1);
      providersAvailable = false;
      await give("needs a provider");
      await expect.poll(() => blocked, { timeout: 30_000 }).toContain("provider_not_ready");
      providersAvailable = true;
      await client.refreshProvidersSnapshot();
      await expect.poll(() => resultsSeen.length, { timeout: 60_000 }).toBe(1);
      // The last thing it was told about the queue is that nothing blocks it.
      await expect.poll(() => blocked.at(-1), { timeout: 15_000 }).toBeNull();
    } finally {
      await watcher.close();
    }
  }, 120_000);

  test("the agent the daemon opens is not a Main and has the Bot's tools without the Main's", async () => {
    behave = done("ok");
    await startDaemon();
    await makeBotAndMain();
    await give("hello");
    await expect.poll(() => botPrompts.length, { timeout: 60_000 }).toBe(1);
    const [agent] = await liveAgents();
    const launch = started.find((config) => config.cwd?.endsWith("/dee"));
    const preapproved = (launch?.toolPolicy?.preapproved ?? []).map(
      (entry: { tool: string }) => entry.tool,
    );
    expect(preapproved).toEqual(expect.arrayContaining(["list_bot_tasks", "report_bot_task"]));
    for (const tool of ["give_bot_task", "list_project_bots", "cancel_bot_task"]) {
      expect(preapproved.some((name) => name.includes(tool))).toBe(false);
    }
    await asAgent(agent!.id, async (bot) => {
      const given = await bot.callTool({
        name: "give_bot_task",
        args: { botId: "dee", title: "to myself" },
      });
      expect(given.isError).toBe(true);
      expect((await bot.callTool({ name: "list_bot_tasks", args: {} })).isError).not.toBe(true);
    });
    expect((await client.listBotTasks({ botId: "dee" })).tasks.map((task) => task.title)).toEqual([
      "hello",
    ]);
  }, 120_000);

  test("a Bot removed while its agent is being made, with a task from a Main, leaves no agent and the Main hears once at most", async () => {
    let release: () => void = () => undefined;
    createHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await startDaemon();
    await makeBotAndMain();
    hangCreate = true; // the Main exists; the Bot's agent never finishes being made
    const given = await give("doomed");
    await expect.poll(() => createsStarted, { timeout: 30_000 }).toBe(2); // Main's own + the Bot's
    await client.deleteBot("dee");
    release();
    await expect.poll(async () => (await archivedBotAgents()).length, { timeout: 30_000 }).toBe(1);
    expect(await liveAgents()).toEqual([]);
    await quiet(4000);
    expect(botPrompts).toEqual([]);
    expect(resultsSeen.length).toBeLessThanOrEqual(1);
    expect(stored(given.taskId)?.status).not.toBe("running");
  }, 120_000);
});
