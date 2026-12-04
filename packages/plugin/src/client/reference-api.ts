import type {
  AlpApi,
  AlpAgent,
  AlpAgentHandle,
  AlpWorkspace,
  AlpWorkspaceHandle,
  AlpWorkspaceCreateOptions,
} from "@alp/client";
import type { PaseoTerminal, AlpTerminalHandle } from "@alp/client";
import type { PluginProjectSnapshot } from "../contracts.js";
import type { AgentRef, ProjectRef, TerminalRef, WorkspaceRef } from "../refs.js";
import type { PluginSidebarViewProps } from "./contracts.js";

export interface PluginProjectHandle {
  readonly ref: ProjectRef;
  open(): void;
  createWorkspace(
    input?: Omit<AlpWorkspaceCreateOptions, "source"> & {
      source?: AlpWorkspaceCreateOptions["source"];
    },
  ): Promise<AlpWorkspaceHandle>;
}
export interface PluginTerminalHandle extends AlpTerminalHandle {
  focus(): void;
}
export interface PluginAlpApi extends AlpApi {
  workspaces: Omit<AlpApi["workspaces"], "ref"> & {
    ref(workspace: string | AlpWorkspace | WorkspaceRef): AlpWorkspaceHandle;
  };
  agents: Omit<AlpApi["agents"], "ref"> & {
    ref(agent: string | AlpAgent | AgentRef): AlpAgentHandle;
  };
  projects: AlpApi["projects"] & { ref(project: ProjectRef): PluginProjectHandle };
  terminals: Omit<AlpApi["terminals"], "ref"> & {
    ref(terminal: TerminalRef): PluginTerminalHandle;
    ref(terminal: string | PaseoTerminal): AlpTerminalHandle;
  };
}

/** Host adapter; the installation retains its single API identity across every surface. */
export function createPluginReferenceApi(input: {
  alp: AlpApi;
  resolveHost(hostId: string): AlpApi;
  readProject(ref: ProjectRef): PluginProjectSnapshot | null;
  navigation: PluginSidebarViewProps["navigation"];
}): PluginAlpApi {
  const { alp } = input;
  const workspaceRef = alp.workspaces.ref;
  const agentRef = alp.agents.ref;
  const terminalRef = alp.terminals.ref;
  function refWorkspace(workspace: string | AlpWorkspace | WorkspaceRef) {
    if (typeof workspace !== "string" && "hostId" in workspace)
      return input.resolveHost(workspace.hostId).workspaces.ref(workspace.id);
    return workspaceRef(workspace);
  }
  function refAgent(agent: string | AlpAgent | AgentRef) {
    if (typeof agent !== "string" && "hostId" in agent)
      return input.resolveHost(agent.hostId).agents.ref(agent.id);
    return agentRef(agent);
  }
  function terminal(ref: TerminalRef): PluginTerminalHandle;
  function terminal(ref: string | PaseoTerminal): AlpTerminalHandle;
  function terminal(ref: TerminalRef | string | PaseoTerminal): AlpTerminalHandle {
    if (typeof ref !== "string" && "hostId" in ref) {
      const handle = input.resolveHost(ref.hostId).terminals.ref(ref.id);
      return Object.assign(handle, { focus: () => input.navigation.openTerminal(ref) });
    }
    return terminalRef(ref);
  }
  function project(ref: ProjectRef): PluginProjectHandle {
    return {
      ref,
      open: () => input.navigation.openProject(ref),
      async createWorkspace(options = {}) {
        const snapshot = input.readProject(ref);
        if (!snapshot) throw new Error("Project is no longer available");
        const source = options.source ?? { kind: "directory", path: snapshot.rootPath };
        return input.resolveHost(ref.hostId).workspaces.create({ ...options, source });
      },
    };
  }
  return Object.assign(alp, {
    workspaces: Object.assign(alp.workspaces, { ref: refWorkspace }),
    agents: Object.assign(alp.agents, { ref: refAgent }),
    projects: Object.assign(alp.projects, { ref: project }),
    terminals: Object.assign(alp.terminals, { ref: terminal }),
  });
}
