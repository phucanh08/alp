import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  buildBotMetadata,
  buildBotSystemPrompt,
  buildSpecialistMetadata,
} from "@alp/protocol/bot-agent-launch";
import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DaemonRpcError } from "@alp/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentPromptInput, AgentSessionConfig } from "../../agent-sdk-types.js";
import type { StoredAgentRecord } from "../../agent-storage.js";
import { createTestAlpDaemon, type TestAlpDaemon } from "../../../test-utils/alp-daemon.js";
import { createTestAgentClients } from "../../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import {
  createTempDirSync,
  removeTempDir,
  removeTempDirSync,
} from "../../../../test-utils/temp-dir.js";

interface McpTool {
  callTool: (input: { name: string; args?: Record<string, unknown> }) => Promise<{
    isError?: boolean;
    structuredContent?: unknown;
  }>;
  close: () => Promise<void>;
}

const isArchived = (record: StoredAgentRecord): boolean => Boolean(record.archivedAt);

/** What a model does: report with the attempt the task message names. */
function withAttempt<T extends { args?: Record<string, unknown> | undefined }>(
  prompt: string,
  input: T,
): T {
  const attempt = Number(/attempt (\d+)/.exec(prompt)?.[1] ?? 1);
  return { ...input, args: { attempt, ...input.args } };
}

function textOf(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/**
 * A real daemon on a free port with a fake provider. The test plays the Bot: when the daemon
 * gives it a task, the fake provider reports through the real MCP endpoint with the Bot's own
 * token, exactly as a provider's tool call would. Only the model's choices are scripted.
 */
describe("Bot tasks on a real daemon", () => {
  let daemon: TestAlpDaemon;
  let client: DaemonClient;
  let homeRoot: string | null;
  let botConfig: AgentSessionConfig | null;
  let prompts: string[];
  let maxRunning: number;
  let interrupts: number;
  let releaseHold: (() => void) | null;
  /** The home directory of the run: new Bots live in `<home>/alp-bots`, never in the real one. */
  let fakeHome: string;
  let realHome: string | undefined;
  let providersAvailable: boolean;
  /** While set, every turn that carries a task fails the way a signed-out provider's does. */
  let signedOut: boolean;
  let signInFailures: number;
  /** While set, creating a provider session never finishes: the daemon stops in the middle of it. */
  let hangCreate: boolean;
  let createHold: Promise<void>;
  let createsStarted: number;
  /** Loads of a stored agent that began; they wait with `hangCreate` too. */
  let resumesStarted: number;
  /** Every config an agent was started with, in order. */
  let started: AgentSessionConfig[];
  /** What the scripted Bot does with each prompt it gets. */
  let behave: (text: string, bot: { report: McpTool["callTool"] }) => Promise<void>;

  const openMcp = async (config: AgentSessionConfig): Promise<McpTool> => {
    const server = (
      config.mcpServers as Record<string, { url: string; headers: Record<string, string> }>
    ).paseo!;
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers },
    });
    const raw = await experimental_createMCPClient({ transport });
    return {
      callTool: Reflect.get(raw, "callTool").bind(raw),
      close: () => raw.close(),
    };
  };

  const clients = () => {
    const built = createTestAgentClients({
      supportsMcpServers: true,
      // A real provider ends an interrupted turn as `turn_canceled`.
      interruptEndsCanceled: true,
      onInterrupt: () => {
        interrupts += 1;
        releaseHold?.();
      },
      beforeResumeSession: async () => {
        resumesStarted += 1;
        if (hangCreate) await createHold;
      },
      beforeCreateSession: async () => {
        createsStarted += 1;
        if (hangCreate) await createHold;
      },
      // Claude lists `acceptEdits`, the mode a Bot starts in; the plain test set does not.
      modes: [
        {
          id: "acceptEdits",
          label: "Accept edits",
          description: "Edits inside the directory go through",
          colorTier: "moderate",
          permissionTier: "moderate",
        },
        {
          id: "default",
          label: "Default",
          description: "Ask for permissions",
          colorTier: "safe",
          permissionTier: "safe",
        },
      ],
      turnFailure: (prompt) => {
        if (!signedOut || !textOf(prompt).includes("<alp-message")) return undefined;
        signInFailures += 1;
        return { error: "Not logged in · Please run /login" };
      },
      onStartTurn: (_prompt, config) => {
        botConfig = config;
        started.push(config);
      },
      beforeTurnComplete: async (prompt) => {
        const text = textOf(prompt);
        if (!botConfig || !text.includes("<alp-message")) return;
        prompts.push(text);
        const { tasks } = await client
          .listBotTasks({ botId: "default" })
          .catch(() => ({ tasks: [] }));
        maxRunning = Math.max(maxRunning, tasks.filter((task) => task.status === "running").length);
        // A turn of a daemon the test already stopped cannot reach it any more.
        const mcp = await openMcp(botConfig).catch(() => null);
        if (!mcp) return;
        try {
          await behave(text, {
            report: async (input) => {
              const result = await mcp.callTool(withAttempt(text, input));
              expect(result.isError, JSON.stringify(result)).not.toBe(true);
              return result;
            },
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

  const startBot = async () =>
    client.createAgent({
      provider: "claude",
      cwd: daemon.workDir,
      title: "Bot",
      metadata: { "alp.bot": "personal-assistant" },
    });

  const taskId = (text: string): string => /task id ([0-9a-f-]+)/.exec(text)?.[1] ?? "";
  const titleOf = (text: string): string => /Title: (.*)/.exec(text)?.[1] ?? "";
  const status = async (title: string) =>
    (await client.listBotTasks({ botId: "default" })).tasks.find((task) => task.title === title);

  beforeEach(() => {
    realHome = process.env.HOME;
    fakeHome = createTempDirSync("alp-bot-open-home-");
    process.env.HOME = fakeHome;
    providersAvailable = true;
    signedOut = false;
    signInFailures = 0;
    hangCreate = false;
    createHold = new Promise<void>(() => undefined);
    createsStarted = 0;
    resumesStarted = 0;
    started = [];
    homeRoot = null;
    botConfig = null;
    prompts = [];
    maxRunning = 0;
    interrupts = 0;
    releaseHold = null;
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

  test("three tasks run one at a time; a question frees the Bot; the answer goes first and reaches the task", async () => {
    behave = async (text, bot) => {
      const id = taskId(text);
      if (titleOf(text) === "ask" && !text.includes("The user answered")) {
        await bot.report({
          name: "report_bot_task",
          args: { taskId: id, status: "waiting_user", text: "Which environment?" },
        });
        return;
      }
      await bot.report({
        name: "report_bot_task",
        args: {
          taskId: id,
          status: "done",
          text: text.includes("The user answered") ? "deployed to staging" : "ok",
        },
      });
    };
    await startDaemon();
    expect(client.supportsBotTasks()).toBe(true);
    await startBot();
    for (const title of ["ask", "second", "third"]) {
      await client.createBotTask({ botId: "default", title });
    }
    await expect
      .poll(async () => [(await status("ask"))?.status, (await status("third"))?.status], {
        timeout: 30_000,
      })
      .toEqual(["waiting_user", "done"]);
    expect((await status("ask"))?.question).toBe("Which environment?");
    expect(prompts.map(titleOf)).toEqual(["ask", "second", "third"]);

    const ask = (await status("ask"))!;
    await client.replyBotTask({ id: ask.id, replyId: "reply-1", text: "staging" });
    // The same answer sent again changes nothing.
    await client.replyBotTask({ id: ask.id, replyId: "reply-1", text: "staging" });
    await expect.poll(async () => (await status("ask"))?.status, { timeout: 30_000 }).toBe("done");
    expect((await status("ask"))?.result).toBe("deployed to staging");
    expect((await status("ask"))?.replies).toHaveLength(1);
    expect(prompts.filter((text) => titleOf(text) === "ask")).toHaveLength(2);
    expect(prompts.at(-1)).toContain("1. staging");
    expect(prompts.at(-1)).toContain("Which environment?");
    expect(maxRunning).toBe(1);
  }, 90_000);

  test("a Bot that never reports is reminded once, then waits for the user and the next task runs", async () => {
    const silent = new Set<string>();
    behave = async (text, bot) => {
      if (titleOf(text) === "silent") silent.add(taskId(text));
      // It stays silent for the reminder too.
      if (silent.has(taskId(text))) return;
      await bot.report({
        name: "report_bot_task",
        args: { taskId: taskId(text), status: "done", text: "ok" },
      });
    };
    await startDaemon();
    await startBot();
    await client.createBotTask({ botId: "default", title: "silent" });
    await client.createBotTask({ botId: "default", title: "after" });
    await expect
      .poll(async () => [(await status("silent"))?.status, (await status("after"))?.status], {
        timeout: 60_000,
        interval: 500,
      })
      .toEqual(["waiting_user", "done"]);
    expect(await status("silent")).toMatchObject({ question: null, waitingReason: "no_report" });
    expect(
      prompts.map((text) => (text.includes("still marked running") ? "nudge" : titleOf(text))),
    ).toEqual(["silent", "nudge", "after"]);
  }, 90_000);

  test("a daemon restart while the Bot works loses no task and hands the task over once", async () => {
    behave = async () => undefined; // the Bot never reports
    await startDaemon();
    await startBot();
    await client.createBotTask({ botId: "default", title: "long" });
    await client.createBotTask({ botId: "default", title: "next" });
    await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(1);
    expect((await status("long"))?.status).toBe("running");

    await client.close();
    await daemon.close();
    prompts = [];
    behave = async (text, bot) => {
      await bot.report({
        name: "report_bot_task",
        args: { taskId: taskId(text), status: "done", text: "ok" },
      });
    };
    await startDaemon();
    await expect
      .poll(async () => [(await status("long"))?.status, (await status("next"))?.status], {
        timeout: 60_000,
        interval: 500,
      })
      .toEqual(["done", "done"]);
    // The restarted Bot got one reminder for the task it had, and the next task once.
    expect(
      prompts.map((text) => (text.includes("still marked running") ? "nudge" : titleOf(text))),
    ).toEqual(["nudge", "next"]);
  }, 120_000);

  test("a Bot whose provider is signed out waits through many failures, tells the clients, survives a restart, and runs when signed in again", async () => {
    signedOut = true;
    behave = reportDone;
    await startDaemon();
    await startBot();
    await client.createBotTask({ botId: "default", title: "needs login" });
    await client.createBotTask({ botId: "default", title: "second" });
    const blocked = async () =>
      (await client.listBotTasks({ botId: "default" })).queues[0]?.blocked;
    // At least seven failures in a row, each retried at once because a provider changed (the
    // daemon's own wait would be 30 s, 60 s, ... up to 5 min). Past five, the task is still
    // queued, not failed.
    const retryNow = async () => {
      const before = signInFailures;
      providersAvailable = false;
      await client.refreshProvidersSnapshot();
      providersAvailable = true;
      await client.refreshProvidersSnapshot();
      await expect.poll(() => signInFailures, { timeout: 60_000 }).toBeGreaterThan(before);
    };
    await expect.poll(() => signInFailures, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
    for (let round = 1; round <= 8; round += 1) {
      await expect.poll(blocked, { timeout: 30_000 }).toBe("provider_not_ready");
      expect((await status("needs login"))?.status).toBe("queued");
      expect((await status("second"))?.status).toBe("queued");
      if (round === 3) {
        // A restart in the middle of the wait loses nothing; the first try after it fails again.
        const before = signInFailures;
        await client.close();
        await daemon.close();
        await startDaemon();
        await expect.poll(() => signInFailures, { timeout: 60_000 }).toBeGreaterThan(before);
        await expect.poll(blocked, { timeout: 30_000 }).toBe("provider_not_ready");
      }
      await retryNow();
    }
    expect(signInFailures).toBeGreaterThanOrEqual(8);
    const bots = (await daemon.daemon.agentStorage.listActive()).filter(
      (record) => record.metadata?.["alp.bot"] === "personal-assistant",
    );
    expect(bots).toHaveLength(1);

    signedOut = false; // signed in again
    providersAvailable = false;
    await client.refreshProvidersSnapshot();
    providersAvailable = true;
    await client.refreshProvidersSnapshot();
    await expect
      .poll(async () => [(await status("needs login"))?.status, (await status("second"))?.status], {
        timeout: 60_000,
        interval: 500,
      })
      .toEqual(["done", "done"]);
    expect(await blocked()).toBeNull();
  }, 240_000);

  test("the wire contract: a question id, a client task key and the Bots directory", async () => {
    let asked = 0;
    behave = async (text, bot) => {
      asked += 1;
      await bot.report({
        name: "report_bot_task",
        args: {
          taskId: taskId(text),
          status: asked <= 2 ? "waiting_user" : "done",
          text: asked <= 2 ? `question ${asked}` : "ok",
        },
      });
    };
    await startDaemon();
    const dee = await client.createBot({ name: "Dee", provider: "claude" });
    const listed = await client.listBotProfiles();
    expect(listed.botsDirectory).toBe(path.dirname(dee.directory));

    const key = "device-1:op-1";
    const first = await client.createBotTask({ botId: "dee", title: "ask me", clientTaskId: key });
    const again = await client.createBotTask({
      botId: "dee",
      title: "changed",
      clientTaskId: key,
    });
    expect(again.id).toBe(first.id);
    expect((await client.listBotTasks({ botId: "dee" })).tasks).toHaveLength(1);

    await expect
      .poll(async () => (await statusOf("dee", "ask me"))?.status, { timeout: 60_000 })
      .toBe("waiting_user");
    const q1 = (await statusOf("dee", "ask me"))!.questionId!;
    await client.replyBotTask({ id: first.id, replyId: "r1", questionId: q1, text: "yes" });
    await expect
      .poll(async () => (await statusOf("dee", "ask me"))?.questionId, { timeout: 60_000 })
      .not.toBe(q1);
    // The retry of the first answer after the Bot asked again is refused, as a coded error.
    const refused = await client
      .replyBotTask({ id: first.id, replyId: "r2", questionId: q1, text: "yes" })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DaemonRpcError);
    expect(refused).toMatchObject({ code: "question_changed" });
    expect((await statusOf("dee", "ask me"))?.replies).toHaveLength(1);
  }, 120_000);

  test("cancelling a task that runs stops its turn, and the next task runs and finishes", async () => {
    behave = async (text, bot) => {
      if (titleOf(text) === "deploy") {
        // The Bot is deploying: the turn lasts until the daemon stops it.
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        return;
      }
      await bot.report({
        name: "report_bot_task",
        args: { taskId: taskId(text), status: "done", text: "ok" },
      });
    };
    await startDaemon();
    await startBot();
    await client.createBotTask({ botId: "default", title: "deploy" });
    await client.createBotTask({ botId: "default", title: "after" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);

    const deploy = (await status("deploy"))!;
    expect((await client.cancelBotTask(deploy.id)).status).toBe("cancelled");
    expect(interrupts).toBe(1);

    await expect
      .poll(async () => (await status("after"))?.status, { timeout: 60_000 })
      .toBe("done");
    // The stop did not count against the next task, and the cancelled one was not reminded.
    expect(await status("after")).toMatchObject({ waitingReason: null, error: null });
    expect(await status("deploy")).toMatchObject({ status: "cancelled" });
    expect(
      prompts.map((text) => (text.includes("still marked running") ? "nudge" : titleOf(text))),
    ).toEqual(["deploy", "after"]);
  }, 90_000);

  test("cancelling a task whose message waits for the agent to load interrupts the turn it starts, and the next task waits for it", async () => {
    const worked: string[] = [];
    behave = async (text, bot) => {
      if (titleOf(text) === "victim") {
        worked.push("victim");
        // The Bot is working: the turn lasts until the daemon stops it (which may already have
        // happened, since the daemon stops the turn the moment it starts).
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
          if (interrupts > 0) resolve();
        });
        return;
      }
      worked.push(titleOf(text));
      await bot.report({
        name: "report_bot_task",
        args: { taskId: taskId(text), status: "done", text: "ok" },
      });
    };
    await startDaemon();
    await startBot();
    // A restart leaves the Bot's agent stored but not loaded: the next message loads it first.
    await client.close();
    await daemon.close();
    await startDaemon();
    let releaseCreate: () => void = () => undefined;
    createHold = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    hangCreate = true;
    const before = resumesStarted;
    await client.createBotTask({ botId: "default", title: "victim" });
    await expect.poll(() => resumesStarted, { timeout: 30_000 }).toBeGreaterThan(before);
    expect(prompts).toEqual([]);

    const victim = (await status("victim"))!;
    expect((await client.cancelBotTask(victim.id)).status).toBe("cancelled");
    await client.createBotTask({ botId: "default", title: "after" });

    hangCreate = false;
    releaseCreate();
    // The turn that the cancelled message starts is stopped, and only then does `after` run.
    await expect.poll(() => interrupts, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(async () => (await status("after"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect(worked).toEqual(["victim", "after"]);
    expect(await status("victim")).toMatchObject({ status: "cancelled" });
    expect(interrupts).toBe(1);
  }, 120_000);

  test("the end of a stopped turn reaches the daemon before the next turn starts", async () => {
    const turnEvents: string[] = [];
    behave = async (text, bot) => {
      if (titleOf(text) === "deploy") {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        return;
      }
      await bot.report({
        name: "report_bot_task",
        args: { taskId: taskId(text), status: "done", text: "ok" },
      });
    };
    await startDaemon();
    const bot = await startBot();
    const stop = daemon.daemon.agentManager.subscribe(
      (event) => {
        if (event.type === "agent_stream" && event.agentId === bot.id) {
          if (event.event.type.startsWith("turn_")) turnEvents.push(event.event.type);
        }
      },
      { replayState: false },
    );
    try {
      await client.createBotTask({ botId: "default", title: "deploy" });
      await client.createBotTask({ botId: "default", title: "after" });
      await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
      await client.cancelBotTask((await status("deploy"))!.id);
      await expect
        .poll(async () => (await status("after"))?.status, { timeout: 60_000 })
        .toBe("done");
    } finally {
      stop();
    }
    // Two turns, and the first one has ended before the second begins.
    const starts = turnEvents.flatMap((type, index) => (type === "turn_started" ? [index] : []));
    expect(starts).toHaveLength(2);
    const firstEnd = turnEvents.findIndex((type) => type !== "turn_started");
    expect(firstEnd).toBeGreaterThan(starts[0]!);
    expect(firstEnd).toBeLessThan(starts[1]!);
  }, 90_000);

  const reportDone = async (text: string, bot: { report: McpTool["callTool"] }) => {
    await bot.report({
      name: "report_bot_task",
      args: { taskId: taskId(text), status: "done", text: "ok" },
    });
  };
  const liveAgents = async (botId: string) =>
    (await daemon.daemon.agentStorage.listActive()).filter(
      (record) =>
        record.metadata?.["alp.bot-id"] === botId && !record.labels?.["paseo.parent-agent-id"],
    );
  /** The projects the daemon keeps for a directory (its project registry file). */
  const projectsAt = (directory: string): unknown[] => {
    const file = path.join(daemon.alpHome, "projects", "projects.json");
    if (!existsSync(file)) return [];
    const found: Array<{ rootPath?: string; archivedAt?: string | null }> = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        if ("rootPath" in value) found.push(value as { rootPath?: string });
        Object.values(value).forEach(walk);
      }
    };
    walk(JSON.parse(readFileSync(file, "utf8")));
    return found.filter((project) => project.rootPath === directory && !project.archivedAt);
  };
  const archivedCount = async () => {
    const records = await daemon.daemon.agentStorage.listAll();
    return records.filter(isArchived).length;
  };
  const statusOf = async (botId: string, title: string) =>
    (await client.listBotTasks({ botId })).tasks.find((task) => task.title === title);

  test("a Bot that was never opened gets its agent from the daemon, which does the task", async () => {
    behave = reportDone;
    await startDaemon();
    const bot = await client.createBot({ name: "Dee", specialty: "deploys", provider: "claude" });
    expect(bot.directory).toBe(path.join(fakeHome, "alp-bots", "dee"));
    expect(await liveAgents("dee")).toEqual([]);

    await client.createBotTask({ botId: "dee", title: "ship it" });
    await expect
      .poll(async () => (await statusOf("dee", "ship it"))?.status, { timeout: 30_000 })
      .toBe("done");

    const agents = await liveAgents("dee");
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      cwd: bot.directory,
      provider: "claude",
      metadata: { "alp.bot": "specialist", "alp.bot-id": "dee" },
    });
    // What the app's own create sends: the shared prompt, and the mode Claude's Bot starts in.
    expect(started[0]).toMatchObject({
      cwd: bot.directory,
      modeId: "acceptEdits",
      systemPrompt: expect.stringContaining(
        buildBotSystemPrompt("Dee", bot.directory, "project", { specialty: "deploys" }),
      ),
    });
    // The Bot's directory is a workspace now, and its chat is an ordinary agent in it.
    const fetched = await client.fetchAgents({});
    expect(fetched.entries.map((entry) => entry.agent.id)).toContain(agents[0]!.id);
    expect(prompts.map(titleOf)).toEqual(["ship it"]);
  }, 90_000);

  test("/clear while a task runs puts it back and a new agent does it again; an empty queue opens nothing", async () => {
    let attempt = 0;
    behave = async (text, bot) => {
      attempt += 1;
      if (attempt === 1) {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        return;
      }
      await reportDone(text, bot);
    };
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
    const [first] = await liveAgents("dee");
    expect(first).toBeDefined();

    await client.archiveAgent(first!.id); // the app's /clear
    await expect
      .poll(async () => (await statusOf("dee", "long"))?.status, { timeout: 60_000 })
      .toBe("done");
    const second = await liveAgents("dee");
    expect(second).toHaveLength(1);
    expect(second[0]!.id).not.toBe(first!.id);
    expect((await statusOf("dee", "long"))?.attempts).toBe(2);

    // Nothing is left to do, so clearing again opens nothing.
    await client.archiveAgent(second[0]!.id);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await liveAgents("dee")).toEqual([]);
  }, 120_000);

  /** The app's first chat with Dee, then the user archives the workspace that holds it. */
  const openThenArchiveBotWorkspace = async (directory: string) => {
    const old = await client.createAgent({
      provider: "claude",
      cwd: directory,
      title: "Dee",
      metadata: { "alp.bot": "specialist", "alp.bot-id": "dee" },
    });
    const [record] = await liveAgents("dee");
    expect(record?.id).toBe(old.id);
    await client.archiveWorkspace(record!.workspaceId!);
    expect(await liveAgents("dee")).toEqual([]);
    return { oldAgentId: old.id, workspaceId: record!.workspaceId! };
  };

  test("a chat the app opens in an archived Bot workspace brings back the workspace, not its old agent", async () => {
    await startDaemon();
    const bot = await client.createBot({ name: "Dee", provider: "claude" });
    const { oldAgentId, workspaceId } = await openThenArchiveBotWorkspace(bot.directory);

    const created = await client.createAgent({
      provider: "claude",
      cwd: bot.directory,
      title: "Dee",
      metadata: { "alp.bot": "specialist", "alp.bot-id": "dee" },
    });

    const live = await liveAgents("dee");
    expect(live.map((record) => record.id)).toEqual([created.id]);
    expect(created.id).not.toBe(oldAgentId);
    expect(live[0]!.workspaceId).toBe(workspaceId);
    const workspaces = (await client.fetchWorkspaces({})).entries;
    expect(workspaces.map((entry) => entry.id)).toContain(workspaceId);
  }, 90_000);

  test("the agent the daemon opens in an archived Bot workspace is the only live one, not the old agent", async () => {
    behave = reportDone;
    await startDaemon();
    const bot = await client.createBot({ name: "Dee", provider: "claude" });
    const { oldAgentId, workspaceId } = await openThenArchiveBotWorkspace(bot.directory);

    await client.createBotTask({ botId: "dee", title: "ship it" });
    await expect
      .poll(async () => (await statusOf("dee", "ship it"))?.status, { timeout: 30_000 })
      .toBe("done");

    const live = await liveAgents("dee");
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(oldAgentId);
    expect(live[0]!.workspaceId).toBe(workspaceId);
    expect(prompts.map(titleOf)).toEqual(["ship it"]);
  }, 90_000);

  test("two tasks at once, and a chat opened by the app at the same moment, make one agent", async () => {
    behave = reportDone;
    await startDaemon();
    const bot = await client.createBot({ name: "Dee", provider: "claude" });
    const appCreate = client
      .createAgent({
        provider: "claude",
        cwd: bot.directory,
        title: "Dee",
        metadata: { "alp.bot": "specialist", "alp.bot-id": "dee" },
      })
      .then(
        () => "created",
        (error: Error) => error.message,
      );
    const [outcome] = await Promise.all([
      appCreate,
      client.createBotTask({ botId: "dee", title: "one" }),
      client.createBotTask({ botId: "dee", title: "two" }),
    ]);
    await expect
      .poll(
        async () => [
          (await statusOf("dee", "one"))?.status,
          (await statusOf("dee", "two"))?.status,
        ],
        {
          timeout: 60_000,
        },
      )
      .toEqual(["done", "done"]);
    expect(await liveAgents("dee")).toHaveLength(1);
    // Whichever came second was told the Bot already has an agent.
    if (outcome !== "created") expect(outcome).toContain("already has an agent");
  }, 90_000);

  test("a chat message that interrupts the task's turn is not a Stop: the task stays running", async () => {
    behave = async (text, bot) => {
      if (titleOf(text) === "long") {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        return;
      }
      await reportDone(text, bot);
    };
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await client.createBotTask({ botId: "dee", title: "after" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
    const [agent] = await liveAgents("dee");

    await client.sendAgentMessage(agent!.id, "quick question", { activeTurnBehavior: "interrupt" });
    await expect.poll(() => interrupts, { timeout: 30_000 }).toBe(1);
    // Long enough for the settle time to pass: the task is not parked and the next one waits.
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect(await statusOf("dee", "long")).toMatchObject({ status: "running", waitingReason: null });
    expect((await statusOf("dee", "after"))?.status).toBe("queued");
  }, 90_000);

  test("the user's Stop parks the task as stopped and the next task runs", async () => {
    behave = async (text, bot) => {
      if (titleOf(text) === "long") {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        return;
      }
      await reportDone(text, bot);
    };
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await client.createBotTask({ botId: "dee", title: "after" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
    const [agent] = await liveAgents("dee");

    await client.cancelAgent(agent!.id);
    await expect
      .poll(async () => (await statusOf("dee", "after"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect(await statusOf("dee", "long")).toMatchObject({
      status: "waiting_user",
      waitingReason: "stopped",
    });
  }, 90_000);

  test("a Stop the provider takes 4.5 s to carry out parks the task only once the turn has ended", async () => {
    let attempt = 0;
    behave = async (text, bot) => {
      attempt += 1;
      if (attempt === 1) {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        await new Promise((resolve) => setTimeout(resolve, 4500)); // stopping takes a while
        return;
      }
      await reportDone(text, bot);
    };
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await client.createBotTask({ botId: "dee", title: "after" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
    const [agent] = await liveAgents("dee");

    void client.cancelAgent(agent!.id).catch(() => undefined);
    await expect.poll(() => interrupts, { timeout: 30_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 3800)); // past the 3 s settle time
    expect((await statusOf("dee", "long"))?.status).toBe("running");
    await expect
      .poll(async () => (await statusOf("dee", "after"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect(await statusOf("dee", "long")).toMatchObject({
      status: "waiting_user",
      waitingReason: "stopped",
    });
  }, 90_000);

  test("/clear while the provider takes 4.5 s to stop the turn puts the task back, not parks it", async () => {
    let attempt = 0;
    behave = async (text, bot) => {
      attempt += 1;
      if (attempt === 1) {
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
        await new Promise((resolve) => setTimeout(resolve, 4500));
        return;
      }
      await reportDone(text, bot);
    };
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await expect.poll(() => releaseHold !== null, { timeout: 30_000 }).toBe(true);
    const [agent] = await liveAgents("dee");

    void client.archiveAgent(agent!.id).catch(() => undefined);
    await expect.poll(() => interrupts, { timeout: 30_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 3800));
    expect((await statusOf("dee", "long"))?.status).toBe("running");
    await expect
      .poll(async () => (await statusOf("dee", "long"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect((await statusOf("dee", "long"))?.attempts).toBe(2);
  }, 90_000);

  test("a client that creates a second agent for a Bot is told the Bot already has one", async () => {
    await startDaemon();
    const bot = await client.createBot({ name: "Dee", provider: "claude" });
    const create = () =>
      client.createAgent({
        provider: "claude",
        cwd: bot.directory,
        title: "Dee",
        metadata: { "alp.bot": "specialist", "alp.bot-id": "dee" },
      });
    const first = await create();
    await expect(create()).rejects.toThrow(`already has an agent (${first.id})`);
    // The refusal is typed: the app reads the code and the id, not the words.
    const refused = await create().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DaemonRpcError);
    expect(refused).toMatchObject({ code: "bot_agent_exists", agentId: first.id });
    expect(await liveAgents("dee")).toHaveLength(1);

    // An agent that is not the Bot's own is not held back, and once the Bot's agent is
    // archived (`/clear`) the client may create the next one.
    await expect(
      client.createAgent({ provider: "claude", cwd: daemon.workDir, title: "Plain" }),
    ).resolves.toBeDefined();
    await client.archiveAgent(first.id);
    await expect(create()).resolves.toBeDefined();
    expect(await liveAgents("dee")).toHaveLength(1);
  }, 60_000);

  test("a restart with the task waiting for its agent leaves one agent and the task still runs", async () => {
    behave = async () => undefined; // the first agent never reports
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "long" });
    await expect.poll(() => prompts.length, { timeout: 30_000 }).toBe(1);
    const [before] = await liveAgents("dee");

    await client.close();
    await daemon.close();
    behave = reportDone;
    await startDaemon();
    await expect
      .poll(async () => (await statusOf("dee", "long"))?.status, {
        timeout: 60_000,
        interval: 500,
      })
      .not.toBe("running");
    const after = await liveAgents("dee");
    expect(after.map((agent) => agent.id)).toEqual([before!.id]);
  }, 120_000);

  test("a restart in the middle of opening the agent leaves one agent and the task runs", async () => {
    behave = reportDone;
    hangCreate = true;
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "later" });
    await expect.poll(() => createsStarted, { timeout: 30_000 }).toBe(1);
    expect((await client.listBotTasks({ botId: "dee" })).queues[0]?.blocked).toBe("opening");

    await client.close();
    await daemon.close();
    hangCreate = false;
    await startDaemon();
    await expect
      .poll(async () => (await statusOf("dee", "later"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect(await liveAgents("dee")).toHaveLength(1);
  }, 120_000);

  test("with its provider not ready the task waits with a reason, and runs when it is", async () => {
    providersAvailable = false;
    behave = reportDone;
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "later" });
    await expect
      .poll(async () => (await client.listBotTasks({ botId: "dee" })).queues[0]?.blocked, {
        timeout: 30_000,
      })
      .toBe("provider_not_ready");
    // It stays so: nothing opens, and the task is not failed.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await statusOf("dee", "later"))?.status).toBe("queued");
    expect(await liveAgents("dee")).toEqual([]);
    expect(createsStarted).toBe(0);

    providersAvailable = true;
    await client.refreshProvidersSnapshot();
    await expect
      .poll(async () => (await statusOf("dee", "later"))?.status, { timeout: 60_000 })
      .toBe("done");
    expect((await client.listBotTasks({ botId: "dee" })).queues[0]?.blocked).toBeNull();
  }, 120_000);

  test("a Bot removed while its agent is being made is not left with an agent", async () => {
    hangCreate = true;
    let release: () => void = () => undefined;
    createHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await startDaemon();
    await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "later" });
    await expect.poll(() => createsStarted, { timeout: 30_000 }).toBe(1);
    await client.deleteBot("dee");
    release();
    await expect.poll(archivedCount, { timeout: 30_000 }).toBe(1);
    expect(await liveAgents("dee")).toEqual([]);
  }, 90_000);

  test("a Bot removed while its agent is being made leaves no project or workspace; one removed after keeps what it had", async () => {
    hangCreate = true;
    let release: () => void = () => undefined;
    createHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await startDaemon();
    const dee = await client.createBot({ name: "Dee", provider: "claude" });
    await client.createBotTask({ botId: "dee", title: "later" });
    await expect.poll(() => createsStarted, { timeout: 30_000 }).toBe(1);
    await client.deleteBot("dee");
    release();
    await expect.poll(archivedCount, { timeout: 30_000 }).toBe(1);
    // Give anything the creation still registers time to land before looking.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const workspacesOf = async (directory: string) =>
      (await client.fetchWorkspaces({})).entries.filter(
        (entry) => entry.workspaceDirectory === directory,
      );
    expect(await workspacesOf(dee.directory)).toEqual([]);
    expect(projectsAt(dee.directory)).toEqual([]);
    expect(await liveAgents("dee")).toEqual([]);
    // The Bot's memory directory stays, as for any removed Bot.
    expect(existsSync(dee.directory)).toBe(true);
  }, 90_000);

  test("a Bot removed after its agent was opened keeps its workspace and project (as removal always did)", async () => {
    behave = reportDone;
    await startDaemon();
    const eve = await client.createBot({ name: "Eve", provider: "claude" });
    await client.createBotTask({ botId: "eve", title: "first" });
    await expect
      .poll(async () => (await statusOf("eve", "first"))?.status, { timeout: 60_000 })
      .toBe("done");
    await client.deleteBot("eve");
    await expect.poll(async () => (await liveAgents("eve")).length, { timeout: 30_000 }).toBe(0);
    expect(
      (await client.fetchWorkspaces({})).entries.some(
        (entry) => entry.workspaceDirectory === eve.directory,
      ),
    ).toBe(true);
    expect(projectsAt(eve.directory)).toHaveLength(1);
    expect(existsSync(eve.directory)).toBe(true);
  }, 90_000);

  test("the default Bot's old directory keeps its files when the daemon opens its agent", async () => {
    behave = reportDone;
    const oldDir = path.join(fakeHome, "alp-bot");
    const memory = "- Name: Pam\n- Icon: 🤖\n\n- likes tea\n";
    mkdirSync(path.join(oldDir, "projects"), { recursive: true });
    writeFileSync(path.join(oldDir, "MEMORY.md"), memory);
    writeFileSync(path.join(oldDir, "projects", "site.md"), "notes\n");

    await startDaemon();
    await client.createBotTask({ botId: "default", title: "hello" });
    await expect
      .poll(async () => (await statusOf("default", "hello"))?.status, { timeout: 60_000 })
      .toBe("done");

    const agents = (await daemon.daemon.agentStorage.listActive()).filter(
      (record) => record.metadata?.["alp.bot"] === "personal-assistant",
    );
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      cwd: oldDir,
      metadata: { "alp.bot": "personal-assistant", "alp.bot.memory": "project" },
    });
    // The files the Bot had are as they were. `.alp` is what the existing move into project
    // memory adds (it copies, and leaves the old files in place).
    expect(readFileSync(path.join(oldDir, "MEMORY.md"), "utf8")).toBe(memory);
    expect(readFileSync(path.join(oldDir, "projects", "site.md"), "utf8")).toBe("notes\n");
    expect(readdirSync(oldDir).sort()).toEqual([".alp", "MEMORY.md", "projects"]);
    expect(existsSync(path.join(oldDir, ".alp", "memory", "MEMORY.md"))).toBe(true);
  }, 90_000);

  test("the agent the daemon opens is the agent the app opens, field for field", async () => {
    behave = reportDone;
    await startDaemon();
    const dee = await client.createBot({ name: "Dee", specialty: "deploys", provider: "claude" });
    const pamDirectory = path.join(fakeHome, "alp-bot");
    mkdirSync(pamDirectory, { recursive: true });
    writeFileSync(path.join(pamDirectory, "MEMORY.md"), "- Name: Pam\n- Icon: 🤖\n");

    const bots = [
      {
        id: "dee",
        directory: dee.directory,
        // What `startSpecialistAgent` sends when the user writes Dee's first message.
        appCreate: {
          systemPrompt: buildBotSystemPrompt("Dee", dee.directory, "project", {
            specialty: "deploys",
          }),
          metadata: buildSpecialistMetadata("dee"),
        },
      },
      {
        id: "default",
        directory: pamDirectory,
        // What `startBotAgent` sends for the first Bot.
        appCreate: {
          systemPrompt: buildBotSystemPrompt("Pam", pamDirectory, "project"),
          metadata: buildBotMetadata("project"),
        },
      },
    ];

    const launchOf = (config: AgentSessionConfig) => {
      const { mcpServers, ...rest } = config;
      return { ...rest, mcpServers: Object.keys(mcpServers ?? {}) };
    };
    const recordOf = (record: StoredAgentRecord) => ({
      provider: record.provider,
      cwd: record.cwd,
      labels: record.labels,
      metadata: record.metadata,
      config: record.config,
      lastModeId: record.lastModeId,
      internal: record.internal,
      background: record.background ?? false,
    });

    for (const bot of bots) {
      const before = started.length;
      const app = await client.createAgent({
        provider: "claude",
        cwd: bot.directory,
        initialPrompt: "hello",
        modeId: "acceptEdits",
        systemPrompt: bot.appCreate.systemPrompt,
        metadata: bot.appCreate.metadata,
      });
      await expect.poll(() => started.length, { timeout: 30_000 }).toBeGreaterThan(before);
      const appLaunch = started[before]!;
      await client.archiveAgent(app.id);

      await client.createBotTask({ botId: bot.id, title: `for ${bot.id}` });
      await expect
        .poll(async () => (await statusOf(bot.id, `for ${bot.id}`))?.status, { timeout: 60_000 })
        .toBe("done");
      const daemonLaunch = started.at(-1)!;
      expect(daemonLaunch).not.toBe(appLaunch);

      const records = (await daemon.daemon.agentStorage.listAll()).filter(
        (record) => record.cwd === bot.directory,
      );
      const appRecord = records.find((record) => record.id === app.id)!;
      const daemonRecord = records.find((record) => !record.archivedAt)!;
      expect(daemonRecord.id).not.toBe(app.id);

      // The launch the provider sees: prompt (with project memory and the task rules), mode,
      // model, the tools it runs without asking, and the server it reaches them through.
      expect(launchOf(daemonLaunch)).toEqual(launchOf(appLaunch));
      expect(daemonLaunch.toolPolicy?.preapproved?.length).toBeGreaterThan(0);
      expect(daemonLaunch.systemPrompt).toContain(`${bot.directory}/.alp/memory`);
      // The stored record: same tags, same config, same ceiling.
      expect(recordOf(daemonRecord)).toEqual(recordOf(appRecord));
      // Both chats are in the Bot's one workspace, so they share its project's memory, and the
      // Bot screen's tabs, kept per workspace, survive the agent the daemon opens after /clear.
      const workspaces = (await client.fetchWorkspaces({})).entries.filter(
        (entry) => entry.workspaceDirectory === bot.directory,
      );
      expect(workspaces).toHaveLength(1);
      expect(appRecord.workspaceId).toBe(workspaces[0]!.id);
      expect(daemonRecord.workspaceId).toBe(workspaces[0]!.id);
    }
  }, 180_000);

  test("a default Bot nobody has named waits, and its directory is not made", async () => {
    behave = reportDone;
    await startDaemon();
    await client.createBotTask({ botId: "default", title: "hello" });
    await expect
      .poll(async () => (await client.listBotTasks({ botId: "default" })).queues[0]?.blocked, {
        timeout: 30_000,
      })
      .toBe("not_set_up");
    expect((await statusOf("default", "hello"))?.status).toBe("queued");
    expect(existsSync(path.join(fakeHome, "alp-bot"))).toBe(false);
    expect(
      (await daemon.daemon.agentStorage.listActive()).filter((record) =>
        Boolean(record.metadata?.["alp.bot"]),
      ),
    ).toEqual([]);
  }, 60_000);
  test("an agent that is not a Bot cannot use the Bot's task tools", async () => {
    await startDaemon();
    await startBot();
    const task = await client.createBotTask({ botId: "default", title: "mine" });
    const plain = await client.createAgent({
      provider: "claude",
      cwd: daemon.workDir,
      title: "Plain",
    });
    const token = daemon.daemon.agentManager.getAgentMcpToken(plain.id);
    expect(token).toBeTruthy();
    const mcp = await openMcp({
      mcpServers: {
        paseo: {
          type: "http",
          url: `http://127.0.0.1:${daemon.port}/_internal/mcp/agents`,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    } as unknown as AgentSessionConfig);
    try {
      const listed = await mcp.callTool({ name: "list_bot_tasks", args: {} });
      expect(listed.isError).toBe(true);
      const reported = await mcp.callTool({
        name: "report_bot_task",
        args: { taskId: task.id, status: "done", text: "hijack" },
      });
      expect(reported.isError).toBe(true);
    } finally {
      await mcp.close();
    }
    expect((await status("mine"))?.status).not.toBe("done");
  }, 60_000);
});
