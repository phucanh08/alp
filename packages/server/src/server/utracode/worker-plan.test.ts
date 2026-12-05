import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUtracodeLibrary } from "./library.js";
import { resolveTier } from "./opt-in.js";
import { planWorker, WorkerPlanError } from "./worker-plan.js";

describe("resolveTier", () => {
  it("is off without a session label or workspace metadata", () => {
    expect(resolveTier({ labels: {}, workspaceMetadata: {} })).toEqual({ kind: "off" });
    expect(resolveTier({ labels: undefined, workspaceMetadata: { utracode: "yes" } })).toEqual({
      kind: "off",
    });
  });
  it("opts in through the session label or the workspace flag", () => {
    expect(
      resolveTier({ labels: { "paseo.utracode": "main" }, workspaceMetadata: undefined }),
    ).toEqual({ kind: "main" });
    expect(resolveTier({ labels: {}, workspaceMetadata: { utracode: true } })).toEqual({
      kind: "main",
    });
  });
  it("derives delegation rights from the worker depth labels", () => {
    expect(
      resolveTier({ labels: { "paseo.utracode.depth": "2" }, workspaceMetadata: undefined }),
    ).toEqual({ kind: "worker", depth: 2, canDelegate: true });
    expect(
      resolveTier({ labels: { "paseo.utracode.depth": "3" }, workspaceMetadata: undefined }),
    ).toEqual({ kind: "worker", depth: 3, canDelegate: false });
    expect(
      resolveTier({
        labels: { "paseo.utracode.depth": "1", "paseo.utracode.no-sub-workers": "true" },
        workspaceMetadata: undefined,
      }),
    ).toEqual({ kind: "worker", depth: 1, canDelegate: false });
  });
});

describe("planWorker", () => {
  let home: string;
  let repo: string;
  beforeAll(async () => {
    home = await mkdtemp(path.join(tmpdir(), "utracode-plan-home-"));
    repo = await mkdtemp(path.join(tmpdir(), "utracode-plan-repo-"));
  });
  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });
  const library = () => createUtracodeLibrary({ alpHome: home });
  const main = { kind: "main" } as const;

  it("uses the workflow's lead agent defaults and adds the roster and tier text", async () => {
    const plan = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "Add export", task: "Build it", workflow: "utracode:brainstorm" },
    });
    expect(plan.providerModel).toMatch(/^(claude|codex)\//);
    expect(plan.labels).toEqual({ "paseo.utracode": "worker", "paseo.utracode.depth": "1" });
    expect(plan.prompt).toContain("## Workflow utracode:brainstorm");
    expect(plan.prompt).toContain("## Team");
    expect(plan.systemPrompt).toContain("Bạn là Worker tầng 1");
    expect(plan.systemPrompt).toContain("[CẦN QUYẾT ĐỊNH]");
    expect(plan.title).toBe("Add export");
  });

  it("maps the agent mode to the provider's mode id", async () => {
    const plan = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "t", task: "x", agent: "implementer" },
    });
    expect(plan.providerModel).toBe("claude/claude-sonnet-5-5");
    expect(plan.thinkingOptionId).toBe("medium");
    expect(plan.modeId).toBe("auto");
    const codex = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: {
        title: "t",
        task: "x",
        agent: "implementer",
        provider: "codex",
        model: "gpt-6.2-sol",
      },
    });
    expect(codex.modeId).toBe("auto-review");
    // The Claude effort default is not carried over to another provider.
    expect(codex.thinkingOptionId).toBeUndefined();
  });

  it("requires provider and model for a dynamic Worker", async () => {
    await expect(
      planWorker({
        library: library(),
        cwd: repo,
        caller: main,
        request: { title: "t", task: "x" },
      }),
    ).rejects.toThrow(WorkerPlanError);
    await expect(
      planWorker({
        library: library(),
        cwd: repo,
        caller: main,
        request: { title: "Find usages", task: "x", model: "claude-haiku-5-5" },
      }),
    ).rejects.toThrow(WorkerPlanError);
    const qualified = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "Find usages", task: "x", model: "claude/claude-haiku-5-5" },
    });
    expect(qualified.providerModel).toBe("claude/claude-haiku-5-5");
    const ok = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: {
        title: "Find usages",
        task: "x",
        provider: "claude",
        model: "claude-haiku-5-5",
        effort: "low",
      },
    });
    expect(ok.title).toBe("Find usages · haiku-5-5");
    expect(ok.modeId).toBeUndefined();
  });

  it("numbers the child tier from the caller and refuses past the last tier", async () => {
    const child = await planWorker({
      library: library(),
      cwd: repo,
      caller: { kind: "worker", depth: 2, canDelegate: true },
      request: { title: "t", task: "x", agent: "explorer" },
    });
    expect(child.labels["paseo.utracode.depth"]).toBe("3");
    expect(child.systemPrompt).toContain("không tạo agent con");
    await expect(
      planWorker({
        library: library(),
        cwd: repo,
        caller: { kind: "worker", depth: 3, canDelegate: false },
        request: { title: "t", task: "x", agent: "explorer" },
      }),
    ).rejects.toThrow(/tier 3 Worker/);
  });

  it("records allowSubWorkers=false on the child", async () => {
    const plan = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "t", task: "x", agent: "explorer", allowSubWorkers: false },
    });
    expect(plan.labels["paseo.utracode.no-sub-workers"]).toBe("true");
    expect(plan.systemPrompt).toContain("không tạo agent con");
  });

  it("fails clearly for an unknown agent or workflow", async () => {
    await expect(
      planWorker({
        library: library(),
        cwd: repo,
        caller: main,
        request: { title: "t", task: "x", agent: "nope" },
      }),
    ).rejects.toThrow(/There is no agent "nope"/);
    await expect(
      planWorker({
        library: library(),
        cwd: repo,
        caller: main,
        request: { title: "t", task: "x", workflow: "utracode:nope" },
      }),
    ).rejects.toThrow(/There is no workflow/);
  });
});
