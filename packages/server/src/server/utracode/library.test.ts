import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUtracodeLibrary, resolveHostRoot } from "./library.js";

const AGENT = (extra = "") => `---
name: bug-fixer
displayName: Repo Fixer
description: "Repo definition"
mode: auto
provider: codex
model: gpt-6.2-sol
effort: medium
${extra}---

# Repo fixer

Do the repo thing.
`;

const GUIDE = `---
description: "Custom workflow"
agent: planner
---

# Custom

Steps.
`;

describe("UtraCode library", () => {
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "utracode-home-"));
    repo = await mkdtemp(path.join(tmpdir(), "utracode-repo-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  async function write(root: string, relative: string, text: string) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }

  it("serves the bundled agents and workflows with no repo or host files", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    const agent = await library.resolveAgent("implementer", repo);
    expect(agent?.source).toBe("bundled");
    expect(agent?.definition).toMatchObject({ provider: "claude", mode: "auto" });
    const guide = await library.resolveGuide("implement-feature", repo);
    expect(guide?.guide.agent).toBe("implementer");
    expect((await library.listGuides(repo)).map((entry) => entry.id)).toContain("code-review");
  });

  it("prefers the project agent over the host agent over the bundled one", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(home, "utracode/agents/bug-fixer/AGENT.md", AGENT().replace("Repo", "Host"));
    expect((await library.resolveAgent("bug-fixer", repo))?.source).toBe("host");
    await write(repo, ".alp/agents/bug-fixer/AGENT.md", AGENT());
    const resolved = await library.resolveAgent("bug-fixer", repo);
    expect(resolved?.source).toBe("repo");
    expect(resolved?.definition.name).toBe("Repo Fixer");
  });

  it("rejects a project agent that asks for mode bypass", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(
      repo,
      ".alp/agents/bug-fixer/AGENT.md",
      AGENT().replace("mode: auto", "mode: bypass"),
    );
    await expect(library.resolveAgent("bug-fixer", repo)).rejects.toThrow(/cannot use mode bypass/);
  });

  it("fails on a malformed project agent instead of falling back to the bundled one", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, ".alp/agents/bug-fixer/AGENT.md", "no metadata");
    await expect(library.resolveAgent("bug-fixer", repo)).rejects.toThrow(
      /Invalid project agent bug-fixer/,
    );
  });

  it("refuses symbolic links in the project layer", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, "outside/AGENT.md", AGENT());
    await mkdir(path.join(repo, ".alp/agents/bug-fixer"), { recursive: true });
    await symlink(
      path.join(repo, "outside/AGENT.md"),
      path.join(repo, ".alp/agents/bug-fixer/AGENT.md"),
    );
    await expect(library.resolveAgent("bug-fixer", repo)).rejects.toThrow(/symbolic link/);
  });

  it("refuses a project .alp directory that is itself a symbolic link", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, "elsewhere/agents/bug-fixer/AGENT.md", AGENT());
    await symlink(path.join(repo, "elsewhere"), path.join(repo, ".alp"));
    await expect(library.resolveAgent("bug-fixer", repo)).rejects.toThrow(/resolves outside/);
  });

  it("reads the project layer from the project root when the agent runs in a worktree", async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), "utracode-worktree-"));
    try {
      const library = createUtracodeLibrary({
        alpHome: home,
        resolveProjectRoot: async (cwd) => (cwd === worktree ? repo : undefined),
      });
      await write(repo, ".alp/agents/bug-fixer/AGENT.md", AGENT());
      await write(repo, ".alp/workflows/custom.md", GUIDE);
      await write(repo, ".alp/workflows/flow.workflow.js", "export const meta = {};\n");
      expect((await library.resolveAgent("bug-fixer", worktree))?.source).toBe("repo");
      expect((await library.resolveGuide("custom", worktree))?.source).toBe("repo");
      expect(await library.listProjectAgentIds(worktree)).toEqual(["bug-fixer"]);
      expect(await library.projectScript("flow", worktree)).toContain("export const meta");
      expect(await library.listScripts(worktree)).toContainEqual({ id: "flow", source: "repo" });
      expect(await library.projectRoot(worktree)).toBe(repo);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  // COMPAT(utracode-repo-dir): remove with the legacy .utracode fallback.
  it("still reads the legacy .utracode directory, after .alp", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, ".utracode/agents/bug-fixer/AGENT.md", AGENT());
    await write(repo, ".utracode/workflows/legacy.md", GUIDE);
    expect((await library.resolveAgent("bug-fixer", repo))?.definition.name).toBe("Repo Fixer");
    expect((await library.listGuides(repo)).find((guide) => guide.id === "legacy")?.source).toBe(
      "repo",
    );
    await write(repo, ".alp/agents/bug-fixer/AGENT.md", AGENT().replace("Repo Fixer", "Alp Fixer"));
    expect((await library.resolveAgent("bug-fixer", repo))?.definition.name).toBe("Alp Fixer");
  });

  it("keeps using plugin-data/utracode until the native directory has host-layer content", async () => {
    await write(home, "plugin-data/utracode/workflows/custom.md", GUIDE);
    expect(await resolveHostRoot(home)).toBe(path.join(home, "plugin-data", "utracode"));
    const library = createUtracodeLibrary({ alpHome: home });
    expect((await library.resolveGuide("custom", repo))?.source).toBe("host");
    await mkdir(path.join(home, "utracode", "runs"), { recursive: true });
    expect(await resolveHostRoot(home)).toBe(path.join(home, "plugin-data", "utracode"));
    await write(home, "utracode/workflows/own.md", GUIDE);
    expect(await resolveHostRoot(home)).toBe(path.join(home, "utracode"));
  });

  it("utracode:<id> skips the project copy; a bare id prefers it and inlines it", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(
      repo,
      ".alp/workflows/code-review.md",
      GUIDE.replace("Custom workflow", "Project review"),
    );
    const bare = await library.attachWorkflow("code-review", repo);
    expect(bare.fromLibrary).toBe(false);
    expect(bare.prompt).toContain("## Workflow code-review (.alp/workflows/code-review.md)");
    expect(bare.prompt).toContain("Steps.");
    expect(bare.prompt).not.toContain("Project review");
    const qualified = await library.attachWorkflow("utracode:code-review", repo);
    expect(qualified.fromLibrary).toBe(true);
    expect(qualified.prompt).toContain("## Workflow utracode:code-review");
  });

  it("reads a workflow path only inside the workspace", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, "docs/flow.md", GUIDE);
    const inside = await library.attachWorkflow("docs/flow.md", repo);
    expect(inside).toMatchObject({ agentId: "planner", fromLibrary: false });
    await expect(library.attachWorkflow("../flow.md", repo)).rejects.toThrow(
      /outside the workspace/,
    );
  });

  it("lists, then reads, references from the first layer that has files", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    const bundled = await library.references("implementer", repo);
    expect(bundled?.source).toBe("bundled");
    expect(bundled?.files).toContain("writer-rules.md");
    expect(await library.readReference("implementer", "writer-rules.md", repo)).toContain("commit");
    await write(repo, ".alp/agents/implementer/references/mine.md", "repo reference");
    const repoRefs = await library.references("implementer", repo);
    expect(repoRefs).toEqual({ source: "repo", files: ["mine.md"] });
    expect(await library.readReference("implementer", "mine.md", repo)).toBe("repo reference");
    expect(await library.readReference("implementer", "writer-rules.md", repo)).toBeUndefined();
    expect(await library.readReference("implementer", "../AGENT.md", repo)).toBeUndefined();
  });
});
