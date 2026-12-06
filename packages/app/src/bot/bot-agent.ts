import type { JsonValue } from "@alp/protocol/agent-types";
import type { Agent } from "@/stores/session-store";

/**
 * The Bot row's agent is an ordinary agent that carries this metadata entry, so no protocol or
 * persistence of its own is needed: the daemon stores it with the agent and every host answers
 * for itself, which is what scopes the Bot per connected host.
 */
export const BOT_METADATA_KEY = "alp.bot";
const BOT_METADATA_VALUE = "personal-assistant";

export function buildBotMetadata(): Record<string, JsonValue> {
  return { [BOT_METADATA_KEY]: BOT_METADATA_VALUE };
}

function isBotAgent(agent: Agent): boolean {
  return agent.metadata?.[BOT_METADATA_KEY] === BOT_METADATA_VALUE && !agent.archivedAt;
}

/** The oldest live Bot agent on a host, so a stray second one never replaces the first. */
export function findBotAgent(agents: Iterable<Agent>): Agent | null {
  let found: Agent | null = null;
  for (const agent of agents) {
    if (!isBotAgent(agent)) continue;
    if (!found || agent.createdAt.getTime() < found.createdAt.getTime()) {
      found = agent;
    }
  }
  return found;
}

export type BotTarget =
  | { kind: "agent"; serverId: string; agentId: string; workspaceId: string | null }
  | { kind: "workspace-draft"; serverId: string; workspaceId: string; draftId: string }
  | { kind: "new-workspace-draft"; draftId: string };

/**
 * Where a Bot click goes. A live Bot on the active host wins, then any other host's Bot when
 * nothing is active (so Home never makes a second one). Otherwise it is a draft: the one already
 * pending is reused, so repeated clicks keep what was typed, else a fresh one. Without an active
 * workspace the draft lives in the New workspace screen, which holds the host/project picker.
 */
export function resolveBotTarget(input: {
  active: { serverId: string; workspaceId: string } | null;
  agentsByServer: ReadonlyMap<string, Iterable<Agent>>;
  /** A draft id handed out earlier whose Bot metadata is still unsent. */
  pendingWorkspaceDraftId: (serverId: string) => string | null;
  pendingNewWorkspaceDraftId: () => string | null;
  newDraftId: () => string;
}): BotTarget {
  const botOn = (serverId: string): BotTarget | null => {
    const agents = input.agentsByServer.get(serverId);
    const bot = agents ? findBotAgent(agents) : null;
    return bot
      ? { kind: "agent", serverId, agentId: bot.id, workspaceId: bot.workspaceId ?? null }
      : null;
  };

  if (input.active) {
    const { serverId, workspaceId } = input.active;
    return (
      botOn(serverId) ?? {
        kind: "workspace-draft",
        serverId,
        workspaceId,
        draftId: input.pendingWorkspaceDraftId(serverId) ?? input.newDraftId(),
      }
    );
  }
  for (const serverId of input.agentsByServer.keys()) {
    const target = botOn(serverId);
    if (target) return target;
  }
  return {
    kind: "new-workspace-draft",
    draftId: input.pendingNewWorkspaceDraftId() ?? input.newDraftId(),
  };
}
