import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryAdmin, LibraryChangeError } from "./library-admin.js";
import { createUtracodeLibrary } from "./library.js";
import { createUtracodeSessionApi } from "./session-api.js";

const agent = {
  id: "my-agent",
  name: "My Agent",
  notes: "Does one thing",
  mode: "auto" as const,
  provider: "claude" as const,
  model: "claude-sonnet-5-5",
  effort: "medium",
  tools: ["Read", "Grep"],
  disallowedTools: [],
  systemPrompt: "# My agent\n\nDo the thing.",
};

describe("UtraCode library admin", () => {
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "utracode-admin-home-"));
    repo = await mkdtemp(path.join(tmpdir(), "utracode-admin-repo-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  const setup = () => {
    const library = createUtracodeLibrary({ alpHome: home });
    return { library, admin: createLibraryAdmin(library) };
  };

  it("lists the bundled entries and marks what a host copy overrides", async () => {
    const { admin } = setup();
    const before = await admin.summaries(repo);
    expect(before.filter((entry) => entry.kind === "agent").length).toBeGreaterThan(8);
    expect(before.find((entry) => entry.id === "explorer")).toMatchObject({
      source: "bundled",
      overridesBundled: false,
    });
    expect(before.some((entry) => entry.kind === "script" && entry.id === "review-verify")).toBe(
      true,
    );
    expect(before.some((entry) => entry.id === "worker")).toBe(false);

    await admin.apply(
      { op: "save_agent", agent: { ...agent, id: "explorer" }, overwrite: true },
      repo,
    );
    const after = await admin.summaries(repo);
    expect(after.find((entry) => entry.id === "explorer")).toMatchObject({
      source: "host",
      overridesBundled: true,
    });
  });

  it("saves an agent that the library then resolves, and removes it again", async () => {
    const { admin, library } = setup();
    await admin.apply({ op: "save_agent", agent, overwrite: false }, repo);
    const resolved = await library.resolveAgent("my-agent", repo);
    expect(resolved?.source).toBe("host");
    expect(resolved?.definition).toMatchObject({
      name: "My Agent",
      mode: "auto",
      tools: ["Read", "Grep"],
    });
    expect((await admin.getEntry(repo, "agent", "my-agent"))?.agent?.systemPrompt).toContain(
      "Do the thing.",
    );
    await expect(admin.apply({ op: "save_agent", agent, overwrite: false }, repo)).rejects.toThrow(
      /already exists/,
    );
    await admin.apply({ op: "delete", kind: "agent", id: "my-agent" }, repo);
    expect(await library.resolveAgent("my-agent", repo)).toBeUndefined();
    await expect(
      admin.apply({ op: "delete", kind: "agent", id: "my-agent" }, repo),
    ).rejects.toThrow(/no host copy/);
  });

  it("rejects bad ids, reserved ids, conflicting providers and unknown lead agents", async () => {
    const { admin } = setup();
    await expect(
      admin.apply({ op: "save_agent", agent: { ...agent, id: "Bad Id" }, overwrite: true }, repo),
    ).rejects.toThrow(LibraryChangeError);
    await expect(
      admin.apply({ op: "save_agent", agent: { ...agent, id: "worker" }, overwrite: true }, repo),
    ).rejects.toThrow(/is reserved/);
    await expect(
      admin.apply(
        {
          op: "save_agent",
          agent: { ...agent, provider: "codex", model: "claude/claude-sonnet-5-5" },
          overwrite: true,
        },
        repo,
      ),
    ).rejects.toThrow(/conflicts/);
    await expect(
      admin.apply(
        {
          op: "save_guide",
          guide: {
            id: "flow",
            description: "d",
            agent: "no-such-agent",
            team: [],
            content: "# Steps",
          },
          overwrite: true,
        },
        repo,
      ),
    ).rejects.toThrow(/does not exist/);
  });

  it("saves a workflow guide with its team and reads it back without the metadata block", async () => {
    const { admin, library } = setup();
    await admin.apply(
      {
        op: "save_guide",
        guide: {
          id: "flow",
          description: "My flow",
          agent: "planner",
          team: [{ agent: "explorer", role: "Scout", when: "needed" }],
          content: "# Steps\n\n1. Do it.",
        },
        overwrite: false,
      },
      repo,
    );
    const found = await library.resolveGuide("flow", repo);
    expect(found?.guide).toMatchObject({
      agent: "planner",
      team: [{ agent: "explorer", role: "Scout", when: "needed" }],
    });
    const entry = await admin.getEntry(repo, "guide", "flow");
    expect(entry?.guide?.content).toBe("# Steps\n\n1. Do it.");
  });

  it("validates a script before saving it and lists it as a host script", async () => {
    const { admin, library } = setup();
    await expect(
      admin.apply(
        { op: "save_script", script: { id: "bad", content: "return 1;" }, overwrite: true },
        repo,
      ),
    ).rejects.toThrow(/Invalid script/);
    await expect(
      admin.apply(
        {
          op: "save_script",
          script: { id: "bad", content: 'import fs from "fs";\nexport const meta = {};' },
          overwrite: true,
        },
        repo,
      ),
    ).rejects.toThrow(/Invalid script/);
    const good =
      'export const meta = { name: "Mine", description: "Mine", phases: [] };\nreturn 1;';
    await admin.apply(
      { op: "save_script", script: { id: "mine", content: good }, overwrite: false },
      repo,
    );
    expect(await library.customScript("mine")).toBe(good);
    expect((await admin.summaries(repo)).find((entry) => entry.id === "mine")).toMatchObject({
      kind: "script",
      source: "host",
    });
  });

  it("stores disabled providers, refusing unknown names and all providers", async () => {
    const { admin, library } = setup();
    await admin.apply({ op: "set_disabled_providers", providers: ["codex"] }, repo);
    expect(await library.disabledProviders()).toEqual(["codex"]);
    await expect(
      admin.apply({ op: "set_disabled_providers", providers: ["codex", "claude"] }, repo),
    ).rejects.toThrow(/At least one provider/);
    await expect(
      admin.apply({ op: "set_disabled_providers", providers: ["gemini"] }, repo),
    ).rejects.toThrow(/codex or claude/);
    await admin.apply({ op: "set_disabled_providers", providers: [] }, repo);
    expect(await library.disabledProviders()).toEqual([]);
  });

  it("defaults to on, stores the host default, and keeps other settings when either changes", async () => {
    const { admin, library } = setup();
    expect(await library.enabledByDefault()).toBe(true);
    await admin.apply({ op: "set_disabled_providers", providers: ["codex"] }, repo);
    await admin.apply({ op: "set_enabled_by_default", enabled: false }, repo);
    expect(await library.enabledByDefault()).toBe(false);
    expect(await library.disabledProviders()).toEqual(["codex"]);
    await admin.apply({ op: "set_disabled_providers", providers: [] }, repo);
    expect(await library.enabledByDefault()).toBe(false);
    await admin.apply({ op: "set_enabled_by_default", enabled: true }, repo);
    expect(await library.enabledByDefault()).toBe(true);
  });

  it("stores the host's starting mode for a Main's UtraCode button, flexible until set", async () => {
    const { admin, library } = setup();
    expect(await library.mainMode()).toBe("flexible");
    await admin.apply({ op: "set_enabled_by_default", enabled: false }, repo);
    await admin.apply({ op: "set_main_mode", mode: "workflow-first" }, repo);
    expect(await library.mainMode()).toBe("workflow-first");
    expect(await library.enabledByDefault()).toBe(false);
    await expect(
      // @ts-expect-error: a client can still send a value outside the schema.
      admin.apply({ op: "set_main_mode", mode: "fast" }, repo),
    ).rejects.toThrow("flexible or workflow-first");
    expect(await library.mainMode()).toBe("workflow-first");
    await admin.apply({ op: "set_main_mode", mode: "flexible" }, repo);
    expect(await library.mainMode()).toBe("flexible");
  });

  it("keeps writing to the legacy plugin-data directory while it is the host layer", async () => {
    await mkdir(path.join(home, "plugin-data", "utracode"), { recursive: true });
    await writeFile(
      path.join(home, "plugin-data", "utracode", "settings.json"),
      '{"disabledProviders":["claude"]}',
    );
    const { admin, library } = setup();
    expect(await library.disabledProviders()).toEqual(["claude"]);
    await admin.apply({ op: "save_agent", agent, overwrite: false }, repo);
    expect((await library.resolveAgent("my-agent", repo))?.source).toBe("host");
    expect(await library.hostRoot()).toBe(path.join(home, "plugin-data", "utracode"));
  });

  it("saves project agents and workflows at the project root, never with mode bypass", async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), "utracode-admin-worktree-"));
    try {
      const library = createUtracodeLibrary({
        alpHome: home,
        resolveProjectRoot: async (cwd) => (cwd === worktree ? repo : undefined),
      });
      const admin = createLibraryAdmin(library);
      const agentFile = await admin.saveProjectAgent(worktree, { agent, overwrite: false });
      expect(agentFile).toBe(path.join(repo, ".alp", "agents", "my-agent", "AGENT.md"));
      expect((await library.resolveAgent("my-agent", worktree))?.source).toBe("repo");

      const guide = {
        id: "ship-it",
        description: "Ship a change",
        agent: "my-agent",
        team: [],
        content: "# Ship\n\nSteps.",
      };
      const guideFile = await admin.saveProjectGuide(worktree, { guide, overwrite: false });
      expect(guideFile).toBe(path.join(repo, ".alp", "workflows", "ship-it.md"));
      expect((await library.resolveGuide("ship-it", worktree))?.guide.agent).toBe("my-agent");
      await expect(admin.saveProjectGuide(worktree, { guide, overwrite: false })).rejects.toThrow(
        /already exists/,
      );
      await admin.saveProjectGuide(worktree, {
        guide: { ...guide, description: "Ship it now" },
        overwrite: true,
      });
      expect((await library.resolveGuide("ship-it", worktree))?.guide.description).toBe(
        "Ship it now",
      );

      await expect(
        admin.saveProjectAgent(worktree, {
          agent: { ...agent, id: "unattended", mode: "bypass" },
          overwrite: false,
        }),
      ).rejects.toThrow(LibraryChangeError);
      await expect(
        admin.saveProjectGuide(worktree, {
          guide: { ...guide, id: "orphan", agent: "missing-agent" },
          overwrite: false,
        }),
      ).rejects.toThrow(/does not exist/);
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it("saves project commands and skills, keeping their names apart and files inside the skill", async () => {
    const { admin, library } = setup();
    const commandFile = await admin.saveProjectCommand(repo, {
      command: {
        name: "review",
        description: "Review a branch",
        argumentHint: "[branch]",
        argumentDefault: "the current branch",
        template: "Review $ARGUMENTS.",
      },
      overwrite: false,
    });
    expect(commandFile).toBe(path.join(repo, ".alp", "commands", "review.md"));
    expect(
      (await library.listCommands(repo)).find((entry) => entry.source === "repo"),
    ).toMatchObject({
      status: "ok",
      command: {
        name: "review",
        argumentDefault: "the current branch",
        template: "Review $ARGUMENTS.",
      },
    });

    const skillDir = await admin.saveProjectSkill(repo, {
      skill: {
        name: "release-notes",
        description: "Write release notes",
        instructions: "Read references/format.md.",
        files: [{ path: "references/format.md", content: "H2s." }],
      },
      overwrite: false,
    });
    expect(skillDir).toBe(path.join(repo, ".alp", "skills", "release-notes"));
    expect(await library.readSkillFile("release-notes", "references/format.md", repo)).toBe("H2s.");
    await expect(
      admin.saveProjectSkill(repo, {
        skill: { name: "release-notes", description: "Again", instructions: "x" },
        overwrite: false,
      }),
    ).rejects.toThrow(/already exists/);

    await expect(
      admin.saveProjectSkill(repo, {
        skill: { name: "review", description: "Clash", instructions: "x" },
        overwrite: false,
      }),
    ).rejects.toThrow(/\/review/);
    await expect(
      admin.saveProjectSkill(repo, {
        skill: { name: "docs-init", description: "Clash with bundled", instructions: "x" },
        overwrite: false,
      }),
    ).rejects.toThrow(LibraryChangeError);
    await expect(
      admin.saveProjectCommand(repo, {
        command: { name: "release-notes", template: "x" },
        overwrite: false,
      }),
    ).rejects.toThrow(/skill is already named/);
    for (const bad of ["../escape.md", "/abs.md", "SKILL.md", ".hidden/x.md", "a//b.md"]) {
      await expect(
        admin.saveProjectSkill(repo, {
          skill: {
            name: "other",
            description: "Bad file",
            instructions: "x",
            files: [{ path: bad, content: "x" }],
          },
          overwrite: true,
        }),
      ).rejects.toThrow(/relative path inside the skill/);
    }
  });

  it("keeps an agent's skills when its host copy is saved", async () => {
    const { admin, library } = setup();
    await admin.apply(
      { op: "save_agent", agent: { ...agent, skills: ["house-style"] }, overwrite: false },
      repo,
    );
    expect((await library.resolveAgent("my-agent", repo))?.definition.skills).toEqual([
      "house-style",
    ]);
    expect((await admin.getEntry(repo, "agent", "my-agent"))?.agent?.skills).toEqual([
      "house-style",
    ]);
  });

  it("the library snapshot lists commands and skills with their layer", async () => {
    const { admin, library } = setup();
    await admin.saveProjectCommand(repo, {
      command: { name: "review", description: "Review", template: "x" },
      overwrite: false,
    });
    await admin.saveProjectSkill(repo, {
      skill: { name: "standup", description: "Standup", instructions: "x" },
      overwrite: false,
    });
    const api = createUtracodeSessionApi({ library, workflows: {} as never });
    const snapshot = await api.snapshot(repo);
    expect(snapshot.commands).toContainEqual({
      name: "review",
      description: "Review",
      source: "repo",
    });
    expect(
      snapshot.commands.some((entry) => entry.name === "docs-init" && entry.source === "bundled"),
    ).toBe(true);
    expect(snapshot.skills).toEqual([
      {
        name: "standup",
        description: "Standup",
        source: "repo",
        path: path.join(repo, ".alp", "skills", "standup"),
      },
    ]);
  });
});
