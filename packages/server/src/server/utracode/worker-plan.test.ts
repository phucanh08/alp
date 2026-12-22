import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUtracodeLibrary } from "./library.js";
import { createWorkerModelResolver } from "./workflow/model-resolver.js";
import { WORKER_MODELS } from "./workflow/test-utils/host.js";
import { resolveTier } from "./opt-in.js";
import {
  planWorker,
  planWorkflowMaker,
  WorkerPlanError,
  type WorkerRequest,
} from "./worker-plan.js";

describe("resolveTier", () => {
  it("is off without a session label or workspace flag when the host default is off", () => {
    const off = { enabledByDefault: false };
    expect(resolveTier({ labels: {}, workspaceMetadata: {}, ...off })).toEqual({ kind: "off" });
    expect(
      resolveTier({ labels: undefined, workspaceMetadata: { utracode: "yes" }, ...off }),
    ).toEqual({ kind: "off" });
  });
  it("opts in through the session label or the workspace flag", () => {
    const off = { enabledByDefault: false };
    expect(
      resolveTier({ labels: { "paseo.utracode": "main" }, workspaceMetadata: undefined, ...off }),
    ).toEqual({ kind: "main" });
    expect(resolveTier({ labels: {}, workspaceMetadata: { utracode: true }, ...off })).toEqual({
      kind: "main",
    });
  });
  it("inherits the host default unless the workspace chose, and an explicit false wins", () => {
    const on = { enabledByDefault: true };
    expect(resolveTier({ labels: {}, workspaceMetadata: undefined, ...on })).toEqual({
      kind: "main",
    });
    expect(resolveTier({ labels: {}, workspaceMetadata: { utracode: "yes" }, ...on })).toEqual({
      kind: "main",
    });
    expect(resolveTier({ labels: {}, workspaceMetadata: { utracode: false }, ...on })).toEqual({
      kind: "off",
    });
    expect(
      resolveTier({ labels: {}, workspaceMetadata: { utracode: true }, enabledByDefault: false }),
    ).toEqual({ kind: "main" });
    // The session label is the user's choice for that agent and outranks a workspace off.
    expect(
      resolveTier({
        labels: { "paseo.utracode": "main" },
        workspaceMetadata: { utracode: false },
        ...on,
      }),
    ).toEqual({ kind: "main" });
  });
  it("derives delegation rights from the worker depth labels", () => {
    const on = { enabledByDefault: true };
    expect(
      resolveTier({ labels: { "paseo.utracode.depth": "2" }, workspaceMetadata: undefined, ...on }),
    ).toEqual({ kind: "worker", depth: 2, canDelegate: true });
    expect(
      resolveTier({ labels: { "paseo.utracode.depth": "3" }, workspaceMetadata: undefined, ...on }),
    ).toEqual({ kind: "worker", depth: 3, canDelegate: false });
    expect(
      resolveTier({
        labels: { "paseo.utracode.depth": "1", "paseo.utracode.no-sub-workers": "true" },
        workspaceMetadata: undefined,
        ...on,
      }),
    ).toEqual({ kind: "worker", depth: 1, canDelegate: false });
  });
});

const models = {
  catalog: {
    listModels: async (provider: string) => WORKER_MODELS[provider] ?? [],
    availableProviders: async () => new Set(["codex", "claude"]),
  },
  resolve: createWorkerModelResolver(),
};

describe("planWorker", () => {
  let home: string;
  let repo: string;
  beforeAll(async () => {
    home = await createTempDir("utracode-plan-home-", { cleanup: "manual" });
    repo = await createTempDir("utracode-plan-repo-", { cleanup: "manual" });
  });
  afterAll(async () => {
    await removeTempDir(home);
    await removeTempDir(repo);
  });
  const library = () => createUtracodeLibrary({ alpHome: home });
  const main = { kind: "main" } as const;
  const plan = (
    request: WorkerRequest,
    caller: Parameters<typeof planWorker>[0]["caller"] = main,
  ) => planWorker({ library: library(), cwd: repo, caller, request, models });

  it("uses the workflow's lead agent defaults and adds the roster and tier text", async () => {
    const result = await plan({
      title: "Add export",
      task: "Build it",
      workflow: "utracode:brainstorm",
    });
    expect(result.providerModel).toMatch(/^(claude|codex)\//);
    expect(result.labels).toEqual({ "paseo.utracode": "worker", "paseo.utracode.depth": "1" });
    expect(result.prompt).toContain("## Workflow utracode:brainstorm");
    expect(result.prompt).toContain("## Team");
    expect(result.systemPrompt).toContain("Bạn là Worker tầng 1");
    expect(result.systemPrompt).toContain("[CẦN QUYẾT ĐỊNH]");
    expect(result.title).toBe("Add export");
  });

  it("preloads the skills an agent and its workflow name, and refuses a missing one", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const put = async (relative: string, text: string) => {
      await mkdir(path.dirname(path.join(repo, relative)), { recursive: true });
      await writeFile(path.join(repo, relative), text);
    };
    await put(
      ".alp/skills/house-style/SKILL.md",
      "---\nname: house-style\ndescription: Our code style\n---\n\nUse tabs, never spaces.\n",
    );
    await put(".alp/skills/house-style/references/naming.md", "Name things well.");
    await put(
      ".alp/skills/release-notes/SKILL.md",
      "---\nname: release-notes\ndescription: Notes\n---\n\nWrite the notes last.\n",
    );
    await put(
      ".alp/agents/styled/AGENT.md",
      "---\nname: styled\ndescription: Styled agent\nmode: auto\nprovider: claude\nmodel: claude-sonnet-5-5\neffort: medium\nskills: house-style\n---\n\n# Styled\n\nDo it in style.\n",
    );
    await put(
      ".alp/workflows/ship-styled.md",
      "---\ndescription: Ship\nagent: styled\nskills: [release-notes, house-style]\n---\n\nShip it.\n",
    );
    const result = await plan({ title: "t", task: "x", workflow: "ship-styled" });
    expect(result.providerModel).toBe("claude/claude-sonnet-5-5");
    expect(result.systemPrompt).toContain("## Skills của vai trò");
    expect(result.systemPrompt).toContain("Use tabs, never spaces.");
    expect(result.systemPrompt).toContain("Write the notes last.");
    expect(result.systemPrompt).toContain("- references/naming.md");
    expect(result.systemPrompt.match(/### house-style/g)).toHaveLength(1);

    await put(
      ".alp/agents/broken-skills/AGENT.md",
      "---\nname: broken-skills\ndescription: Missing skill\nmode: auto\nprovider: claude\nmodel: claude-sonnet-5-5\neffort: medium\nskills: [nowhere]\n---\n\nBody.\n",
    );
    await expect(plan({ title: "t", task: "x", agent: "broken-skills" })).rejects.toThrow(
      /no skill "nowhere"/,
    );
  });

  it("resolves a family at launch and preserves a caller's full model ID", async () => {
    const request = { title: "t", task: "x", effort: "high" };
    const latest = await plan({ ...request, model: "codex/astra" });
    expect(latest.providerModel).toBe("codex/gpt-6.3-astra");
    const pinned = await plan({ ...request, model: "codex/gpt-6.2-astra" });
    expect(pinned.providerModel).toBe("codex/gpt-6.2-astra");
  });

  it.each([
    ["codex", "sol", "gpt-6.9-sol", "gpt-6.10-sol"],
    ["codex", "astra", "gpt-6-astra", "gpt-6.3-astra"],
    ["codex", "luna", "gpt-5.6-luna", "gpt-6-luna"],
    ["codex", "terra", "gpt-6-terra", "gpt-6.1-terra"],
    ["claude", "opus", "claude-opus-5-9", "claude-opus-5-10"],
    ["claude", "sonnet", "claude-sonnet-5-5", "claude-sonnet-5-6"],
    ["claude", "haiku", "claude-haiku-4-5", "claude-haiku-5-5"],
    ["claude", "fable", "claude-fable-5", "claude-fable-5-2"],
  ])("picks the newest selectable %s/%s on each launch", async (provider, family, older, newer) => {
    const old = { id: older, thinkingOptionIds: ["medium"], isDefault: true };
    let entries = [old];
    const catalog = { ...models.catalog, listModels: async () => entries };
    const resolve = createWorkerModelResolver();
    expect((await resolve(catalog, provider, family)).config?.model).toBe(older);
    entries = [{ ...old, id: newer, isDefault: false }, old];
    expect((await resolve(catalog, provider, family)).config?.model).toBe(newer);
  });

  it("refuses an absent family or pin even with a provider default", async () => {
    const catalog = {
      ...models.catalog,
      listModels: async () => [
        { id: "gpt-6.3-astra", legacy: true, thinkingOptionIds: ["medium"] },
        { id: "gpt-6.4-astra", isSelectable: false, thinkingOptionIds: ["medium"] },
        { id: "gpt-7-astra-preview", thinkingOptionIds: ["medium"] },
        { id: "gpt-6.2-sol", isDefault: true, thinkingOptionIds: ["medium"] },
      ],
    };
    const resolve = createWorkerModelResolver();
    const withDefault = (model: string) =>
      resolve(catalog, undefined, undefined, undefined, {
        defaults: { provider: "codex", model },
      });
    expect((await withDefault("astra")).error).toContain('dòng "astra" của codex');
    expect((await withDefault("gpt-6.1-sol")).error).toContain('Model "gpt-6.1-sol" không hợp lệ');
  });

  it("maps the agent mode to the provider's mode id and drops an effort that belongs to another provider", async () => {
    const claude = await plan({ title: "t", task: "x", agent: "implementer" });
    expect(claude).toMatchObject({
      providerModel: "claude/claude-sonnet-5-6",
      thinkingOptionId: "medium",
      modeId: "auto",
    });
    const codex = await plan({
      title: "t",
      task: "x",
      agent: "implementer",
      provider: "codex",
      model: "gpt-6.2-sol",
      effort: "medium",
    });
    expect(codex).toMatchObject({
      providerModel: "codex/gpt-6.2-sol",
      modeId: "auto-review",
      thinkingOptionId: "medium",
    });
    // A profile needs an effort for another provider; it is not carried over silently.
    await expect(
      plan({
        title: "t",
        task: "x",
        agent: "implementer",
        provider: "codex",
        model: "gpt-6.2-sol",
      }),
    ).rejects.toThrow(/effort/);
  });

  it("validates the model and lists valid choices when it is wrong", async () => {
    await expect(plan({ title: "t", task: "x" })).rejects.toThrow(WorkerPlanError);
    await expect(
      plan({ title: "t", task: "x", provider: "claude", model: "no-such-model", effort: "low" }),
    ).rejects.toThrow(/không hợp lệ/);
    const ok = await plan({
      title: "Find usages",
      task: "x",
      provider: "claude",
      model: "claude-haiku-5-5",
      effort: "low",
    });
    expect(ok.title).toBe("Find usages · haiku-5-5");
    expect(ok.modeId).toBe("auto");
  });

  it("switches an unusable default model and says so", async () => {
    const result = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "t", task: "x", agent: "explorer" },
      models: {
        ...models,
        catalog: { ...models.catalog, availableProviders: async () => new Set(["codex"]) },
      },
    });
    expect(result.providerModel).toMatch(/^codex\//);
    expect(result.notice).toMatch(
      /Đã dùng codex\/.+ thay cho claude\/haiku vì provider claude không khả dụng/,
    );
  });

  it("blocks the tools a role does not list for Claude and keeps Codex to the prompt note", async () => {
    const claude = await plan({ title: "t", task: "x", agent: "explorer" });
    const blocked = claude.providerOptions?.disallowedTools ?? [];
    expect(blocked).toEqual(expect.arrayContaining(["Write", "Edit"]));
    expect(blocked).not.toContain("Read");
    expect(blocked).not.toContain("ToolSearch");
    const codex = await plan({
      title: "t",
      task: "x",
      agent: "explorer",
      provider: "codex",
      model: "gpt-6.2-sol",
      effort: "low",
    });
    expect(codex.providerOptions).toBeUndefined();
    expect(codex.systemPrompt).toContain("Không dùng các công cụ tương đương");
  });

  it("numbers the child tier from the caller and refuses past the last tier", async () => {
    const child = await plan(
      { title: "t", task: "x", agent: "explorer" },
      { kind: "worker", depth: 2, canDelegate: true },
    );
    expect(child.labels["paseo.utracode.depth"]).toBe("3");
    expect(child.systemPrompt).toContain("không tạo agent con");
    await expect(
      plan(
        { title: "t", task: "x", agent: "explorer" },
        { kind: "worker", depth: 3, canDelegate: false },
      ),
    ).rejects.toThrow(/tier 3 Worker/);
  });

  it("records allowSubWorkers=false on the child", async () => {
    const result = await plan({ title: "t", task: "x", agent: "explorer", allowSubWorkers: false });
    expect(result.labels["paseo.utracode.no-sub-workers"]).toBe("true");
    expect(result.systemPrompt).toContain("không tạo agent con");
  });

  it("fails clearly for an unknown agent or workflow", async () => {
    await expect(plan({ title: "t", task: "x", agent: "nope" })).rejects.toThrow(
      /There is no agent "nope"/,
    );
    await expect(plan({ title: "t", task: "x", workflow: "utracode:nope" })).rejects.toThrow(
      /There is no workflow/,
    );
  });

  it("forks the caller's conversation and model, and refuses fork with agent or workflow", async () => {
    const forked = await planWorker({
      library: library(),
      cwd: repo,
      caller: main,
      request: { title: "Side task", task: "Do it", fork: true },
      models,
      fork: {
        defaults: { provider: "claude", model: "claude-sonnet-5-5", effort: "medium" },
        context: "## Context fork từ agent cha\n[Người dùng] hello",
      },
    });
    expect(forked.providerModel).toBe("claude/claude-sonnet-5-5");
    expect(forked.prompt).toContain("Do it\n\n## Context fork từ agent cha");
    await expect(plan({ title: "t", task: "x", fork: true, agent: "explorer" })).rejects.toThrow(
      /fork dùng vai trò Worker động/,
    );
  });

  it("plans a WorkFlow Maker that reads but cannot delegate, with the catalog attached", async () => {
    const result = await planWorkflowMaker({
      library: library(),
      cwd: repo,
      task: "Find a review workflow",
      allowCreation: false,
      request: {},
      models,
    });
    expect(result.providerModel).toBe("claude/claude-sonnet-5-6");
    expect(result.labels).toMatchObject({
      "paseo.utracode.depth": "3",
      "paseo.utracode.maker": "true",
    });
    expect(result.prompt).toContain("Chỉ đọc các nguồn hiện có.");
    expect(result.prompt).toContain("### utracode:code-review");
    expect(result.systemPrompt).toContain("Nội dung mẫu dự phòng");
    expect(result.providerOptions?.disallowedTools).toContain("Bash");
  });
});
