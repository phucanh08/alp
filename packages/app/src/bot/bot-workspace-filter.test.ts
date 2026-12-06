import { describe, expect, it } from "vitest";
import { hideBotWorkspaces, resolveBotDirectoryByHost } from "./bot-workspace-filter";

function project(input: {
  key: string;
  root: string;
  serverId?: string;
  workspaces?: { id: string; dir?: string }[];
}) {
  const serverId = input.serverId ?? "a";
  return {
    viewKey: input.key,
    iconWorkingDir: input.root,
    hosts: [{ serverId }],
    workspaces: (input.workspaces ?? [{ id: "w" }]).map((workspace) => ({
      serverId,
      workspaceId: workspace.id,
      projectRootPath: input.root,
      workspaceDirectory: workspace.dir,
    })),
  };
}

describe("hideBotWorkspaces", () => {
  const botDirs = { a: "/home/u/alp-bot" };

  it("removes the project that lives in the remembered Bot directory", () => {
    const bot = project({ key: "bot", root: "/home/u/alp-bot" });
    const mine = project({ key: "mine", root: "/home/u/repo" });
    expect(hideBotWorkspaces([bot, mine], botDirs)).toEqual([mine]);
  });

  it("matches despite a trailing slash and keeps other hosts' same-named paths", () => {
    const bot = project({ key: "bot", root: "/home/u/alp-bot/" });
    const other = project({ key: "other", root: "/home/u/alp-bot", serverId: "b" });
    expect(hideBotWorkspaces([bot, other], botDirs)).toEqual([other]);
  });

  it("drops only the Bot workspace of a mixed project", () => {
    const mixed = project({
      key: "p",
      root: "/home/u/repo",
      workspaces: [
        { id: "keep", dir: "/home/u/repo" },
        { id: "bot", dir: "/home/u/alp-bot" },
      ],
    });
    const [result] = hideBotWorkspaces([mixed], botDirs);
    expect(result.workspaces.map((workspace) => workspace.workspaceId)).toEqual(["keep"]);
  });

  it("drops an empty project rooted at the Bot directory", () => {
    const bot = { ...project({ key: "bot", root: "/home/u/alp-bot" }), workspaces: [] };
    expect(hideBotWorkspaces([bot], botDirs)).toEqual([]);
  });

  it("changes nothing before the Bot has a directory", () => {
    const bot = project({ key: "bot", root: "/home/u/alp-bot" });
    expect(hideBotWorkspaces([bot], {})).toEqual([bot]);
  });
});

describe("resolveBotDirectoryByHost", () => {
  it("hides the Bot directory on a device that remembers nothing, from the host's Bot agent", () => {
    const bot = project({ key: "bot", root: "/home/u/alp-bot" });
    const mine = project({ key: "mine", root: "/home/u/repo" });
    const dirs = resolveBotDirectoryByHost({}, { a: "/home/u/alp-bot" });
    expect(hideBotWorkspaces([bot, mine], dirs)).toEqual([mine]);
  });

  it("prefers the host's agent directory over a remembered one", () => {
    expect(resolveBotDirectoryByHost({ a: "/old" }, { a: "/new" })).toEqual({ a: "/new" });
  });
});
