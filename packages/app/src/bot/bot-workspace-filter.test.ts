import { describe, expect, it } from "vitest";
import {
  hideBotProjectHosts,
  hideBotWorkspaces,
  isBotDirectoryOnHost,
  resolveBotDirectoryByHost,
} from "./bot-workspace-filter";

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

describe("hideBotWorkspaces for several Bots", () => {
  const botDirs = { a: "/home/u/alp-bot" };
  // The host reports where it keeps the Bots; the folder's name is not what says it is theirs.
  const botsDirs = { a: "/home/u/alp-bots" };

  it("hides the directory of every other Bot the host lists, before and after any chat", () => {
    const devops = project({ key: "devops", root: "/home/u/alp-bots/devops" });
    const cafe = project({ key: "cafe", root: "/home/u/alp-bots/cafe" });
    const mine = project({ key: "mine", root: "/home/u/repo" });
    const hidden = hideBotWorkspaces([devops, cafe, mine], botDirs, {
      a: ["/home/u/alp-bots/devops", "/home/u/alp-bots/cafe"],
    });
    expect(hidden).toEqual([mine]);
  });

  it("hides an empty project rooted in another Bot's directory", () => {
    const devops = { ...project({ key: "d", root: "/home/u/alp-bots/devops" }), workspaces: [] };
    expect(hideBotWorkspaces([devops], botDirs, { a: ["/home/u/alp-bots/devops"] })).toEqual([]);
  });

  it("hides a removed Bot's directory the host keeps, and a Bot the list has not reported yet", () => {
    const removed = project({ key: "removed", root: "/home/u/alp-bots/old" });
    const mine = project({ key: "mine", root: "/home/u/repo" });
    expect(hideBotWorkspaces([removed, mine], botDirs, {}, botsDirs)).toEqual([mine]);
  });

  it("keeps a project in a folder named alp-bots on a host that does not keep several Bots", () => {
    const mine = project({ key: "site", root: "/mnt/team/alp-bots/website" });
    expect(hideBotWorkspaces([mine], botDirs)).toEqual([mine]);
    expect(hideBotWorkspaces([mine], botDirs, {}, { b: "/home/v/alp-bots" })).toEqual([mine]);
    expect(hideBotWorkspaces([mine], botDirs, {}, { a: null })).toEqual([mine]);
  });

  it("hides by the directory the host reports, whatever the folder is called", () => {
    const inCustom = project({ key: "c", root: "/srv/helpers/devops" });
    const inDefaultName = project({ key: "d", root: "/home/u/alp-bots/devops" });
    expect(
      hideBotWorkspaces([inCustom, inDefaultName], botDirs, {}, { a: "/srv/helpers" }),
    ).toEqual([inDefaultName]);
  });

  it("keeps a user's project that only shares a name or sits deeper in alp-bots", () => {
    const sameName = project({ key: "n", root: "/home/u/work/devops" });
    const deeper = project({ key: "x", root: "/home/u/alp-bots/devops/sub" });
    const otherHost = project({ key: "o", root: "/home/u/alp-bots/devops", serverId: "b" });
    const hidden = hideBotWorkspaces(
      [sameName, deeper, otherHost],
      botDirs,
      { a: ["/home/u/alp-bots/devops"] },
      botsDirs,
    );
    expect(hidden).toEqual([sameName, deeper, otherHost]);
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

describe("shared Bot directory checks", () => {
  const sources = {
    directoryByHost: { a: "/home/me/alp-bot" },
    otherByHost: { a: ["/srv/bots/qa"] },
    botsDirectories: { a: "/home/me/alp-bots" },
  };

  it("matches each kind of Bot directory on its own host only", () => {
    expect(isBotDirectoryOnHost(sources, "a", "/home/me/alp-bot/")).toBe(true);
    expect(isBotDirectoryOnHost(sources, "a", "/srv/bots/qa")).toBe(true);
    expect(isBotDirectoryOnHost(sources, "a", "/home/me/alp-bots/removed")).toBe(true);
    expect(isBotDirectoryOnHost(sources, "b", "/home/me/alp-bot")).toBe(false);
    expect(isBotDirectoryOnHost(sources, "a", "/home/me/alp-bots/x/deeper")).toBe(false);
    expect(isBotDirectoryOnHost(sources, "a", null)).toBe(false);
  });

  it("drops a project's Bot host and keeps its other hosts", () => {
    const mine = { hosts: [{ serverId: "a", repoRoot: "/home/me/app" }] };
    const bot = { hosts: [{ serverId: "a", repoRoot: "/home/me/alp-bot" }] };
    const shared = {
      hosts: [
        { serverId: "a", repoRoot: "/home/me/alp-bot" },
        { serverId: "b", repoRoot: "/home/me/alp-bot" },
      ],
    };
    expect(hideBotProjectHosts([mine, bot, shared], sources, (host) => host.repoRoot)).toEqual([
      mine,
      { hosts: [{ serverId: "b", repoRoot: "/home/me/alp-bot" }] },
    ]);
  });
});
