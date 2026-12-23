import { useMemo } from "react";
import { useSessionStore } from "@/stores/session-store";
import { findBotAgent } from "./bot-agent";

export interface BotAgentRef {
  serverId: string;
  agentId: string;
}

/**
 * The agent of one Bot on the host that holds it, so a reopened Bot continues its real
 * conversation. Bot ids are unique per host only: a host other than `serverId` may hold a Bot of
 * the same id, and its agent is never taken for this one. With no host chosen there is no agent.
 */
export function useExistingBotAgent(botId: string, serverId: string | null): BotAgentRef | null {
  const agentId = useSessionStore((state) => {
    if (!serverId) return null;
    const session = state.sessions[serverId];
    return session ? (findBotAgent(session.agents.values(), botId)?.id ?? null) : null;
  });
  return useMemo(() => (serverId && agentId ? { serverId, agentId } : null), [agentId, serverId]);
}
