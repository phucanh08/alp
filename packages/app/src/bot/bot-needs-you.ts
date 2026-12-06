import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { isBotAgent } from "./bot-agent";

export type NeedsYouReason = "permission" | "error" | "finished";

/**
 * One agent that waits for the user. It carries labels and ids only: the permission request
 * itself (a shell command, a path) never reaches this list.
 */
export interface NeedsYouRow {
  key: string;
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  hostLabel: string;
  /** Project and workspace, as the sidebar names them; null when the workspace is unknown. */
  workspaceLabel: string | null;
  title: string;
  reason: NeedsYouReason;
}

export interface NeedsYouSession {
  agents: ReadonlyMap<string, Agent>;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
}

const REASON_RANK: Record<NeedsYouReason, number> = { permission: 0, error: 1, finished: 2 };

function resolveReason(agent: Agent): NeedsYouReason | null {
  if (agent.pendingPermissions.length > 0) return "permission";
  if (!agent.requiresAttention) return null;
  if (agent.attentionReason === "permission") return "permission";
  if (agent.attentionReason === "error" || agent.status === "error") return "error";
  if (agent.attentionReason === "finished") return "finished";
  return null;
}

export function describeWorkspace(workspace: WorkspaceDescriptor | undefined): string | null {
  if (!workspace) return null;
  const project = workspace.projectCustomName?.trim() || workspace.projectDisplayName;
  const name = workspace.name.trim();
  if (!name || name === project) return project || null;
  return project ? `${project} · ${name}` : name;
}

function recency(agent: Agent): number {
  return (agent.attentionTimestamp ?? agent.lastActivityAt).getTime();
}

/**
 * The agents on every connected host that wait for the user: a pending permission request, an
 * error, or a finished turn the user has not seen. The Bot's own agent, archived agents and
 * background agents are left out. Permission requests come first, then errors, then finished
 * turns, newest first within each.
 */
export function selectNeedsYouRows(input: {
  sessions: Readonly<Record<string, NeedsYouSession | undefined>>;
  hostLabels: ReadonlyMap<string, string>;
  untitled: string;
}): NeedsYouRow[] {
  const ranked: { row: NeedsYouRow; time: number }[] = [];
  for (const [serverId, session] of Object.entries(input.sessions)) {
    if (!session) continue;
    for (const agent of session.agents.values()) {
      if (agent.archivedAt || agent.background || isBotAgent(agent)) continue;
      const reason = resolveReason(agent);
      if (!reason) continue;
      const workspaceId = agent.workspaceId ?? null;
      ranked.push({
        time: recency(agent),
        row: {
          key: `${serverId}:${agent.id}`,
          serverId,
          agentId: agent.id,
          workspaceId,
          hostLabel: input.hostLabels.get(serverId) ?? serverId,
          workspaceLabel: workspaceId
            ? describeWorkspace(session.workspaces.get(workspaceId))
            : null,
          title: agent.title?.trim() || input.untitled,
          reason,
        },
      });
    }
  }
  ranked.sort((a, b) => REASON_RANK[a.row.reason] - REASON_RANK[b.row.reason] || b.time - a.time);
  return ranked.map((entry) => entry.row);
}
