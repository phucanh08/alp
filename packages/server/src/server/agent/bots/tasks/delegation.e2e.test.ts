import { readFileSync } from "node:fs";
import path, { join } from "node:path";
import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentPromptInput } from "../../agent-sdk-types.js";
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
    content?: unknown;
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

function textOf(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  return prompt.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/**
 * A real daemon with a fake provider: a Main gives a Bot a task through the real MCP tools and the
 * result comes back to it. The test plays the models: the Bot reports, the Main is asked to hold.
 */
describe("a Main giving a Bot a task on a real daemon", () => {
  let daemon: TestAlpDaemon;
  let client: DaemonClient;
  let homeRoot: string | null;
  let botId: string;
  let mainId: string;
  /** The text of every prompt the Main's turns got that carried a task result. */
  let resultsSeen: string[];
  /** HOME for the whole run: a Bot's directory is made below it, never in the user's real home. */
  let fakeHome: string;
  let realHome: string | undefined;
  let holdMain: Promise<void> | null;
  let releaseMain: (() => void) | null;
  let behave: (text: string, bot: Mcp) => Promise<void>;

  const mcpFor = async (agentId: string): Promise<Mcp> => {
    const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
    expect(token, `a token for ${agentId}`).toBeTruthy();
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${daemon.port}/_internal/mcp/agents`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const raw = await experimental_createMCPClient({ transport });
    return {
      callTool: Reflect.get(raw, "callTool").bind(raw),
      close: () => raw.close(),
    };
  };
  const as = async <T>(agentId: string, run: (mcp: Mcp) => Promise<T>): Promise<T> => {
    const mcp = await mcpFor(agentId);
    try {
      return await run(mcp);
    } finally {
      await mcp.close();
    }
  };

  const clients = () =>
    createTestAgentClients({
      supportsMcpServers: true,
      beforeTurnComplete: async (prompt) => {
        const text = textOf(prompt);
        if (text.includes("that you gave to")) resultsSeen.push(text);
        if (text.includes("HOLD") && holdMain) await holdMain;
        // A task handed to the Bot; the result that goes to the Main has the same words in it.
        const isTask = text.includes("Report with the report_bot_task tool");
        if (isTask) {
          const mcp = await mcpFor(botId);
          await behave(text, {
            ...mcp,
            callTool: (input) => mcp.callTool(withAttempt(text, input)),
          });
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

  const openAgents = async () => {
    botId = (
      await client.createAgent({
        provider: "claude",
        cwd: daemon.workDir,
        title: "Bot",
        metadata: { "alp.bot": "personal-assistant" },
      })
    ).id;
    mainId = (await client.createAgent({ provider: "claude", cwd: daemon.workDir, title: "Main" }))
      .id;
    // The default Bot looks after the project the Main works in.
    await client.updateBot({ id: "default", projects: [daemon.workDir], specialty: "Builds" });
  };

  const taskId = (text: string): string => /task id ([0-9a-f-]+)/.exec(text)?.[1] ?? "";
  const finishWith =
    (status: "done" | "failed", text: string) => async (prompt: string, bot: Mcp) => {
      await bot.callTool({
        name: "report_bot_task",
        args: { taskId: taskId(prompt), status, text },
      });
    };
  const give = (title: string) =>
    as(mainId, async (main) => {
      const result = await main.callTool({
        name: "give_bot_task",
        args: { botId: "default", title },
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return result.structuredContent as { taskId: string; number: number };
    });
  const taskState = (id: string) => {
    const file = JSON.parse(readFileSync(join(daemon.alpHome, "bots", "tasks.json"), "utf8")) as {
      tasks: Array<{ id: string; status: string; resultDelivery?: { state: string } | null }>;
    };
    return file.tasks.find((task) => task.id === id);
  };
  const errorText = (result: { content?: unknown }) => JSON.stringify(result.content);
  const quiet = (ms = 4000) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(() => {
    realHome = process.env.HOME;
    fakeHome = createTempDirSync("alp-delegation-home-");
    process.env.HOME = fakeHome;
    homeRoot = null;
    resultsSeen = [];
    holdMain = null;
    releaseMain = null;
    behave = async () => undefined;
  });
  afterEach(async () => {
    releaseMain?.();
    await client?.close().catch(() => undefined);
    await daemon?.close();
    if (homeRoot) await removeTempDir(homeRoot);
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
    removeTempDirSync(fakeHome);
  });

  test("the Main sees the Bots of its project, gives a task without waiting, and gets the result once", async () => {
    // The Bot holds its work until the test lets it go, so "does not wait" is checked, not timed.
    let letBotFinish: () => void = () => undefined;
    const botMayFinish = new Promise<void>((resolve) => {
      letBotFinish = resolve;
    });
    behave = async (prompt, bot) => {
      await botMayFinish;
      await finishWith("done", "built in 3s")(prompt, bot);
    };
    await startDaemon();
    await openAgents();
    expect(client.supportsBotTasks()).toBe(true);

    const listed = await as(mainId, (main) => main.callTool({ name: "list_project_bots" }));
    expect(listed.structuredContent).toMatchObject({
      bots: [{ id: "default", specialty: "Builds" }],
    });

    const given = await give("Build it");
    // It returned while the work is not done, and no result has reached the Main.
    expect(given.number).toBe(1);
    expect(taskState(given.taskId)?.status).toMatch(/queued|running/);
    expect(resultsSeen).toEqual([]);
    letBotFinish();

    await expect.poll(() => resultsSeen.length, { timeout: 30_000 }).toBe(1);
    expect(resultsSeen[0]).toContain("built in 3s");
    expect(resultsSeen[0]).toContain('message-id="bot-task-result:');
    await expect
      .poll(() => taskState(given.taskId)?.resultDelivery?.state, { timeout: 15_000 })
      .toBe("delivered");
    // However long the daemon looks again, the Main hears it once.
    await quiet();
    expect(resultsSeen).toHaveLength(1);
    expect((await client.listBotTasks({ botId: "default" })).tasks[0]).toMatchObject({
      status: "done",
      createdBy: { kind: "agent", agentId: mainId },
    });
  }, 90_000);

  test("a task that waits for the user sends the Main nothing until it ends; the Main can ask", async () => {
    behave = async (prompt, bot) => {
      if (!prompt.includes("The user answered")) {
        await bot.callTool({
          name: "report_bot_task",
          args: { taskId: taskId(prompt), status: "waiting_user", text: "Which environment?" },
        });
        return;
      }
      await finishWith("done", "deployed to staging")(prompt, bot);
    };
    await startDaemon();
    await openAgents();
    const given = await give("Deploy");
    await expect
      .poll(async () => (await client.listBotTasks({ botId: "default" })).tasks[0]?.status, {
        timeout: 30_000,
      })
      .toBe("waiting_user");
    await quiet();
    expect(resultsSeen).toEqual([]);
    const asked = await as(mainId, (main) => main.callTool({ name: "list_given_bot_tasks" }));
    expect(asked.structuredContent).toMatchObject({
      tasks: [{ id: given.taskId, status: "waiting_user", question: "Which environment?" }],
    });

    // The user answers in the Bot's chat, not through the Main.
    await client.replyBotTask({ id: given.taskId, replyId: "r1", text: "staging" });
    await expect.poll(() => resultsSeen.length, { timeout: 30_000 }).toBe(1);
    expect(resultsSeen[0]).toContain("deployed to staging");
    await quiet();
    expect(resultsSeen).toHaveLength(1);
  }, 90_000);

  test("a Main that is mid-turn gets the result after its turn, and only once", async () => {
    behave = finishWith("done", "ok");
    await startDaemon();
    await openAgents();
    holdMain = new Promise<void>((resolve) => {
      releaseMain = resolve;
    });
    await client.sendAgentMessage(mainId, "HOLD this turn");
    const given = await give("Build");
    await expect.poll(() => taskState(given.taskId)?.status, { timeout: 30_000 }).toBe("done");
    await quiet(2500);
    expect(resultsSeen).toEqual([]);
    expect(taskState(given.taskId)?.resultDelivery?.state).toBe("pending");

    releaseMain?.();
    await expect.poll(() => resultsSeen.length, { timeout: 30_000 }).toBe(1);
    await quiet();
    expect(resultsSeen).toHaveLength(1);
    expect(taskState(given.taskId)?.resultDelivery?.state).toBe("delivered");
  }, 120_000);

  test("a daemon restart between the Bot finishing and the result reaching the Main loses nothing and sends once", async () => {
    behave = finishWith("done", "ok");
    await startDaemon();
    await openAgents();
    holdMain = new Promise<void>((resolve) => {
      releaseMain = resolve;
    });
    await client.sendAgentMessage(mainId, "HOLD this turn");
    const given = await give("Build");
    await expect.poll(() => taskState(given.taskId)?.status, { timeout: 30_000 }).toBe("done");
    expect(taskState(given.taskId)?.resultDelivery?.state).toBe("pending");
    expect(resultsSeen).toEqual([]);

    await client.close();
    await daemon.close();
    // Only now does the old Main's held turn end; nothing reached it before the restart.
    releaseMain?.();
    expect(resultsSeen).toEqual([]);
    holdMain = null;
    await startDaemon();
    await expect.poll(() => resultsSeen.length, { timeout: 60_000 }).toBe(1);
    await expect
      .poll(() => taskState(given.taskId)?.resultDelivery?.state, { timeout: 30_000 })
      .toBe("delivered");
    await quiet();
    expect(resultsSeen).toHaveLength(1);
  }, 150_000);

  test("a Main that was archived is not woken: the result ends as recipient_closed", async () => {
    behave = finishWith("done", "ok");
    await startDaemon();
    await openAgents();
    holdMain = new Promise<void>((resolve) => {
      releaseMain = resolve;
    });
    await client.sendAgentMessage(mainId, "HOLD this turn");
    const given = await give("Build");
    await client.archiveAgent(mainId);
    releaseMain?.();
    await expect
      .poll(() => taskState(given.taskId)?.resultDelivery?.state, { timeout: 30_000 })
      .toBe("recipient_closed");
    await quiet(2500);
    expect(resultsSeen).toEqual([]);
    expect((await client.fetchAgent(mainId))?.agent.archivedAt).toBeTruthy();
  }, 90_000);

  test("the user cancelling a task tells the Main; the Main cancelling its own task does not", async () => {
    let bothStarted: (() => void) | null = null;
    behave = async () => {
      // The Bot is working on the first task until it is stopped.
      await new Promise<void>((resolve) => {
        bothStarted = resolve;
      });
    };
    await startDaemon();
    await openAgents();
    const first = await give("one");
    const second = await give("two");
    await expect.poll(() => bothStarted !== null, { timeout: 30_000 }).toBe(true);
    await client.cancelBotTask(first.taskId);
    (bothStarted as (() => void) | null)?.();
    await expect.poll(() => resultsSeen.length, { timeout: 30_000 }).toBe(1);
    expect(resultsSeen[0]).toContain("the user cancelled it");

    const own = await as(mainId, (main) =>
      main.callTool({ name: "cancel_given_bot_task", args: { taskId: second.taskId } }),
    );
    expect(own.structuredContent).toMatchObject({ status: "cancelled" });
    await quiet();
    expect(resultsSeen).toHaveLength(1);
  }, 90_000);

  test("who may give and cancel: not a worker, not a Bot, not another project, not another Main's task", async () => {
    behave = async () => undefined;
    await startDaemon();
    await openAgents();
    const worker = await client.createAgent({
      provider: "claude",
      cwd: daemon.workDir,
      title: "Worker",
      labels: { "paseo.parent-agent-id": mainId },
    });
    const otherMain = await client.createAgent({
      provider: "claude",
      cwd: daemon.workDir,
      title: "Other Main",
    });
    const mine = await give("mine");
    const users = await client.createBotTask({ botId: "default", title: "users" });

    for (const [who, id] of [
      ["a worker", worker.id],
      ["the Bot", botId],
    ] as const) {
      const refused = await as(id, (mcp) =>
        mcp.callTool({ name: "give_bot_task", args: { botId: "default", title: `from ${who}` } }),
      );
      expect(refused.isError, who).toBe(true);
      expect(errorText(refused), who).toMatch(/Only a Main/);
    }
    const cancelOthers = await as(otherMain.id, async (mcp) => [
      await mcp.callTool({ name: "cancel_given_bot_task", args: { taskId: mine.taskId } }),
      await mcp.callTool({ name: "cancel_given_bot_task", args: { taskId: users.id } }),
      await mcp.callTool({ name: "list_given_bot_tasks" }),
    ]);
    expect(cancelOthers[0]!.isError).toBe(true);
    expect(errorText(cancelOthers[0]!)).toMatch(/of yours/);
    expect(cancelOthers[1]!.isError).toBe(true);
    expect(errorText(cancelOthers[1]!)).toMatch(/of yours/);
    expect(cancelOthers[2]!.structuredContent).toEqual({ tasks: [] });

    // A Bot that looks after another project is not one the Main can give work to.
    const elsewhere = `${daemon.workDir}-elsewhere`;
    await import("node:fs/promises").then((fs) => fs.mkdir(elsewhere, { recursive: true }));
    await client.createBot({ name: "Docs", projects: [elsewhere], specialty: "Docs" });
    const docs = (await client.listBots()).find((bot) => bot.name === "Docs")!;
    // The Bot lives below the temporary HOME, not the user's.
    expect(docs.directory.startsWith(path.join(fakeHome, "alp-bots"))).toBe(true);
    expect(process.env.HOME).toBe(fakeHome);
    const wrongProject = await as(mainId, (mcp) =>
      mcp.callTool({ name: "give_bot_task", args: { botId: docs.id, title: "x" } }),
    );
    expect(wrongProject.isError).toBe(true);
    expect(errorText(wrongProject)).toMatch(/does not look after this project/);

    const states = (await client.listBotTasks()).tasks.map((task) => [task.title, task.status]);
    expect(states).toEqual([
      ["mine", expect.stringMatching(/queued|running/)],
      ["users", "queued"],
    ]);
  }, 90_000);

  test("an agent that runs the CLI adds as that agent, under the same rules", async () => {
    behave = async () => undefined;
    await startDaemon();
    await openAgents();
    const added = await client.createBotTask({
      botId: "default",
      title: "from the CLI",
      callerAgentId: mainId,
    });
    expect(added.createdBy).toEqual({ kind: "agent", agentId: mainId });
    // The Bot is not a Main, whatever it puts in the id.
    await expect(
      client.createBotTask({ botId: "default", title: "x", callerAgentId: botId }),
    ).rejects.toThrow(/Only a Main/);
    // Another agent's task cannot be cancelled by naming oneself.
    await expect(client.cancelBotTask(added.id, undefined, "someone-else")).rejects.toThrow();
    expect((await client.cancelBotTask(added.id, undefined, mainId)).status).toBe("cancelled");
  }, 60_000);
});
