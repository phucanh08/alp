import type { AgentAddress } from "@alp/protocol/addresses";
import type { Logger } from "pino";

import type { ToolHosts } from "../host-operations/index.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../../workspace-registry.js";
import { BotAutonomyGate } from "./gate.js";
import type { AutonomyAgent, AutonomyResolvers, AutonomyWorkspace } from "./policy.js";
import { BotAutonomyStore } from "./store.js";

export interface BotAutonomyDependencies {
  alpHome: string;
  serverId: string;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  workspaceRegistry: WorkspaceRegistry;
  projectRegistry: ProjectRegistry;
  hosts: () => ToolHosts;
  logger: Logger;
}

/**
 * The client schema fills a missing `workspaceDirectory` with the project root, and an older host
 * omits it. A worktree is never the project root, so that value is not a real report.
 */
function reportedDirectory(entry: {
  workspaceKind: string;
  workspaceDirectory?: string;
  projectRootPath: string;
}): string | null {
  if (!entry.workspaceDirectory) return null;
  if (entry.workspaceKind === "worktree" && entry.workspaceDirectory === entry.projectRootPath) {
    return null;
  }
  return entry.workspaceDirectory;
}

export function createBotAutonomyResolvers(deps: BotAutonomyDependencies): AutonomyResolvers {
  const localServerId = deps.serverId;

  async function localWorkspace(workspaceId: string): Promise<AutonomyWorkspace | null> {
    const workspace = await deps.workspaceRegistry.get(workspaceId);
    if (!workspace?.projectId) return null;
    const project = await deps.projectRegistry.get(workspace.projectId);
    return project
      ? { kind: workspace.kind, projectRootPath: project.rootPath, directory: workspace.cwd }
      : null;
  }

  async function localAgent(agentId: string): Promise<AutonomyAgent | null> {
    const live = deps.agentManager.getAgent(agentId);
    if (live) {
      return {
        id: live.id,
        cwd: live.cwd,
        cwdPinned: deps.agentManager.isBashCwdPinned(live.id),
        workspaceId: live.workspaceId,
        labels: live.labels ?? {},
        pendingPermissions: Array.from(live.pendingPermissions.values()),
      };
    }
    const stored = await deps.agentStorage.get(agentId);
    if (!stored) return null;
    return {
      id: stored.id,
      cwd: stored.cwd,
      cwdPinned: false,
      workspaceId: stored.workspaceId,
      labels: stored.labels,
      pendingPermissions: [],
    };
  }

  return {
    localServerId,
    async workspace(serverId, workspaceId) {
      if (serverId === localServerId) return localWorkspace(workspaceId);
      return deps.hosts().use(serverId, async (client) => {
        const entry = await client.findWorkspace(workspaceId);
        return entry?.projectRootPath
          ? {
              kind: entry.workspaceKind,
              projectRootPath: entry.projectRootPath,
              directory: reportedDirectory({ ...entry, projectRootPath: entry.projectRootPath }),
            }
          : null;
      });
    },
    async agent(serverId, agentId) {
      if (serverId === localServerId) return localAgent(agentId);
      return deps.hosts().use(serverId, async (client) => {
        const agent = (await client.fetchAgent(agentId))?.agent;
        // fetchAgent also resolves prefixes and titles; a grant only ever matches the exact id.
        if (!agent || agent.id !== agentId) return null;
        return {
          id: agent.id,
          cwd: agent.cwd,
          cwdPinned: false,
          workspaceId: agent.workspaceId ?? undefined,
          labels: agent.labels,
          pendingPermissions: agent.pendingPermissions,
        };
      });
    },
    async labelsOf(address: AgentAddress) {
      if (address.serverId === localServerId) return (await localAgent(address.agentId))?.labels;
      return deps
        .hosts()
        .use(
          address.serverId,
          async (client) => (await client.fetchAgent(address.agentId))?.agent.labels,
        )
        .catch(() => undefined);
    },
  };
}

export function createBotAutonomy(deps: BotAutonomyDependencies): {
  store: BotAutonomyStore;
  gate: BotAutonomyGate;
} {
  const store = new BotAutonomyStore({ alpHome: deps.alpHome, logger: deps.logger });
  const gate = new BotAutonomyGate({
    store,
    resolvers: createBotAutonomyResolvers(deps),
    logger: deps.logger,
  });
  deps.agentManager.setPermissionAutoApprover(async (agent, request) => {
    const result = await gate.evaluate(
      { id: agent.id, labels: agent.labels ?? {}, metadata: agent.metadata },
      request,
    );
    return result.approve;
  });
  return { store, gate };
}
