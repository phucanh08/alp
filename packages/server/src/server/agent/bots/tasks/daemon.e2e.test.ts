import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentPromptInput, AgentSessionConfig } from "../../agent-sdk-types.js";
import { createTestAlpDaemon, type TestAlpDaemon } from "../../../test-utils/alp-daemon.js";
import { createTestAgentClients } from "../../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import { removeTempDir } from "../../../../test-utils/temp-dir.js";

interface McpTool {
  callTool: (input: { name: string; args?: Record<string, unknown> }) => Promise<{
    isError?: boolean;
    structuredContent?: unknown;
  }>;
  close: () => Promise<void>;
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

  const clients = () =>
    createTestAgentClients({
      supportsMcpServers: true,
      onInterrupt: () => {
        interrupts += 1;
        releaseHold?.();
      },
      onStartTurn: (_prompt, config) => {
        botConfig = config;
      },
      beforeTurnComplete: async (prompt) => {
        const text = textOf(prompt);
        if (!botConfig || !text.includes("<alp-message")) return;
        prompts.push(text);
        const { tasks } = await client.listBotTasks({ botId: "default" });
        maxRunning = Math.max(maxRunning, tasks.filter((task) => task.status === "running").length);
        const mcp = await openMcp(botConfig);
        try {
          await behave(text, {
            report: async (input) => {
              const result = await mcp.callTool(input);
              expect(result.isError, JSON.stringify(result)).not.toBe(true);
              return result;
            },
          });
        } finally {
          await mcp.close();
        }
      },
    });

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
