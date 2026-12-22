import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUtracodeLibrary } from "../library.js";
import type { UtracodeTier } from "../opt-in.js";
import { createRun, readRun, updateRun, writeResult } from "./run-store.js";
import { createWorkflowService, canRunWorkflow, WorkflowToolError } from "./service.js";
import { createFakeHost, type FakeHostOptions } from "./test-utils/host.js";

const selection = JSON.stringify({ provider: "codex", model: "gpt-6.2-sol", effort: "low" });
const main: UtracodeTier = { kind: "main" };

async function until(condition: () => unknown, label: string) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (condition()) return;
    await delay(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe("workflow service", () => {
  let home: string;
  let cwd: string;
  const library = () => createUtracodeLibrary({ alpHome: home });
  const scriptFile = () => join(cwd, "flow.workflow.js");
  const writeScript = (body: string) =>
    writeFile(
      scriptFile(),
      `export const meta = { name: "Flow", description: "Fixture", phases: [] };\n${body}`,
    );
  const caller = (
    id = "caller",
    tier: UtracodeTier = main,
    workspaceId: string | undefined = "ws",
  ) => ({
    id,
    cwd,
    workspaceId,
    tier,
  });
  function service(options?: FakeHostOptions) {
    const fake = createFakeHost({
      lineage: (agentId) =>
        ({
          origin: { workspaceId: "ws", parentId: "lead" },
          lead: { workspaceId: "ws", parentId: "caller" },
          sibling: { workspaceId: "ws", parentId: undefined },
        })[agentId],
      ...options,
    });
    return { fake, workflows: createWorkflowService({ library: library(), host: fake.host }) };
  }
  async function result(runId: string) {
    const dataDir = await library().hostRoot();
    await until(async () => (await readRun(runId, dataDir))?.status !== "running", "run end");
    for (let attempt = 0; attempt < 400; attempt++) {
      const meta = await readRun(runId, dataDir);
      if (meta && meta.status !== "running") return meta;
      await delay(10);
    }
    throw new Error("run did not end");
  }

  beforeEach(async () => {
    home = await createTempDir("utracode-service-home-", { cleanup: "manual" });
    cwd = await createTempDir("utracode-service-cwd-", { cleanup: "manual" });
  });
  afterEach(async () => {
    await removeTempDir(home);
    await removeTempDir(cwd);
  });

  it("lets only Main and tier 1 Workers run workflows", async () => {
    expect(canRunWorkflow({ kind: "off" })).toBe(false);
    expect(canRunWorkflow(main)).toBe(true);
    expect(canRunWorkflow({ kind: "worker", depth: 1, canDelegate: true })).toBe(true);
    expect(canRunWorkflow({ kind: "worker", depth: 2, canDelegate: true })).toBe(false);
    const { workflows, fake } = service();
    await writeScript(`return await agent("x", ${selection});`);
    await expect(
      workflows.run({
        caller: caller("worker3", { kind: "worker", depth: 3, canDelegate: false }),
        scriptPath: scriptFile(),
      }),
    ).rejects.toThrow(/Main và Worker tầng 1/);
    expect(fake.children).toHaveLength(0);
  });

  it("needs a workspace and exactly one of name or scriptPath", async () => {
    const { workflows } = service();
    await expect(
      workflows.run({
        caller: { ...caller(), workspaceId: undefined },
        name: "utracode:review-verify",
      }),
    ).rejects.toThrow(/workspace/);
    await expect(workflows.run({ caller: caller(), name: "a", scriptPath: "b" })).rejects.toThrow(
      /đúng một/,
    );
    await expect(
      workflows.run({ caller: caller(), name: "utracode:no-such-flow" }),
    ).rejects.toThrow(/Không nạp được workflow/);
  });

  it("returns the run id first, then delivers the result to the caller", async () => {
    const { workflows, fake } = service();
    await writeScript(`return await agent("hi", ${selection});`);
    const accepted = await workflows.run({ caller: caller(), scriptPath: scriptFile() });
    expect(accepted.workflow).toBe("Flow");
    expect(fake.notices).toHaveLength(0);
    await fake.noticed;
    expect(fake.notices[0]?.messageId).toBe(accepted.runId);
    expect((await result(accepted.runId)).status).toBe("done");
    const page = await workflows.readWorkflowResult({
      workspaceId: "ws",
      runId: accepted.runId,
      offset: 0,
      limit: 100,
    });
    expect(page).toMatchObject({ chunk: '"hi"', nextOffset: null, totalLength: 4 });
  });

  it("pages a result without splitting surrogate pairs and hides it from other workspaces", async () => {
    const { workflows } = service();
    const dataDir = await library().hostRoot();
    await createRun(
      { runId: "run-pairs", workflow: "w", sourceHash: "h", callerId: "caller", workspaceId: "ws" },
      dataDir,
    );
    await writeResult("run-pairs", "a😀b", dataDir);
    await updateRun("run-pairs", { status: "done" }, dataDir);
    const first = await workflows.readWorkflowResult({
      workspaceId: "ws",
      runId: "run-pairs",
      offset: 0,
      limit: 3,
    });
    expect(first.chunk).toBe('"a');
    const second = await workflows.readWorkflowResult({
      workspaceId: "ws",
      runId: "run-pairs",
      offset: 3,
      limit: 1,
    });
    expect(second.chunk).toBe("😀");
    await expect(
      workflows.readWorkflowResult({
        workspaceId: "other",
        runId: "run-pairs",
        offset: 0,
        limit: 10,
      }),
    ).rejects.toThrow(WorkflowToolError);
    await createRun(
      { runId: "run-live", workflow: "w", sourceHash: "h", callerId: "caller", workspaceId: "ws" },
      dataDir,
    );
    await expect(
      workflows.readWorkflowResult({ workspaceId: "ws", runId: "run-live", offset: 0, limit: 10 }),
    ).rejects.toThrow(/chưa có kết quả/);
  });

  it("marks runs a previous daemon left running as interrupted before the first run", async () => {
    const dataDir = await library().hostRoot();
    await mkdir(dataDir, { recursive: true });
    await createRun(
      { runId: "run-old", workflow: "w", sourceHash: "h", callerId: "caller", workspaceId: "ws" },
      dataDir,
    );
    const { workflows } = service();
    await workflows.whenReady();
    expect((await readRun("run-old", dataDir))?.status).toBe("interrupted");
  });

  it("denies resume to non-ancestors and other workspaces, then waits for the old run to archive before starting", async () => {
    const finish = Promise.withResolvers<void>();
    const releaseArchive = Promise.withResolvers<void>();
    let archiving = false;
    const { workflows, fake } = service({
      async turn({ request }) {
        if (request.prompt === "blocked") await finish.promise;
        return { status: "idle", lastMessage: request.prompt };
      },
      async archive({ request }) {
        if (request.prompt !== "blocked") return;
        archiving = true;
        await releaseArchive.promise;
      },
    });
    try {
      await writeScript(
        `return [await agent("finished", ${selection}), await agent("blocked", ${selection})];`,
      );
      const original = await workflows.run({ caller: caller("origin"), scriptPath: scriptFile() });
      await until(() => fake.children[1]?.waits, "old run to block");

      await expect(
        workflows.run({
          caller: caller("sibling"),
          scriptPath: scriptFile(),
          resumeFromRunId: original.runId,
        }),
      ).rejects.toThrow(/người tạo run hoặc tổ tiên/);
      await expect(
        workflows.run({
          caller: caller("origin", main, "other-ws"),
          scriptPath: scriptFile(),
          resumeFromRunId: original.runId,
        }),
      ).rejects.toThrow(/workspace hiện tại/);
      const dataDir = await library().hostRoot();
      expect((await readRun(original.runId, dataDir))?.status).toBe("running");
      expect(archiving).toBe(false);

      await writeScript(
        `return [await agent("finished", ${selection}), await agent("replacement", ${selection})];`,
      );
      const pending = workflows.run({
        caller: caller("caller"),
        scriptPath: scriptFile(),
        resumeFromRunId: original.runId,
      });
      await until(() => archiving, "old run to begin archiving");
      expect(await Promise.race([pending, delay(50, "still waiting")])).toBe("still waiting");
      expect(fake.children).toHaveLength(2);

      releaseArchive.resolve();
      const resumed = await pending;
      expect(resumed.runId).not.toBe(original.runId);
      expect((await result(resumed.runId)).status).toBe("done");
      const oldMeta = await readRun(original.runId, dataDir);
      expect(oldMeta).toMatchObject({
        status: "aborted",
        error: `Bị huỷ để resume bởi run ${resumed.runId}.`,
      });
      expect(fake.children.map(({ request }) => request.prompt)).toEqual([
        "finished",
        "blocked",
        "replacement",
      ]);
      const superseded = fake.notices.filter(({ recipientId }) => recipientId === "origin");
      expect(superseded).toHaveLength(1);
      expect(superseded[0]?.text).toContain(
        `Run ${original.runId} bị huỷ để resume bởi run ${resumed.runId}`,
      );
    } finally {
      finish.resolve();
      releaseArchive.resolve();
    }
  });

  it("runs the bundled review-verify with separate reviewer and verifier selections", async () => {
    const finding = {
      id: "F1",
      severity: "High",
      location: "fixture.js",
      issue: "Issue",
      evidence: "Diff",
    };
    const { workflows, fake } = service({
      turn: ({ request }) => ({
        status: "idle",
        lastMessage: JSON.stringify(
          request.title === "Review diff"
            ? { findings: [finding] }
            : { verdicts: [{ id: "F1", verdict: "confirmed", evidence: "Test" }] },
        ),
      }),
    });
    const accepted = await workflows.run({
      caller: caller(),
      name: "utracode:review-verify",
      args: {
        scope: "Phạm vi cố định",
        reviewer: { provider: "claude", model: "claude-sonnet-5-5", effort: "high" },
        verifier: { provider: "codex", model: "gpt-6.2-sol", effort: "low" },
      },
    });
    await fake.noticed;
    expect((await result(accepted.runId)).status).toBe("done");
    const [reviewer, verifier] = fake.children.map(({ request }) => request);
    expect(reviewer).toMatchObject({
      providerModel: "claude/claude-sonnet-5-5",
      thinkingOptionId: "high",
    });
    expect(verifier).toMatchObject({ providerModel: "codex/gpt-6.2-sol", thinkingOptionId: "low" });
    expect(verifier?.prompt).toContain(JSON.stringify(finding));
    expect(reviewer?.systemPrompt).toContain(
      "chỉ dùng công cụ tương ứng với: Read, Grep, Glob, Bash",
    );
  });

  it("rejects matching explicit providers for review-verify before spawning an agent", async () => {
    const { workflows, fake } = service();
    const same = { provider: "codex", model: "gpt-6.2-sol", effort: "low" };
    const accepted = await workflows.run({
      caller: caller(),
      name: "utracode:review-verify",
      args: { reviewer: same, verifier: same },
    });
    await fake.noticed;
    const meta = await result(accepted.runId);
    expect(meta.status).toBe("failed");
    expect(meta.error).toMatch(/provider khác reviewer/);
    expect(fake.children).toHaveLength(0);
  });

  it("keeps runs the old plugin stored: listed, intact, and not resumable from the UI", async () => {
    const legacyRun = join(home, "plugin-data", "utracode", "runs", "legacy-run");
    await mkdir(legacyRun, { recursive: true });
    const meta = {
      runId: "legacy-run",
      workflow: "Old flow",
      sourceHash: "abc",
      callerId: "old-main",
      workspaceId: "ws",
      status: "done",
      startedAt: Date.now() - 1000,
      updatedAt: Date.now() - 500,
      endedAt: Date.now() - 500,
      agents: 2,
      inputTokens: 0,
      outputTokens: 0,
    };
    await writeFile(join(legacyRun, "run.json"), JSON.stringify(meta));
    const { workflows } = service();
    await writeScript("return 1;");
    // A native run must not move the host root away from the legacy runs.
    const started = await workflows.run({ caller: caller(), scriptPath: scriptFile() });
    await result(started.runId);
    const listed = await workflows.listRuns("ws");
    expect(listed.map((run) => run.runId)).toEqual(
      expect.arrayContaining(["legacy-run", started.runId]),
    );
    expect(listed.find((run) => run.runId === "legacy-run")).toMatchObject({
      workflow: "Old flow",
      resumable: false,
    });
    await expect(workflows.resume({ workspaceId: "ws", runId: "legacy-run" })).rejects.toThrow(
      /không resume được/,
    );
    expect(JSON.parse(await readFile(join(legacyRun, "run.json"), "utf8"))).toEqual(meta);
  });

  it("lists a workspace's runs with their agents and pending decision, and resumes with the answer", async () => {
    const { workflows, fake } = service();
    await writeScript(
      `const probe = await agent("probe", ${selection});
       if (!args.decisions) return { status: "needs_decision", questions: ["Which branch?"], probe };
       return { answered: args.decisions, probe };`,
    );
    const first = await workflows.run({
      caller: caller(),
      scriptPath: scriptFile(),
      args: { scope: "x" },
    });
    await result(first.runId);
    await until(
      async () => (await workflows.listRuns("ws"))[0]?.decision !== undefined,
      "decision",
    );
    const [listed] = await workflows.listRuns("ws");
    expect(listed).toMatchObject({
      runId: first.runId,
      status: "done",
      resumable: true,
      decision: ["Which branch?"],
      callerId: "caller",
    });
    expect(listed?.agentIds).toHaveLength(1);
    expect(await workflows.listRuns("other-ws")).toEqual([]);

    const resumed = await workflows.resume({
      workspaceId: "ws",
      runId: first.runId,
      decisions: "main",
    });
    expect((await result(resumed.runId)).status).toBe("done");
    // The finished agent step came from the cache, so no second agent was created.
    expect(fake.children).toHaveLength(1);
    const page = await workflows.readWorkflowResult({
      workspaceId: "ws",
      runId: resumed.runId,
      offset: 0,
      limit: 1000,
    });
    expect(JSON.parse(page.chunk)).toEqual({ answered: "main", probe: "probe" });
    await expect(workflows.resume({ workspaceId: "other-ws", runId: first.runId })).rejects.toThrow(
      /workspace hiện tại/,
    );
  });
});
