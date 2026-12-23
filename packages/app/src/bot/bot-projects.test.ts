import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { selectBotProjectChoices } from "./bot-projects";

function workspace(overrides: Partial<WorkspaceDescriptor>): WorkspaceDescriptor {
  return {
    id: "w",
    projectRootPath: "/work/api",
    projectDisplayName: "api",
    background: false,
    ...overrides,
  } as WorkspaceDescriptor;
}

describe("selectBotProjectChoices", () => {
  it("lists each project once, by name, without any Bot's directory", () => {
    const choices = selectBotProjectChoices({
      workspaces: [
        workspace({ id: "1", projectRootPath: "/work/web", projectDisplayName: "web" }),
        workspace({ id: "2", projectRootPath: "/work/api", projectDisplayName: "api" }),
        workspace({ id: "3", projectRootPath: "/work/api", projectDisplayName: "api" }),
        workspace({ id: "4", projectRootPath: "/home/u/alp-bot", projectDisplayName: "alp-bot" }),
        workspace({ id: "5", projectRootPath: "/home/u/alp-bots/ops", projectDisplayName: "ops" }),
        workspace({
          id: "6",
          projectRootPath: "/x/bg",
          projectDisplayName: "bg",
          background: true,
        }),
      ],
      botDirectories: ["/home/u/alp-bot"],
      botsDirectory: "/home/u/alp-bots",
      selected: [],
    });
    expect(choices).toEqual([
      { path: "/work/api", name: "api" },
      { path: "/work/web", name: "web" },
    ]);
  });

  it("goes by the folder the host reports, not by a folder called alp-bots", () => {
    const choices = selectBotProjectChoices({
      workspaces: [
        workspace({ id: "1", projectRootPath: "/srv/helpers/ops", projectDisplayName: "ops" }),
        workspace({ id: "2", projectRootPath: "/mnt/alp-bots/site", projectDisplayName: "site" }),
      ],
      botDirectories: [],
      botsDirectory: "/srv/helpers",
      selected: [],
    });
    expect(choices).toEqual([{ path: "/mnt/alp-bots/site", name: "site" }]);
  });

  it("keeps a project the Bot looks after that the host no longer lists", () => {
    const choices = selectBotProjectChoices({
      workspaces: [workspace({ projectRootPath: "/work/api" })],
      botDirectories: [],
      selected: ["/work/api", "/old/shop"],
    });
    expect(choices).toEqual([
      { path: "/work/api", name: "api" },
      { path: "/old/shop", name: "shop" },
    ]);
  });
});
