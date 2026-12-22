import * as fs from "node:fs/promises";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "../workspace-registry.js";
import { combineLaunchPrompts, createProjectMemoryLaunchPrompts } from "./launch-prompts.js";
import { legacyProjectTopicFile, migrateLegacyBotMemory } from "./bot-migration.js";
import {
  PROJECT_MEMORY_FILE_BYTE_LIMIT,
  buildProjectMemoryPrompt,
  deleteProjectMemoryFile,
  readProjectMemoryFile,
  readProjectMemorySnapshot,
  resolveProjectMemoryLocation,
  parseProjectMemoryTopic,
  truncateProjectMemoryIndex,
  writeProjectMemoryIndex,
  writeProjectMemoryTopic,
  type ProjectMemoryLocation,
} from "./project-memory.js";

const lintMeta = { name: "Lint after changes", description: "Always run lint after every change" };

let tempRoot: string;
let rootPath: string;
let location: ProjectMemoryLocation;

const logger = pino({ level: "silent" });

function registries(input: { rootPath: string }) {
  const workspaces = new Map<string, Pick<PersistedWorkspaceRecord, "projectId" | "metadata">>([
    ["ws-main", { projectId: "prj-1" }],
    ["ws-worktree", { projectId: "prj-1" }],
    ["ws-utracode-off", { projectId: "prj-1", metadata: { utracode: false } }],
  ]);
  const projects = new Map<string, Pick<PersistedProjectRecord, "projectId" | "rootPath">>([
    ["prj-1", { projectId: "prj-1", rootPath: input.rootPath }],
  ]);
  return {
    workspaces: {
      get: async (id: string) => (workspaces.get(id) ?? null) as PersistedWorkspaceRecord | null,
    },
    projects: {
      get: async (id: string) => (projects.get(id) ?? null) as PersistedProjectRecord | null,
    },
    enabledByDefault: async () => true,
  };
}

beforeEach(async () => {
  tempRoot = await createTempDir("alp-project-memory-", { cleanup: "manual" });
  rootPath = path.join(tempRoot, "repo");
  await fs.mkdir(rootPath, { recursive: true });
  location = { projectId: "prj-1", rootPath, dir: path.join(rootPath, ".alp", "memory") };
});

afterEach(async () => {
  await removeTempDir(tempRoot);
});

describe("project memory location", () => {
  test("every workspace of a project resolves to .alp/memory in the project root", async () => {
    const { workspaces, projects } = registries({ rootPath });
    const base = { labels: undefined, enabledByDefault: true, workspaces, projects };
    const fromMain = await resolveProjectMemoryLocation({ ...base, workspaceId: "ws-main" });
    const fromWorktree = await resolveProjectMemoryLocation({
      ...base,
      workspaceId: "ws-worktree",
    });
    expect(fromMain).toEqual(location);
    expect(fromWorktree).toEqual(location);
  });

  test("an unknown workspace has no project memory", async () => {
    const { workspaces, projects } = registries({ rootPath });
    await expect(
      resolveProjectMemoryLocation({
        workspaceId: "missing",
        labels: undefined,
        enabledByDefault: true,
        workspaces,
        projects,
      }),
    ).resolves.toBeNull();
  });

  test("memory follows UtraCode: off for an opted-out workspace or an off host default", async () => {
    const { workspaces, projects } = registries({ rootPath });
    const resolve = (input: {
      workspaceId: string;
      enabledByDefault: boolean;
      labels?: Record<string, string>;
    }) =>
      resolveProjectMemoryLocation({
        labels: input.labels,
        workspaceId: input.workspaceId,
        enabledByDefault: input.enabledByDefault,
        workspaces,
        projects,
      });
    await expect(
      resolve({ workspaceId: "ws-utracode-off", enabledByDefault: true }),
    ).resolves.toBeNull();
    await expect(resolve({ workspaceId: "ws-main", enabledByDefault: false })).resolves.toBeNull();
    await expect(
      resolve({
        workspaceId: "ws-utracode-off",
        enabledByDefault: true,
        labels: { "paseo.utracode": "main" },
      }),
    ).resolves.toEqual(location);
    await expect(
      resolve({
        workspaceId: "ws-main",
        enabledByDefault: false,
        labels: { "paseo.utracode.depth": "1" },
      }),
    ).resolves.toEqual(location);
  });
});

describe("project memory files", () => {
  test("a project without a memory folder has an empty memory", async () => {
    await expect(readProjectMemorySnapshot(location)).resolves.toEqual({ index: null, topics: [] });
  });

  test("topic files start with a metadata header, then the body", async () => {
    await writeProjectMemoryTopic(location, "lint.md", {
      meta: { ...lintMeta, metadata: { type: "rule" } },
      body: "Run `npm run lint` after every change.\n",
    });
    await expect(readProjectMemoryFile(location, "lint.md")).resolves.toBe(
      [
        "---",
        "name: Lint after changes",
        "description: Always run lint after every change",
        "metadata:",
        "  type: rule",
        "---",
        "",
        "Run `npm run lint` after every change.",
        "",
      ].join("\n"),
    );
  });

  test("the snapshot carries the index and topic metadata, never topic bodies", async () => {
    await writeProjectMemoryIndex(location, "- [Lint](lint.md): run lint\n");
    await writeProjectMemoryTopic(location, "lint.md", { meta: lintMeta, body: "secret body" });
    const snapshot = await readProjectMemorySnapshot(location);
    expect(snapshot).toEqual({
      index: { content: "- [Lint](lint.md): run lint\n", truncated: false },
      topics: [{ file: "lint.md", status: "ok", ...lintMeta }],
    });
    expect(JSON.stringify(snapshot)).not.toContain("secret body");
  });

  test("a topic without a readable header is listed with the problem", async () => {
    await fs.mkdir(location.dir, { recursive: true });
    await fs.writeFile(path.join(location.dir, "bare.md"), "no header");
    await fs.writeFile(path.join(location.dir, "half.md"), "---\nname: Only a name\n---\nbody");
    const { topics } = await readProjectMemorySnapshot(location);
    expect(topics).toEqual([
      { file: "bare.md", status: "invalid", problem: expect.stringMatching(/missing the ---/) },
      { file: "half.md", status: "invalid", problem: expect.stringMatching(/description/) },
    ]);
  });

  test("a topic write needs a name and a single-line description", async () => {
    await expect(
      writeProjectMemoryTopic(location, "x.md", { meta: { name: "X" }, body: "b" }),
    ).rejects.toThrow(/needs a name and a description/);
    await expect(
      writeProjectMemoryTopic(location, "x.md", {
        meta: { name: "X", description: "two\nlines" },
        body: "b",
      }),
    ).rejects.toThrow(/single line/);
    await expect(
      writeProjectMemoryTopic(location, "MEMORY.md", { meta: lintMeta, body: "b" }),
    ).rejects.toThrow(/index, not a topic/);
  });

  test("parsing reads back what formatting wrote", async () => {
    await writeProjectMemoryTopic(location, "lint.md", {
      meta: { ...lintMeta, metadata: { type: "rule", tags: ["ci"] } },
      body: "Body line\n",
    });
    const parsed = parseProjectMemoryTopic(await readProjectMemoryFile(location, "lint.md"));
    expect(parsed).toEqual({
      status: "ok",
      meta: { ...lintMeta, metadata: { type: "rule", tags: ["ci"] } },
      body: "\nBody line\n",
    });
  });

  test("the first write keeps the memory folder out of git", async () => {
    await writeProjectMemoryTopic(location, "style.md", { meta: lintMeta, body: "x" });
    await expect(fs.readFile(path.join(location.dir, ".gitignore"), "utf8")).resolves.toBe("*\n");
    await fs.writeFile(path.join(location.dir, ".gitignore"), "custom\n");
    await writeProjectMemoryIndex(location, "y");
    await expect(fs.readFile(path.join(location.dir, ".gitignore"), "utf8")).resolves.toBe(
      "custom\n",
    );
  });

  test("non-Markdown and hidden entries are not memory files", async () => {
    await fs.mkdir(location.dir, { recursive: true });
    await fs.writeFile(path.join(location.dir, "notes.txt"), "x");
    await fs.writeFile(path.join(location.dir, ".draft.md"), "x");
    await writeProjectMemoryTopic(location, "style.md", { meta: lintMeta, body: "x" });
    await expect(readProjectMemorySnapshot(location)).resolves.toEqual({
      index: null,
      topics: [{ file: "style.md", status: "ok", ...lintMeta }],
    });
  });

  test("file names cannot leave the memory folder", async () => {
    for (const file of ["../escape.md", "sub/dir.md", "notes.txt", ".hidden.md", ""]) {
      await expect(
        writeProjectMemoryTopic(location, file, { meta: lintMeta, body: "x" }),
      ).rejects.toThrow(/Invalid memory file name/);
    }
  });

  test("a file over the size limit is rejected", async () => {
    await expect(
      writeProjectMemoryIndex(location, "a".repeat(PROJECT_MEMORY_FILE_BYTE_LIMIT + 1)),
    ).rejects.toThrow(/limit/);
  });

  test("topic files can be deleted, the index cannot", async () => {
    await writeProjectMemoryIndex(location, "index");
    await writeProjectMemoryTopic(location, "old.md", { meta: lintMeta, body: "stale" });
    await deleteProjectMemoryFile(location, "old.md");
    await expect(readProjectMemoryFile(location, "old.md")).rejects.toThrow(/does not exist/);
    await expect(deleteProjectMemoryFile(location, "MEMORY.md")).rejects.toThrow(
      /cannot be deleted/,
    );
  });

  test("a symlinked memory folder is refused", async () => {
    const outside = path.join(tempRoot, "outside");
    await fs.mkdir(outside, { recursive: true });
    await fs.mkdir(path.join(rootPath, ".alp"), { recursive: true });
    await fs.symlink(outside, location.dir);
    await expect(writeProjectMemoryIndex(location, "x")).rejects.toThrow(/symlink/);
    await expect(readProjectMemorySnapshot(location)).rejects.toThrow(/symlink/);
    await expect(fs.readdir(outside)).resolves.toEqual([]);
  });

  test("a symlinked memory file is refused", async () => {
    const secret = path.join(tempRoot, "secret.md");
    await fs.writeFile(secret, "secret");
    await fs.mkdir(location.dir, { recursive: true });
    await fs.symlink(secret, path.join(location.dir, "leak.md"));
    await expect(readProjectMemoryFile(location, "leak.md")).rejects.toThrow(/symlink/);
  });
});

describe("project memory index", () => {
  test("an index over 200 lines is cut and marked truncated", () => {
    const content = Array.from({ length: 250 }, (_, i) => `- line ${i}`).join("\n");
    const result = truncateProjectMemoryIndex(content);
    expect(result.truncated).toBe(true);
    expect(result.content.split("\n")).toHaveLength(200);
    expect(result.content.endsWith("- line 199")).toBe(true);
  });

  test("an index over 25 KB is cut without a broken character", () => {
    const result = truncateProjectMemoryIndex("ệ".repeat(10_000));
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content, "utf8")).toBeLessThanOrEqual(25 * 1024);
    expect(result.content).not.toContain("�");
  });
});

describe("project memory prompt", () => {
  test("includes the index and each topic's metadata, not its body", () => {
    const prompt = buildProjectMemoryPrompt(location, {
      index: { content: "- [Release](release.md): Friday", truncated: false },
      topics: [
        {
          file: "release.md",
          status: "ok",
          name: "Release day",
          description: "Releases ship on Friday",
          metadata: { type: "decision" },
        },
        { file: "bare.md", status: "invalid", problem: "missing the --- metadata header" },
      ],
    });
    expect(prompt).toContain(location.dir);
    expect(prompt).toContain("- [Release](release.md): Friday");
    expect(prompt).toContain(
      '- release.md | Release day: Releases ship on Friday {"type":"decision"}',
    );
    expect(prompt).toContain(
      "- bare.md: (metadata header unreadable: missing the --- metadata header",
    );
    expect(prompt).toContain("read_project_memory only for the topics");
  });

  test("an empty memory tells the agent how to start one", () => {
    const prompt = buildProjectMemoryPrompt(location, { index: null, topics: [] });
    expect(prompt).toContain("The memory is empty. Create MEMORY.md");
  });
});

describe("project memory launch prompts", () => {
  test("interactive agents in a project workspace get the memory index", async () => {
    await writeProjectMemoryIndex(location, "- [Style](style.md): reply in Vietnamese");
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    const contribution = await launchPrompts({
      labels: undefined,
      workspaceId: "ws-worktree",
      purpose: "interactive",
    });
    expect(contribution?.prompts).toHaveLength(1);
    expect(contribution?.prompts[0]).toContain("reply in Vietnamese");
  });

  test("agents without a workspace and non-interactive opens get nothing", async () => {
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    await expect(
      launchPrompts({ labels: undefined, workspaceId: null, purpose: "interactive" }),
    ).resolves.toBeNull();
    await expect(
      launchPrompts({ labels: undefined, workspaceId: "ws-main", purpose: "history" }),
    ).resolves.toBeNull();
  });

  test("a workspace with UtraCode off gets no memory prompt", async () => {
    await writeProjectMemoryIndex(location, "- note");
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    await expect(
      launchPrompts({ labels: undefined, workspaceId: "ws-utracode-off", purpose: "interactive" }),
    ).resolves.toBeNull();
  });

  test("a Bot from an older app keeps its root memory and gets no project memory", async () => {
    await writeProjectMemoryIndex(location, "- note");
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    await expect(
      launchPrompts({
        labels: undefined,
        workspaceId: "ws-main",
        purpose: "interactive",
        metadata: { "alp.bot": "personal-assistant" },
      }),
    ).resolves.toBeNull();
  });

  test("a specialist Bot always uses project memory and never moves a root file in", async () => {
    await fs.writeFile(path.join(rootPath, "MEMORY.md"), "# Not mine\n\n- Name: Stray\n");
    await writeProjectMemoryIndex(location, "# Bot memory\n\n- Name: Ops\n");
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    const contribution = await launchPrompts({
      labels: undefined,
      workspaceId: "ws-utracode-off",
      purpose: "interactive",
      // No `alp.bot.memory` tag: a specialist has no older layout to opt into.
      metadata: { "alp.bot": "specialist", "alp.bot-id": "ops" },
    });
    expect(contribution?.prompts[0]).toContain("- Name: Ops");
    expect(contribution?.prompts[0]).not.toContain("Stray");
    expect(await readProjectMemoryFile(location, "MEMORY.md")).toBe(
      "# Bot memory\n\n- Name: Ops\n",
    );
  });

  test("a Bot tagged for project memory moves its old files in once, and keeps them on disk", async () => {
    await fs.writeFile(
      path.join(rootPath, "MEMORY.md"),
      "# Bot memory\n\n- Name: Cafe\n\n## About you\n- likes tea\n",
    );
    await fs.mkdir(path.join(rootPath, "projects"));
    await fs.writeFile(
      path.join(rootPath, "projects", "My App.md"),
      "# My App\n\nLives on mac-mini.\n",
    );
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    const bot = {
      labels: undefined,
      workspaceId: "ws-utracode-off",
      purpose: "interactive",
      metadata: { "alp.bot": "personal-assistant", "alp.bot.memory": "project" },
    };
    const contribution = await launchPrompts(bot);
    // Always on: the UtraCode switch of the Bot's workspace does not turn its memory off.
    expect(contribution?.prompts[0]).toContain("- Name: Cafe");
    expect(contribution?.prompts[0]).toContain("- likes tea");
    expect(contribution?.prompts[0]).toContain(
      '- project-my-app.md | Project My App: My App {"type":"project"}',
    );
    const topic = await readProjectMemoryFile(location, "project-my-app.md");
    expect(topic).toContain("Lives on mac-mini.");
    expect(await readProjectMemoryFile(location, "MEMORY.md")).toContain(
      "- [Project My App](project-my-app.md): My App",
    );
    await expect(fs.readFile(path.join(rootPath, "MEMORY.md"), "utf8")).resolves.toContain("Cafe");

    // A second launch does not move anything again, even after the Bot deleted the topic.
    await fs.unlink(path.join(location.dir, "project-my-app.md"));
    await launchPrompts(bot);
    await expect(readProjectMemoryFile(location, "project-my-app.md")).rejects.toThrow(
      /does not exist/,
    );
  });

  test("the move keeps an index the app already wrote", async () => {
    await writeProjectMemoryIndex(location, "# Bot memory\n\n- Name: New\n");
    await fs.writeFile(path.join(rootPath, "MEMORY.md"), "- Name: Old\n");
    const migration = await migrateLegacyBotMemory(location);
    expect(migration).toEqual({ migrated: true, topics: [] });
    expect(await readProjectMemoryFile(location, "MEMORY.md")).toBe(
      "# Bot memory\n\n- Name: New\n",
    );
  });

  test("project notes get a safe topic file name", () => {
    expect(legacyProjectTopicFile("My App.md")).toBe("project-my-app.md");
    expect(legacyProjectTopicFile("../x.md")).toBe("project-x.md");
    expect(legacyProjectTopicFile("!!.md")).toBe("project-unnamed.md");
  });

  test("a memory that cannot be read is reported to the agent instead of blocking launch", async () => {
    await fs.mkdir(path.join(rootPath, ".alp"), { recursive: true });
    await fs.symlink(tempRoot, location.dir);
    const launchPrompts = createProjectMemoryLaunchPrompts({ ...registries({ rootPath }), logger });
    const contribution = await launchPrompts({
      labels: undefined,
      workspaceId: "ws-main",
      purpose: "interactive",
    });
    expect(contribution?.prompts[0]).toMatch(/could not be loaded: .*symlink/);
  });

  test("combined sources keep their order", async () => {
    const combined = combineLaunchPrompts([
      async () => ({ prompts: ["first"], supersedes: ["old"] }),
      async () => null,
      async () => ({ prompts: ["second"], supersedes: [] }),
    ]);
    await expect(
      combined({ labels: undefined, workspaceId: "ws-main", purpose: "interactive" }),
    ).resolves.toEqual({ prompts: ["first", "second"], supersedes: ["old"] });
  });
});
