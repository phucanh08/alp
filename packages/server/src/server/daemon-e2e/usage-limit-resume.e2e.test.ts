import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { deriveAgentStateBucket } from "@alp/protocol/agent-state-bucket";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AgentPromptInput, AgentSessionConfig } from "../agent/agent-sdk-types.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";

const HOUR = 60 * 60_000;
const LIMIT_TEXT = "You've hit your 5-hour limit · resets 3:50am (Asia/Saigon)";
const RESET_MESSAGE = "The usage limit that ended your last turn has reset.";

/** An isolated daemon whose provider account can run into a limit, and whose wait clock jumps. */
describe("usage limit resume", () => {
  let root: string;
  let ctx: DaemonTestContext;
  let offset: number;
  /** The account is limited until this time on the daemon's clock. */
  let limitedUntil: number | null;
  let prompts: Array<{ prompt: string; config: AgentSessionConfig }>;
  /** Runs when a saved session is reopened, before it opens. */
  let onReopen: (() => Promise<void>) | undefined;
  /** Holds every turn right after it started. */
  let holdTurn: Promise<void> | undefined;
  let pushes: string[];
  const now = () => Date.now() + offset;

  const boot = () =>
    createDaemonTestContext({
      alpHomeRoot: root,
      staticDir: path.join(root, "static"),
      cleanup: false,
      mcpEnabled: true,
      pushNotificationSender: {
        send: async (_payload, event) =>
          void pushes.push(event.kind === "agent" ? event.reason : event.kind),
      },
      usageLimitClock: {
        now,
        setTimer: (delayMs, callback) => {
          const timer = setTimeout(callback, Math.min(delayMs, 20));
          return () => clearTimeout(timer);
        },
      },
      agentClients: createTestAgentClients({
        beforeResumeSession: async () => onReopen?.(),
        onStartTurn: (prompt: AgentPromptInput, config) =>
          prompts.push({
            prompt: typeof prompt === "string" ? prompt : JSON.stringify(prompt),
            config: { ...config },
          }),
        turnFailure: async () => {
          await holdTurn;
          return limitedUntil !== null && now() < limitedUntil
            ? { error: LIMIT_TEXT, usageLimit: { resetsAt: new Date(limitedUntil).toISOString() } }
            : undefined;
        },
      }),
    });

  beforeEach(async () => {
    root = await createTempDir("usage-limit-resume-", { cleanup: "manual" });
    offset = 0;
    limitedUntil = null;
    prompts = [];
    onReopen = undefined;
    holdTurn = undefined;
    pushes = [];
    ctx = await boot();
  });
  afterEach(async () => {
    await ctx.cleanup();
    await removeTempDir(root);
  }, 60_000);

  const continuations = () => prompts.filter(({ prompt }) => prompt.includes(RESET_MESSAGE));
  const createMain = (title = "Main") =>
    ctx.client.createAgent({
      provider: "claude",
      cwd: root,
      title,
      modeId: "bypassPermissions",
      model: "sonnet",
    });
  const snapshot = async (agentId: string) => (await ctx.client.fetchAgent(agentId))!.agent;

  async function runIntoLimit(agentId: string, prompt = "Build the report"): Promise<void> {
    limitedUntil = now() + 2 * HOUR;
    await ctx.client.sendMessage(agentId, prompt);
    await expect
      .poll(async () => (await snapshot(agentId)).backgroundWork?.usageLimitResumesAt, {
        timeout: 10000,
      })
      .toBe(new Date(limitedUntil + 60_000).toISOString());
    // The wait is saved before the failed turn settles.
    await expect
      .poll(async () => (await snapshot(agentId)).status, { timeout: 10000 })
      .toBe("error");
  }
  const passReset = () => {
    offset += 2 * HOUR + 61_000;
  };
  /** Longer than the message queue's two-second quiet window. */
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 3_000));

  test("a limited agent continues in its own session after the reset, across a restart", async () => {
    const main = await createMain();
    await runIntoLimit(main.id);
    const limited = await snapshot(main.id);
    const sessionId = limited.persistence?.sessionId;
    expect(limited).toMatchObject({ status: "error", waitingOn: 1, requiresAttention: false });
    expect(deriveAgentStateBucket({ ...limited, pendingPermissionCount: 0 })).toBe("waiting");

    await ctx.cleanup();
    passReset();
    ctx = await boot();

    await expect.poll(() => continuations().length, { timeout: 10_000 }).toBe(1);
    await expect
      .poll(async () => (await snapshot(main.id)).status, { timeout: 10000 })
      .toBe("idle");
    const finished = await snapshot(main.id);
    expect(finished.persistence?.sessionId).toBe(sessionId);
    expect(finished.waitingOn ?? 0).toBe(0);
    expect(finished).toMatchObject({ requiresAttention: true, attentionReason: "finished" });
    expect(continuations()[0]!.config).toMatchObject({
      modeId: "bypassPermissions",
      model: "sonnet",
    });
    const timeline = await ctx.client.fetchAgentTimeline(main.id, { limit: 50 });
    expect(
      timeline.entries.filter(
        ({ item }) => item.type === "tool_call" && item.name === "usage_limit_reset",
      ),
    ).toHaveLength(1);
    await quiet();
    expect(continuations()).toHaveLength(1);
  }, 60_000);

  test("Cancel, Stop, archive and delete each end the wait", async () => {
    const [canceled, stopped, archived, deleted] = await Promise.all(
      ["Canceled", "Stopped", "Archived", "Deleted"].map(createMain),
    );
    for (const agent of [canceled, stopped, archived, deleted]) await runIntoLimit(agent!.id);

    const [item] = await ctx.client.listAgentBackgroundWork(canceled!.id);
    expect(item).toMatchObject({ kind: "usage-limit", canStop: true });
    await ctx.client.stopAgentBackgroundWork(canceled!.id, item!);
    await ctx.client.cancelAgent(stopped!.id);
    await ctx.client.archiveAgent(archived!.id);
    await ctx.client.deleteAgent(deleted!.id);
    for (const agent of [canceled, stopped])
      await expect
        .poll(async () => (await snapshot(agent!.id)).waitingOn ?? 0, { timeout: 10000 })
        .toBe(0);

    passReset();
    await quiet();
    expect(continuations()).toEqual([]);
  }, 60_000);

  test("a new prompt ends the wait", async () => {
    const main = await createMain();
    await runIntoLimit(main.id);
    limitedUntil = null;
    await ctx.client.sendMessage(main.id, "Never mind, say hello");
    await expect
      .poll(async () => (await snapshot(main.id)).status, { timeout: 10000 })
      .toBe("idle");
    passReset();
    await quiet();
    expect(continuations()).toEqual([]);
  }, 60_000);

  async function callAs(agentId: string, name: string, args: Record<string, unknown>) {
    const client = new Client({ name: "usage-limit-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(
          `http://127.0.0.1:${ctx.daemon.port}/_internal/mcp/agents?callerAgentId=${agentId}`,
        ),
        { requestInit: ownerRequest(ctx.daemon.ownerEndpoint!) },
      ),
    );
    try {
      return await client.callTool({ name, arguments: args });
    } finally {
      await client.close();
    }
  }

  test.each(["Cancel", "Stop", "kill_agent", "A new prompt"])(
    "%s counts while the session is being reopened for the continuation",
    async (action) => {
      const main = await createMain();
      const other = await createMain("Other");
      await runIntoLimit(main.id);
      await ctx.cleanup();
      let reopening = false;
      let open = () => {};
      const opened = new Promise<void>((resolve) => (open = resolve));
      onReopen = () => {
        reopening = true;
        return opened;
      };
      passReset();
      ctx = await boot();
      await expect.poll(() => reopening, { timeout: 10_000 }).toBe(true);

      const actions: Record<string, () => Promise<unknown>> = {
        Cancel: async () => {
          const [item] = await ctx.client.listAgentBackgroundWork(main.id);
          await ctx.client.stopAgentBackgroundWork(main.id, item!);
        },
        Stop: () => ctx.client.cancelAgent(main.id),
        kill_agent: () => callAs(other.id, "kill_agent", { agentId: main.id }),
        "A new prompt": () => ctx.client.sendMessage(main.id, "Do this instead"),
      };
      const ended = actions[action]!();
      await expect
        .poll(async () => (await snapshot(main.id)).waitingOn ?? 0, { timeout: 10000 })
        .toBe(0);
      open();
      await ended;
      await quiet();
      expect(continuations()).toEqual([]);
      expect(noticesTo("Do this instead")).toHaveLength(action === "A new prompt" ? 1 : 0);
    },
    60_000,
  );

  test("an agent whose session cannot be reopened ends up asking for the user", async () => {
    const main = await createMain();
    await runIntoLimit(main.id);
    await ctx.cleanup();
    onReopen = () => Promise.reject(new Error("provider is gone"));
    passReset();
    ctx = await boot();
    await expect
      .poll(
        async () => {
          offset += 60_000;
          return await snapshot(main.id);
        },
        { timeout: 40_000, interval: 250 },
      )
      .toMatchObject({ requiresAttention: true, attentionReason: "error" });
    expect((await snapshot(main.id)).waitingOn ?? 0).toBe(0);
    expect(continuations()).toEqual([]);
    await expect.poll(() => pushes, { timeout: 10000 }).toEqual(["error"]);
  }, 60_000);

  test("killing a continuation that has just started leaves nothing to repeat", async () => {
    const main = await createMain();
    const other = await createMain("Other");
    await runIntoLimit(main.id);
    let release = () => {};
    holdTurn = new Promise<void>((resolve) => (release = resolve));
    passReset();
    await expect.poll(() => continuations().length, { timeout: 10_000 }).toBe(1);
    await callAs(other.id, "kill_agent", { agentId: main.id });
    const saved = path.join(ctx.daemon.alpHome, "usage-limit-resumes.json");
    await expect
      .poll(async () => JSON.parse(await readFile(saved, "utf8")), { timeout: 10000 })
      .toEqual([]);
    release();
  }, 60_000);

  const noticesTo = (text: string) => prompts.filter(({ prompt }) => prompt.includes(text));

  test("an agent that asked it for work hears of the limit once, then of the real result, across a restart", async () => {
    const asker = await createMain("Asker");
    const main = await createMain();
    limitedUntil = now() + 2 * HOUR;
    await callAs(asker.id, "subscribe_agent", { agentId: main.id });
    await callAs(asker.id, "send_agent_prompt", {
      agentId: main.id,
      prompt: "Build the report",
      background: true,
    });
    await expect.poll(async () => (await snapshot(main.id)).waitingOn, { timeout: 10_000 }).toBe(1);
    // The asker's own account is fine, so it can read the notice.
    const resetAt = limitedUntil;
    limitedUntil = null;
    await expect.poll(() => noticesTo("hit its usage limit").length, { timeout: 10_000 }).toBe(1);
    expect(noticesTo("hit its usage limit")[0]!.prompt).toContain(
      `continues this work by itself at ${new Date(resetAt + 60_000).toISOString()}`,
    );
    expect(noticesTo(`(Main) finished`)).toEqual([]);
    expect(noticesTo(`(Main) errored`)).toEqual([]);

    await expect
      .poll(async () => (await snapshot(asker.id)).status, { timeout: 10000 })
      .toBe("idle");
    await ctx.cleanup();
    ctx = await boot();
    await quiet();
    expect(noticesTo("hit its usage limit")).toHaveLength(1);

    passReset();
    await expect.poll(() => noticesTo(`(Main) finished`).length, { timeout: 15_000 }).toBe(1);
    expect(continuations()).toHaveLength(1);
    expect(noticesTo("hit its usage limit")).toHaveLength(1);
    expect(noticesTo(`(Main) errored`)).toEqual([]);
  }, 60_000);

  test("canceling the wait tells that agent the work failed", async () => {
    const asker = await createMain("Asker");
    const main = await createMain();
    limitedUntil = now() + 2 * HOUR;
    await callAs(asker.id, "subscribe_agent", { agentId: main.id });
    await callAs(asker.id, "send_agent_prompt", {
      agentId: main.id,
      prompt: "Build the report",
      background: true,
    });
    await expect.poll(async () => (await snapshot(main.id)).waitingOn, { timeout: 10_000 }).toBe(1);
    limitedUntil = null;
    await expect.poll(() => noticesTo("hit its usage limit").length, { timeout: 10_000 }).toBe(1);
    const [item] = await ctx.client.listAgentBackgroundWork(main.id);
    await ctx.client.stopAgentBackgroundWork(main.id, item!);
    await expect.poll(() => noticesTo(`(Main) errored`).length, { timeout: 10_000 }).toBe(1);
  }, 60_000);

  test("a subagent that hits the limit fails for its creator and does not resume", async () => {
    const main = await createMain();
    limitedUntil = now() + 2 * HOUR;
    const created = await callAs(main.id, "create_agent", {
      title: "Child",
      provider: "claude/sonnet",
      initialPrompt: "Build a part",
      background: true,
    });
    expect(created.isError ?? false, JSON.stringify(created)).toBe(false);
    const { agentId: childId } = created.structuredContent as { agentId: string };
    await expect
      .poll(async () => (await snapshot(childId)).status, { timeout: 10_000 })
      .toBe("error");
    expect((await snapshot(childId)).waitingOn ?? 0).toBe(0);
    limitedUntil = null;
    await expect.poll(() => noticesTo("(Child) errored").length, { timeout: 10_000 }).toBe(1);
    passReset();
    await quiet();
    expect(continuations()).toEqual([]);
  }, 60_000);
});
