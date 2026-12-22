import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
/* eslint-disable max-nested-callbacks -- table-driven cases mirror the plugin tests */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODE_IDS } from "../definitions.js";
import { createUtracodeLibrary } from "../library.js";
import { createFakeHost, WORKER_MODELS, type FakeHostOptions } from "./test-utils/host.js";
import { readResult, readRun, readSteps } from "./run-store.js";
import { runWorkflow, sandboxFlags, type RunOptions } from "./runner.js";
import { prepareWorkflow } from "./source.js";

const callerId = "caller";
const workspaceId = "workspace";
const selection = JSON.stringify({ provider: "codex", model: "gpt-6.2-sol", effort: "low" });

function script(body: string) {
  return `export const meta = { name: "Workflow test", description: "Test fixture", phases: [] };\n${body}`;
}

describe("workflow runner", () => {
  let home: string;
  const library = () => createUtracodeLibrary({ alpHome: home });

  beforeEach(async () => {
    home = await createTempDir("utracode-runner-", { cleanup: "manual" });
  });
  afterEach(async () => {
    await removeTempDir(home);
  });

  async function run(
    fake: ReturnType<typeof createFakeHost>,
    body: string,
    extra: Partial<RunOptions> = {},
  ) {
    const lib = library();
    const worker = (await lib.resolveAgent("worker", home))?.definition;
    if (!worker) throw new Error("worker role missing");
    return runWorkflow({
      host: fake.host,
      dataDir: await lib.hostRoot(),
      callerId,
      workspaceId,
      runId: extra.runId ?? randomUUID(),
      workflow: prepareWorkflow(script(body)),
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      resolveAgent: async (id) => (await lib.resolveAgent(id, home))?.definition,
      workerRole: worker,
      listReferences: async (id) => (await lib.references(id, home))?.files ?? [],
      ...extra,
    });
  }

  const fakeHost = (options?: FakeHostOptions) => createFakeHost(options);

  it("advances a fast pipeline item while the slow item is still in stage one", async () => {
    const stageTwo = Promise.withResolvers<void>();
    const events: string[] = [];
    const fake = fakeHost({
      async turn({ request }) {
        events.push(`start ${request.prompt}`);
        if (request.prompt === "first slow") await stageTwo.promise;
        if (request.prompt === "second first fast") stageTwo.resolve();
        events.push(`finish ${request.prompt}`);
        return { status: "idle", lastMessage: request.prompt };
      },
    });
    try {
      const result = await run(
        fake,
        `return pipeline(["slow", "fast"],
          (item) => agent("first " + item, ${selection}),
          (previous) => agent("second " + previous, ${selection}));`,
      );
      expect(result).toEqual({
        value: ["second first slow", "second first fast"],
        created: 4,
        spent: 0,
      });
      expect(events.indexOf("finish first slow")).toBeGreaterThan(
        events.indexOf("start second first fast"),
      );
    } finally {
      stageTwo.resolve();
    }
  });

  it("holds at most four agent slots through archive and creates at most 50 per run", async () => {
    const fake = fakeHost({ archive: () => delay(5) });
    const result = await run(
      fake,
      `const first = await parallel(Array.from({ length: 50 }, (_, i) => () => agent("item " + i, ${selection})));
       const overflow = [];
       for (let i = 0; i < 5; i++) overflow.push(await agent("overflow " + i, ${selection}));
       return { first, overflow };`,
      { timeoutMs: 20_000 },
    );
    expect(result).toEqual({
      value: {
        first: Array.from({ length: 50 }, (_, i) => `item ${i}`),
        overflow: Array(5).fill(null),
        status: "partial",
        failedSteps: Array.from({ length: 5 }, (_, i) => ({
          step: `overflow ${i}`,
          reason: "agent() trả null",
        })),
      },
      created: 50,
      spent: 0,
    });
    expect(fake.children).toHaveLength(50);
    expect(fake.maxActive()).toBe(4);
    for (const child of fake.children) {
      expect(child.archives).toBe(1);
      expect(child.request.parentId).toBe(callerId);
      expect(child.request.modeId).toBe(MODE_IDS.codex.auto);
      expect(child.request.labels).toMatchObject({
        "paseo.utracode": "worker",
        "paseo.utracode.depth": "3",
      });
    }
  }, 30_000);

  it("returns null for an agent error, a closed agent and two failed schema retries", async () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
    const fake = fakeHost({
      turn: ({ request }) =>
        request.title === "error"
          ? { status: "error", lastMessage: null, error: "fixture failed" }
          : {
              status: "idle",
              lastMessage: request.title === "closed" ? "completed" : '{"ok":"wrong type"}',
            },
      state: ({ request }) => (request.title === "closed" ? { closed: true } : undefined),
    });
    const result = await run(
      fake,
      `return [
        await agent("fail", { ...${selection}, label: "error" }),
        await agent("closed", { ...${selection}, label: "closed" }),
        await agent("validate", { ...${selection}, label: "schema", schema: args }),
      ];`,
      { args: schema },
    );
    expect(result).toEqual({ value: [null, null, null], created: 3, spent: 0 });
    const [errored, closed, invalid] = fake.children;
    expect(errored?.waits).toBe(1);
    expect(closed?.states).toBe(1);
    expect(invalid?.waits).toBe(3);
    expect(invalid?.followUps.map(({ afterTurn }) => afterTurn)).toEqual([1, 2]);
    for (const { text } of invalid?.followUps ?? []) {
      expect(text).toMatch(/không khớp schema/);
      expect(text).toContain(JSON.stringify(schema));
    }
    expect(fake.children.map(({ archives }) => archives)).toEqual([1, 1, 1]);
  });

  it("hides host globals from the VM and rejects nondeterministic calls", async () => {
    const result = await run(
      fakeHost(),
      `const failures = [() => Date.now(), () => Math.random(), () => new Date()].map((call) => {
         try { call(); return null; } catch (error) { return error.message; }
       });
       return { globals: [typeof require, typeof process, typeof fetch], failures, explicitDate: new Date(args).toISOString() };`,
      { args: "2026-01-02T00:00:00.000Z" },
    );
    const value = (
      result as { value: { globals: string[]; failures: string[]; explicitDate: string } }
    ).value;
    expect(value.globals).toEqual(["undefined", "undefined", "undefined"]);
    expect(value.explicitDate).toBe("2026-01-02T00:00:00.000Z");
    expect(value.failures).toHaveLength(3);
    for (const message of value.failures) expect(message).toMatch(/giá trị xác định/);
  });

  it("denies filesystem writes and child creation to the sandbox process", async () => {
    const directory = await createTempDir("utracode-permissions-", { cleanup: "manual" });
    const target = join(directory, "probe.txt");
    try {
      const child = spawnSync(
        process.execPath,
        [
          ...sandboxFlags,
          "--input-type=commonjs",
          "--eval",
          `function probe(operation) { try { operation(); return "allowed"; } catch (error) { return error.code; } }
           const fs = require("node:fs");
           const { spawn } = require("node:child_process");
           console.log(JSON.stringify({
             write: probe(() => fs.writeFileSync(process.argv[1], "probe")),
             spawn: probe(() => spawn(process.execPath, ["--eval", ""])),
           }));`,
          "--",
          target,
        ],
        { env: { ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8", timeout: 5_000 },
      );
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toEqual({
        write: "ERR_ACCESS_DENIED",
        spawn: "ERR_ACCESS_DENIED",
      });
      expect(existsSync(target)).toBe(false);
    } finally {
      await removeTempDir(directory);
    }
  });

  it("reports spent tokens and rejects another agent after the budget is exhausted", async () => {
    const fake = fakeHost({
      turn: () => ({ status: "idle", lastMessage: "finished" }),
      state: () => ({ usage: { inputTokens: 4, outputTokens: 3 } }),
    });
    const result = await run(
      fake,
      `const before = [budget.spent(), budget.remaining()];
       const first = await agent("charge the budget", ${selection});
       const after = [budget.spent(), budget.remaining()];
       const second = await agent("over budget", ${selection});
       return { before, first, after, second };`,
      { maxTokens: 7 },
    );
    expect(result).toEqual({
      value: {
        before: [0, 7],
        first: "finished",
        after: [7, 0],
        second: null,
        status: "partial",
        failedSteps: [{ step: "over budget", reason: "agent() trả null" }],
      },
      created: 1,
      spent: 7,
    });
    expect(fake.children).toHaveLength(1);
  });

  it("persists the result and steps, then tells the caller once with the run id", async () => {
    const fake = fakeHost();
    const runId = randomUUID();
    const result = await run(fake, `return await agent("hello", ${selection});`, { runId });
    expect(result).toMatchObject({ value: "hello", created: 1 });
    expect(fake.notices).toHaveLength(1);
    const [notice] = fake.notices;
    expect(notice).toMatchObject({ recipientId: callerId, messageId: runId });
    expect(notice?.text).toContain(runId);
    expect(notice?.text).toContain('Kết quả "hello"');
    const dataDir = await library().hostRoot();
    // registerRun is not called when runRegistered is unset, so the run record exists.
    expect(await readRun(runId, dataDir)).toMatchObject({
      status: "done",
      workspaceId,
      callerId,
      agents: 1,
    });
    expect(await readResult(runId, dataDir)).toEqual({ value: "hello" });
    expect(await readSteps(runId, dataDir)).toHaveLength(1);
  });

  it("marks an aborted run aborted and publishes no result", async () => {
    const stop = new AbortController();
    const fake = fakeHost({
      turn: async ({ request }) => {
        stop.abort();
        await delay(20);
        return { status: "idle", lastMessage: request.prompt };
      },
    });
    const runId = randomUUID();
    await run(fake, `return await agent("never", ${selection});`, { runId, signal: stop.signal });
    const dataDir = await library().hostRoot();
    expect(await readRun(runId, dataDir)).toMatchObject({ status: "aborted" });
    expect(await readResult(runId, dataDir)).toBeUndefined();
    expect(fake.notices).toHaveLength(0);
  });

  it("reuses finished steps on resume and reruns only changed ones", async () => {
    const firstFake = fakeHost();
    const firstId = randomUUID();
    await run(
      firstFake,
      `return [await agent("one", ${selection}), await agent("two", ${selection})];`,
      { runId: firstId },
    );
    const dataDir = await library().hostRoot();
    const cache = new Map((await readSteps(firstId, dataDir)).map((step) => [step.key, step]));
    expect(cache.size).toBe(2);

    const secondFake = fakeHost();
    const result = await run(
      secondFake,
      `return [await agent("one", ${selection}), await agent("two changed", ${selection})];`,
      { cache },
    );
    expect(result).toMatchObject({ value: ["one", "two changed"], created: 1 });
    expect(secondFake.children).toHaveLength(1);
    expect(secondFake.children[0]?.request.prompt).toBe("two changed");
    expect(secondFake.notices[0]?.text).toContain("1 bước dùng cache");
  });

  describe("model selection", () => {
    const first = { id: "first", thinkingOptionIds: ["high", "medium", "low"] };
    const preferred = { id: "preferred", isDefault: true };

    it.each([
      {
        name: "default model wins and a supported original effort is retained",
        models: [
          first,
          { ...preferred, thinkingOptions: [{ id: "medium", isDefault: true }, { id: "low" }] },
        ],
        model: "preferred",
        effort: "low",
      },
      {
        name: "default effort wins over medium when the original effort is unavailable",
        models: [
          first,
          { ...preferred, thinkingOptions: [{ id: "medium" }, { id: "high", isDefault: true }] },
        ],
        model: "preferred",
        effort: "high",
      },
      {
        name: "first model wins without a default and medium wins without an effort default",
        models: [
          { ...first, thinkingOptionIds: ["high", "medium"] },
          { id: "second", thinkingOptionIds: ["low"] },
        ],
        model: "first",
        effort: "medium",
      },
      {
        name: "first effort wins without a supported original, default or medium",
        models: [{ ...first, thinkingOptionIds: ["high", "extra"] }],
        model: "first",
        effort: "high",
      },
    ])(
      "a missing default model selects a same-provider model: $name",
      async ({ models, model, effort }) => {
        const fake = fakeHost({
          models: {
            ...WORKER_MODELS,
            claude: models,
            codex: [{ ...WORKER_MODELS.codex![0]!, isDefault: true }],
          },
        });
        const explorer = (await library().resolveAgent("explorer", home))!.definition;
        const result = await run(fake, 'return await agent("Explore");', {
          resolveAgent: async () => ({ ...explorer, model: "removed" }),
        });
        expect(result).toEqual({ value: "Explore", created: 1, spent: 0 });
        expect(fake.children[0]?.request).toMatchObject({
          providerModel: `claude/${model}`,
          thinkingOptionId: effort,
        });
        expect(fake.notices[0]?.text).toContain(
          `Đã dùng claude/${model} thay cho claude/removed vì Model "removed" không hợp lệ`,
        );
      },
    );

    it("launches the latest bundled family and honors a workflow's pinned override", async () => {
      const fake = fakeHost();
      await run(
        fake,
        `
        await agent("Implement", { agentType: "implementer" });
        await agent("Pinned", { agentType: "implementer", model: "claude-sonnet-5-5" });
        return await agent("Verify", { agentType: "verifier", model: "astra" });
      `,
      );
      expect(fake.children.map(({ request }) => request.providerModel)).toEqual([
        "claude/claude-sonnet-5-6",
        "claude/claude-sonnet-5-5",
        "codex/gpt-6.3-astra",
      ]);
    });

    it("reports a missing bundled family without launching a different model", async () => {
      const fake = fakeHost({
        models: {
          ...WORKER_MODELS,
          claude: [{ id: "claude-opus-5-6", isDefault: true, thinkingOptionIds: ["low"] }],
        },
      });
      const result = await run(fake, 'return await agent("Explore");');
      expect(result).toMatchObject({ value: null, created: 0 });
      expect(fake.notices[0]?.text).toContain('dòng "haiku" của claude');
    });

    it("switches providers when the default provider is unavailable", async () => {
      const fake = fakeHost({ available: new Set(["codex"]) });
      const result = await run(fake, 'return await agent("Explore");');
      expect(result).toEqual({ value: "Explore", created: 1, spent: 0 });
      expect(fake.children[0]?.request.providerModel).toBe("codex/gpt-6.2-sol");
      expect(fake.notices[0]?.text).toContain(
        "Đã dùng codex/gpt-6.2-sol thay cho claude/haiku vì provider claude không khả dụng",
      );
    });

    it("keeps a default provider when the host cannot report availability", async () => {
      const fake = fakeHost({ available: undefined });
      await run(fake, 'return await agent("Explore");');
      expect(fake.children[0]?.request.providerModel).toBe("claude/claude-haiku-5-5");
    });

    it("skips a provider the user switched off", async () => {
      const fake = fakeHost();
      const result = await run(fake, 'return await agent("Explore");', {
        disabledProviders: () => ["claude"],
      });
      expect(result).toMatchObject({ value: "Explore", created: 1 });
      expect(fake.children[0]?.request.providerModel).toBe("codex/gpt-6.2-sol");
      expect(fake.notices[0]?.text).toContain("provider claude đang tạm tắt");
    });

    it.each([false, true])(
      "retries a default model once on a 429 and archives both attempts (second fails: %s)",
      async (secondFails) => {
        const failing = (provider: string) => provider === "claude/claude-haiku-5-5" || secondFails;
        const fake = fakeHost({
          turn: ({ request }) =>
            failing(request.providerModel)
              ? { status: "error", lastMessage: null }
              : { status: "idle", lastMessage: "Recovered" },
          state: ({ request }) => ({
            lastError: failing(request.providerModel) ? "HTTP 429 Too Many Requests" : undefined,
          }),
        });
        const result = await run(fake, 'return await agent("Explore");');
        expect(result).toEqual({ value: secondFails ? null : "Recovered", created: 2, spent: 0 });
        expect(
          fake.children.map((child) => [child.request.providerModel, child.archives, child.waits]),
        ).toEqual([
          ["claude/claude-haiku-5-5", 1, 1],
          ["claude/claude-sonnet-5-6", 1, 1],
        ]);
        expect(fake.notices[0]?.text).toMatch(
          /Đã dùng claude\/claude-sonnet-5-6 thay cho claude\/claude-haiku-5-5 vì HTTP 429/,
        );
      },
    );

    it("keeps an explicit model selection on validation and 429 errors", async () => {
      const fake = fakeHost({
        turn: () => ({ status: "error", lastMessage: null, error: "HTTP 429" }),
      });
      const result = await run(
        fake,
        `return [
          await agent("Missing explicit model", { provider: "claude", model: "missing", effort: "low" }),
          await agent("Explicit model matches the default", { model: "claude/claude-haiku-5-5" }),
          await agent("Explicit provider matches the default", { provider: "claude" }),
        ];`,
      );
      expect(result).toEqual({ value: [null, null, null], created: 2, spent: 0 });
      expect(fake.children.map((child) => [child.request.providerModel, child.archives])).toEqual([
        ["claude/claude-haiku-5-5", 1],
        ["claude/claude-haiku-5-5", 1],
      ]);
      const text = fake.notices[0]?.text ?? "";
      expect(text).toMatch(/Model "missing" không hợp lệ/);
      expect(text).toMatch(/HTTP 429/);
      expect(text).not.toMatch(/Đã dùng/);
    });

    it("rejects another provider without a model and conflicting model prefixes", async () => {
      const fake = fakeHost();
      const result = await run(
        fake,
        `return [
          await agent("Missing model override", { provider: "codex" }),
          await agent("Conflicting model prefix", { provider: "codex", model: "claude/claude-haiku-5-5" }),
        ];`,
      );
      expect(result).toEqual({ value: [null, null], created: 0, spent: 0 });
      expect(fake.notices[0]?.text).toMatch(/Cần truyền model cho provider codex/);
      expect(fake.notices[0]?.text).toMatch(/Provider "codex" mâu thuẫn với tiền tố "claude"/);
    });
  });
});
