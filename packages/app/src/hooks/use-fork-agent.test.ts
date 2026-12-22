import { describe, expect, it } from "vitest";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { resolveForkNewWorkspace, type ForkAgentSource } from "./use-fork-agent";

function forkSource(projectPlacement: ForkAgentSource["projectPlacement"]): ForkAgentSource {
  return {
    provider: "codex",
    cwd: "/home/me/.alp/workspaces/scratch",
    currentModeId: null,
    model: null,
    thinkingOptionId: null,
    runtimeInfo: undefined,
    options: undefined,
    projectPlacement,
  };
}

describe("resolveForkNewWorkspace", () => {
  it("starts the new workspace in the agent's project", () => {
    const fork = resolveForkNewWorkspace({
      serverId: "srv",
      draftId: "draft-1",
      agent: {
        ...forkSource({
          projectKey: "prj-1",
          projectName: "Alp",
          checkout: { cwd: "/repo/alp" },
        }),
        cwd: "/repo/alp/packages/app",
      },
      hostCreatesWithNoProject: true,
    });

    expect(fork).toEqual({
      sourceDirectory: "/repo/alp",
      route: buildNewWorkspaceRoute({
        serverId: "srv",
        sourceDirectory: "/repo/alp",
        displayName: "Alp",
        projectId: "prj-1",
        draftId: "draft-1",
      }),
    });
  });

  it("starts the new workspace with no project when the agent's workspace has none", () => {
    const fork = resolveForkNewWorkspace({
      serverId: "srv",
      draftId: "draft-1",
      agent: forkSource(null),
      hostCreatesWithNoProject: true,
    });

    expect(fork).toEqual({
      sourceDirectory: undefined,
      route: buildNewWorkspaceRoute({ serverId: "srv", draftId: "draft-1", noProject: true }),
    });
  });

  it("leaves the project to the host's default on a host that cannot create one with no project", () => {
    const fork = resolveForkNewWorkspace({
      serverId: "srv",
      draftId: "draft-1",
      agent: forkSource(null),
      hostCreatesWithNoProject: false,
    });

    expect(fork).toEqual({
      sourceDirectory: undefined,
      route: buildNewWorkspaceRoute({ serverId: "srv", draftId: "draft-1" }),
    });
  });
});
