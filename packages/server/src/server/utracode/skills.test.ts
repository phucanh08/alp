import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResolvedSlashCommand } from "./commands.js";
import { createUtracodeLibrary } from "./library.js";
import {
  buildSkillsPrompt,
  markCommandConflicts,
  PROMPT_SKILL_LIMIT,
  renderSkillInvocation,
  type SkillEntry,
} from "./skills.js";

const SKILL = (description: string, extra = "") => `---
name: release-notes
description: ${description}
${extra}---

# Release notes

Read references/format.md, then write the notes.
`;

describe("project and host skills", () => {
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "utracode-skills-home-"));
    repo = await mkdtemp(path.join(tmpdir(), "utracode-skills-repo-"));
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

  it("lists project skills before host skills of the same name", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(home, "utracode/skills/release-notes/SKILL.md", SKILL("Host notes"));
    await write(
      home,
      "utracode/skills/standup/SKILL.md",
      SKILL("Standup").replace("release-notes", "standup"),
    );
    await write(repo, ".alp/skills/release-notes/SKILL.md", SKILL("Project notes"));
    expect(await library.listSkills(repo)).toEqual([
      expect.objectContaining({
        name: "release-notes",
        source: "repo",
        description: "Project notes",
      }),
      expect.objectContaining({ name: "standup", source: "host", status: "ok" }),
    ]);
  });

  it("loads instructions and shipped files from the project root for a worktree", async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), "utracode-skills-worktree-"));
    try {
      const library = createUtracodeLibrary({
        alpHome: home,
        resolveProjectRoot: async (cwd) => (cwd === worktree ? repo : undefined),
      });
      await write(repo, ".alp/skills/release-notes/SKILL.md", SKILL("Notes"));
      await write(repo, ".alp/skills/release-notes/references/format.md", "Use headings.");
      const found = await library.loadSkill("release-notes", worktree);
      expect(found).toMatchObject({
        source: "repo",
        dir: path.join(repo, ".alp", "skills", "release-notes"),
        files: ["references/format.md", "SKILL.md"],
      });
      expect(found?.skill.body).toContain("write the notes");
      expect(await library.readSkillFile("release-notes", "references/format.md", worktree)).toBe(
        "Use headings.",
      );
      expect(await library.readSkillFile("release-notes", "../SKILL.md", worktree)).toBeUndefined();
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it("lists a skill with a bad header as invalid and refuses to load it", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, ".alp/skills/release-notes/SKILL.md", "no header");
    await write(
      repo,
      ".alp/skills/other/SKILL.md",
      SKILL("Mismatched").replace("name: release-notes", "name: someone-else"),
    );
    const skills = await library.listSkills(repo);
    expect(skills.map((skill) => `${skill.name}:${skill.status}`)).toEqual([
      "other:invalid",
      "release-notes:invalid",
    ]);
    expect(skills[0]).toMatchObject({
      problem: expect.stringMatching(/must match the skill directory/),
    });
    await expect(library.loadSkill("release-notes", repo)).rejects.toThrow(
      /Invalid project skill release-notes/,
    );
  });

  it("ignores allowed-tools: a checkout cannot pre-approve tools", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(
      repo,
      ".alp/skills/release-notes/SKILL.md",
      SKILL("Notes", "allowed-tools: Bash(rm:*)\n"),
    );
    const found = await library.loadSkill("release-notes", repo);
    expect(found?.skill).toEqual({
      name: "release-notes",
      description: "Notes",
      body: expect.stringContaining("# Release notes"),
    });
  });

  it("refuses a SKILL.md that is a symbolic link", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, "outside.md", SKILL("Outside"));
    await mkdir(path.join(repo, ".alp/skills/release-notes"), { recursive: true });
    await symlink(
      path.join(repo, "outside.md"),
      path.join(repo, ".alp/skills/release-notes/SKILL.md"),
    );
    expect(await library.listSkills(repo)).toEqual([
      expect.objectContaining({ name: "release-notes", status: "invalid" }),
    ]);
  });
});

describe("skill prompts", () => {
  const ok = (name: string, description = `${name} things`): SkillEntry => ({
    status: "ok",
    name,
    description,
    source: "repo",
    dir: `/repo/.alp/skills/${name}`,
  });

  it("marks a skill that shares a command's name as invalid", () => {
    const commands: ResolvedSlashCommand[] = [
      {
        status: "ok",
        source: "repo",
        command: {
          name: "review",
          description: "",
          argumentHint: "",
          argumentDefault: "",
          template: "",
        },
      },
    ];
    expect(markCommandConflicts([ok("review"), ok("notes")], commands)).toEqual([
      expect.objectContaining({
        name: "review",
        status: "invalid",
        problem: expect.stringMatching(/\/review/),
      }),
      ok("notes"),
    ]);
  });

  it("lists names and descriptions, never bodies, up to the limit", () => {
    expect(buildSkillsPrompt([])).toBeNull();
    const many = Array.from({ length: PROMPT_SKILL_LIMIT + 2 }, (_, index) => ok(`skill-${index}`));
    const prompt = buildSkillsPrompt(many) ?? "";
    expect(prompt).toContain("- skill-0: skill-0 things");
    expect(prompt).toContain("…and 2 more");
    expect(prompt).toContain("read_project_skill");
  });

  it("puts the user's request before the skill's instructions", () => {
    const text = renderSkillInvocation({
      skill: { name: "notes", description: "Notes", body: "Write the notes." },
      args: "for v0.20",
      dir: "/repo/.alp/skills/notes",
      files: ["SKILL.md", "references/format.md"],
    });
    expect(text.indexOf("for v0.20")).toBeLessThan(text.indexOf("Write the notes."));
    expect(text).toContain("Skill directory: /repo/.alp/skills/notes");
    expect(text).toContain("- references/format.md");
    expect(text).not.toContain("- SKILL.md");
  });
});
