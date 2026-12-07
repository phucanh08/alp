import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isCandidateInGrant,
  isPathWithin,
  normalizeRemotePath,
  resolveLocalPath,
} from "./scope.js";

describe("isPathWithin", () => {
  it("accepts the directory itself and descendants", () => {
    expect(isPathWithin("/tmp/demo", "/tmp/demo")).toBe(true);
    expect(isPathWithin("/tmp/demo", "/tmp/demo/src/a.ts")).toBe(true);
    expect(isPathWithin("/tmp/demo/", "/tmp/demo/src")).toBe(true);
  });

  it("rejects a prefix-sibling directory", () => {
    expect(isPathWithin("/tmp/demo", "/tmp/demo2")).toBe(false);
    expect(isPathWithin("/tmp/demo", "/tmp/demo2/src")).toBe(false);
  });

  it("compares Windows paths case-insensitively across separators", () => {
    expect(isPathWithin("C:\\Work\\demo", "c:/work/demo/src")).toBe(true);
    expect(isPathWithin("C:\\Work\\demo", "C:\\Work\\demo2")).toBe(false);
  });
});

describe("normalizeRemotePath", () => {
  it("rejects relative paths and any '..' segment", () => {
    expect(normalizeRemotePath("demo")).toBeNull();
    expect(normalizeRemotePath("/tmp/demo/../other")).toBeNull();
    expect(normalizeRemotePath("/tmp/demo\0")).toBeNull();
  });

  it("collapses duplicate separators and dots", () => {
    expect(normalizeRemotePath("/tmp//demo/./src/")).toBe("/tmp/demo/src");
  });
});

describe("remote aliases", () => {
  const grant = (grantDirectory: string, candidate: string) =>
    isCandidateInGrant({ local: false, grantDirectory, candidate });

  it("reads /tmp, /var and /etc as /private only when the grant itself is spelled /private", async () => {
    expect(await grant("/private/tmp/demo", "/tmp/demo/x")).toBe(true);
    expect(await grant("/private/var/work/demo", "/var/work/demo")).toBe(true);
    expect(await grant("/private/tmp/demo", "/tmp/demo2")).toBe(false);
    expect(await grant("/private/tmp/demo", "/tmp")).toBe(false);
    expect(await grant("/private/tmp/demo", "/private/demo")).toBe(false);
    expect(await grant("/private/tmp/demo", "/tmp/demo/../other")).toBe(false);
  });

  it("never lets a /tmp grant reach /private/tmp, which may be a different directory", async () => {
    expect(await grant("/tmp/demo", "/private/tmp/demo")).toBe(false);
    expect(await grant("/home/demo", "/private/home/demo")).toBe(false);
    expect(await grant("/srv/demo", "/tmp/demo")).toBe(false);
  });
});

describe("isCandidateInGrant", () => {
  let base: string;
  let project: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "bot-scope-")));
    project = join(base, "demo");
    mkdirSync(project);
    mkdirSync(join(base, "demo2"));
    mkdirSync(join(base, "outside"));
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("sees through a dangling symlink whose target is outside the project", async () => {
    symlinkSync(join(base, "outside", "not-yet"), join(project, "dangling"));
    await expect(
      isCandidateInGrant({
        local: true,
        grantDirectory: project,
        candidate: join(project, "dangling"),
      }),
    ).resolves.toBe(false);
    symlinkSync(join(project, "inside-not-yet"), join(project, "ok-dangling"));
    await expect(
      isCandidateInGrant({
        local: true,
        grantDirectory: project,
        candidate: join(project, "ok-dangling"),
      }),
    ).resolves.toBe(true);
  });

  it("applies .. in a dangling link's target after following links in its directory", async () => {
    mkdirSync(join(base, "outside", "a", "b"), { recursive: true });
    symlinkSync(join(base, "outside", "a", "b"), join(project, "sublink"));
    symlinkSync("sublink/../newfile", join(project, "dangling"));
    await expect(
      isCandidateInGrant({
        local: true,
        grantDirectory: project,
        candidate: join(project, "dangling"),
      }),
    ).resolves.toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "keeps a backslash in a link target as part of the name on POSIX",
    async () => {
      symlinkSync("a\\b", join(project, "odd"));
      expect(await resolveLocalPath(join(project, "odd"))).toBe(join(project, "a\\b"));
    },
  );

  it("accepts a path that does not exist yet below the project", async () => {
    await expect(
      isCandidateInGrant({ local: true, grantDirectory: project, candidate: join(project, "new") }),
    ).resolves.toBe(true);
  });

  it("rejects '..' escapes, prefix siblings and symlinks that leave the project", async () => {
    symlinkSync(join(base, "outside"), join(project, "link"));
    for (const candidate of [
      join(project, "..", "outside"),
      join(base, "demo2"),
      join(project, "link"),
      join(project, "link", "deep", "file"),
    ]) {
      await expect(
        isCandidateInGrant({ local: true, grantDirectory: project, candidate }),
      ).resolves.toBe(false);
    }
  });

  it("treats a remote host lexically and refuses '..'", async () => {
    const grantDirectory = "/srv/demo";
    expect(
      await isCandidateInGrant({ local: false, grantDirectory, candidate: "/srv/demo/wt/a" }),
    ).toBe(true);
    expect(
      await isCandidateInGrant({ local: false, grantDirectory, candidate: "/srv/demo2" }),
    ).toBe(false);
    expect(
      await isCandidateInGrant({ local: false, grantDirectory, candidate: "/srv/demo/../etc" }),
    ).toBe(false);
  });
});
