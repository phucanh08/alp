import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";
import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { getBotCopy } from "./bot-copy";
import {
  AUTONOMY_EXPIRY_OPTIONS,
  selectAutonomyGrantRows,
  selectAutonomyProjects,
} from "./bot-autonomy";

function workspace(over: Partial<WorkspaceDescriptor>): WorkspaceDescriptor {
  return {
    id: "w",
    projectId: "p",
    projectDisplayName: "demo",
    projectRootPath: "/work/demo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    ...over,
  } as WorkspaceDescriptor;
}

describe("selectAutonomyProjects", () => {
  const hostLabels = new Map([
    ["s1", "Laptop"],
    ["s2", "Server"],
  ]);

  it("lists each git project once per host, sorted, from every connected host", () => {
    const projects = selectAutonomyProjects({
      hostLabels,
      sessions: {
        s2: {
          workspaces: new Map([
            ["a", workspace({ id: "a", projectRootPath: "/srv/x", projectDisplayName: "x" })],
          ]),
        },
        s1: {
          workspaces: new Map([
            ["a", workspace({ id: "a" })],
            ["b", workspace({ id: "b", workspaceKind: "worktree" })],
            [
              "c",
              workspace({ id: "c", projectRootPath: "/work/other", projectDisplayName: "other" }),
            ],
            ["d", workspace({ id: "d", projectKind: "directory", projectRootPath: "/work/plain" })],
            ["e", workspace({ id: "e", background: true, projectRootPath: "/work/hidden" })],
          ]),
        },
      },
    });
    expect(projects.map((p) => `${p.hostLabel}:${p.name}:${p.directory}`)).toEqual([
      "Laptop:demo:/work/demo",
      "Laptop:other:/work/other",
      "Server:x:/srv/x",
    ]);
  });
});

describe("selectAutonomyGrantRows", () => {
  it("names the host and the project, and keeps the expiry", () => {
    const grant: BotAutonomyGrant = {
      id: "bag_1",
      botId: "default",
      serverId: "s1",
      directory: "/work/demo/",
      createdAt: "2026-12-06T10:00:00.000Z",
      expiresAt: null,
      createdBy: "client:app",
    };
    expect(
      selectAutonomyGrantRows({ grants: [grant], hostLabels: new Map([["s1", "Laptop"]]) }),
    ).toEqual([
      {
        id: "bag_1",
        directory: "/work/demo/",
        name: "demo",
        hostLabel: "Laptop",
        createdAt: grant.createdAt,
        expiresAt: null,
      },
    ]);
  });
});

describe("autonomy defaults and copy", () => {
  it("defaults to a grant that lapses on its own", () => {
    expect(AUTONOMY_EXPIRY_OPTIONS[0]).toEqual({ id: "week", ms: 7 * 24 * 60 * 60 * 1000 });
    expect(AUTONOMY_EXPIRY_OPTIONS.map((o) => o.id)).toEqual(["week", "day", "never"]);
  });

  it("states the scope and the exclusions in English and Vietnamese; other locales fall back to English", () => {
    const en = getBotCopy("en").autonomy;
    const vi = getBotCopy("vi").autonomy;
    expect(en.excluded.join(" ")).toMatch(/Push, deploy, delete, spending money/);
    expect(vi.excluded.join(" ")).toMatch(/Push, deploy, xoá, tiêu tiền/);
    expect(vi.title).not.toBe(en.title);
    expect(getBotCopy("fr").autonomy).toEqual(en);
  });
});
