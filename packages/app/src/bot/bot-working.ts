import { getParentAddressFromLabels } from "@alp/protocol/agent-labels";
import type { Agent } from "@/stores/session-store";
import { botIdOfAgent, hasBotMetadata } from "./bot-agent";
import { describeWorkspace, type NeedsYouSession } from "./bot-needs-you";

export type WorkingStatus = "waiting" | "error" | "running" | "done";

/** One worker the Bot created. Labels and ids only; no prompt or transcript text. */
export interface WorkingRow {
  key: string;
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  hostLabel: string;
  workspaceLabel: string | null;
  title: string;
  status: WorkingStatus;
}

const STATUS_RANK: Record<WorkingStatus, number> = { waiting: 0, error: 1, running: 2, done: 3 };

function resolveStatus(agent: Agent): WorkingStatus {
  if (agent.pendingPermissions.length > 0) return "waiting";
  if (agent.status === "error") return "error";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  return "done";
}

function botAddresses(
  sessions: Readonly<Record<string, NeedsYouSession | undefined>>,
  botId: string | undefined,
  botServerId: string | undefined,
): ReadonlySet<string> {
  const addresses = new Set<string>();
  for (const [serverId, session] of Object.entries(sessions)) {
    if (!session || (botServerId !== undefined && serverId !== botServerId)) continue;
    for (const agent of session.agents.values()) {
      // An archived Bot still owns the workers it started before `/clear`.
      if (!hasBotMetadata(agent)) continue;
      if (botId === undefined || botIdOfAgent(agent) === botId) {
        addresses.add(`${serverId}:${agent.id}`);
      }
    }
  }
  return addresses;
}

/**
 * The workers the Bot started, across every connected host: agents whose parent is an agent
 * tagged as the Bot, or as the Bot `botId` when given (the parent label may name another host). Archived agents and the Bot
 * itself are left out. Waiting for the user first, then errors, running, done; newest first
 * within each. It derives from the store's own `sessions` record, so call it inside `useMemo`,
 * never inside a store selector.
 */
export function selectWorkingRows(input: {
  sessions: Readonly<Record<string, NeedsYouSession | undefined>>;
  hostLabels: ReadonlyMap<string, string>;
  untitled: string;
  /** Only the workers of this Bot; omit for the workers of every Bot. */
  botId?: string;
  /** With `botId`, the host that holds that Bot: another host's Bot of the same id is not it. */
  botServerId?: string;
}): WorkingRow[] {
  const bots = botAddresses(input.sessions, input.botId, input.botServerId);
  if (bots.size === 0) return [];
  const ranked: { row: WorkingRow; time: number }[] = [];
  for (const [serverId, session] of Object.entries(input.sessions)) {
    if (!session) continue;
    for (const agent of session.agents.values()) {
      if (agent.archivedAt || hasBotMetadata(agent)) continue;
      const parent = getParentAddressFromLabels(agent.labels, serverId);
      if (!parent || !bots.has(`${parent.serverId}:${parent.agentId}`)) continue;
      const workspaceId = agent.workspaceId ?? null;
      ranked.push({
        time: agent.lastActivityAt.getTime(),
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
          status: resolveStatus(agent),
        },
      });
    }
  }
  ranked.sort((a, b) => STATUS_RANK[a.row.status] - STATUS_RANK[b.row.status] || b.time - a.time);
  return ranked.map((entry) => entry.row);
}
