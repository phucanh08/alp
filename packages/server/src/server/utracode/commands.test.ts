import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commandListing,
  expandSlashCommand,
  UTRACODE_SLASH_COMMANDS,
  type ResolvedSlashCommand,
} from "./commands.js";
import { createUtracodeLibrary } from "./library.js";

const bundled: ResolvedSlashCommand[] = UTRACODE_SLASH_COMMANDS.map((command) => ({
  status: "ok",
  source: "bundled",
  command,
}));

const COMMAND = (description: string) => `---
description: ${description}
argumentHint: "[branch]"
argumentDefault: the current branch
---
Review $ARGUMENTS against main.
`;

describe("utracode slash commands", () => {
  it("bundles the three documentation commands with their hints", () => {
    expect(UTRACODE_SLASH_COMMANDS.map((c) => c.name)).toEqual([
      "docs-init",
      "docs-migrate",
      "docs-update",
    ]);
    expect(commandListing(bundled)[0]).toMatchObject({ name: "docs-init", kind: "command" });
  });

  it("substitutes the user's text for $ARGUMENTS", () => {
    const prompt = expandSlashCommand("/docs-update only the server package", bundled);
    expect(prompt).toContain("only the server package");
    expect(prompt).not.toContain("$ARGUMENTS");
  });

  it("falls back to the command default when there are no arguments", () => {
    const prompt = expandSlashCommand("/docs-init", bundled);
    expect(prompt).toContain("mặc định toàn bộ repo");
  });

  it("leaves other text and unknown commands alone", () => {
    expect(expandSlashCommand("hello /docs-init", bundled)).toBeNull();
    expect(expandSlashCommand("/compact", bundled)).toBeNull();
    expect(expandSlashCommand("/docs-initx", bundled)).toBeNull();
  });

  it("tells a Worker that cannot delegate to run the workflow itself", () => {
    expect(expandSlashCommand("/docs-init", bundled)).toContain("allowSubWorkers: false");
  });
});

describe("layered slash commands", () => {
  let home: string;
  let repo: string;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "utracode-commands-home-"));
    repo = await mkdtemp(path.join(tmpdir(), "utracode-commands-repo-"));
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

  const summary = (entries: ResolvedSlashCommand[]) =>
    entries.map((entry) =>
      entry.status === "ok"
        ? `${entry.command.name}:${entry.source}:${entry.command.description}`
        : `${entry.name}:${entry.source}:invalid`,
    );

  it("lists project, then host, then bundled commands, the first layer winning by name", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(home, "utracode/commands/review.md", COMMAND("Host review"));
    await write(home, "utracode/commands/docs-init.md", COMMAND("Host docs"));
    await write(repo, ".alp/commands/review.md", COMMAND("Project review"));
    expect(summary(await library.listCommands(repo))).toEqual([
      "docs-init:host:Host docs",
      expect.stringMatching(/^docs-migrate:bundled:/),
      expect.stringMatching(/^docs-update:bundled:/),
      "review:repo:Project review",
    ]);
    const prompt = expandSlashCommand("/review feat/x", await library.listCommands(repo));
    expect(prompt).toBe("Review feat/x against main.");
    expect(expandSlashCommand("/review", await library.listCommands(repo))).toBe(
      "Review the current branch against main.",
    );
  });

  it("reads project commands from the project root for a worktree", async () => {
    const worktree = await mkdtemp(path.join(tmpdir(), "utracode-commands-worktree-"));
    try {
      const library = createUtracodeLibrary({
        alpHome: home,
        resolveProjectRoot: async (cwd) => (cwd === worktree ? repo : undefined),
      });
      await write(repo, ".alp/commands/review.md", COMMAND("Project review"));
      expect(summary(await library.listCommands(worktree))).toContain("review:repo:Project review");
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it("lists a command it cannot read as invalid and never expands it", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, ".alp/commands/review.md", `${COMMAND("Huge")}${"x".repeat(130 * 1024)}`);
    const commands = await library.listCommands(repo);
    expect(summary(commands)).toContain("review:repo:invalid");
    expect(commandListing(commands).find((entry) => entry.name === "review")?.description).toMatch(
      /^Cannot be used: .*KiB/,
    );
    expect(expandSlashCommand("/review", commands)).toBeNull();
  });

  it("skips a command file that is a symbolic link", async () => {
    const library = createUtracodeLibrary({ alpHome: home });
    await write(repo, "outside.md", COMMAND("Outside"));
    await mkdir(path.join(repo, ".alp/commands"), { recursive: true });
    await symlink(path.join(repo, "outside.md"), path.join(repo, ".alp/commands/review.md"));
    expect(
      summary(await library.listCommands(repo)).some((line) => line.startsWith("review")),
    ).toBe(false);
  });
});
