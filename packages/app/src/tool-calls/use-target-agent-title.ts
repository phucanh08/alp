import type { ToolCallDetail, McpToolIdentity } from "@alp/protocol/agent-types";
import { getAlpToolTargetAgentId } from "@alp/protocol/alp-tool-presentation/index";
import { useSessionStore } from "@/stores/session-store";

/** Title of the agent a Alp tool call acts on, when this host knows it. */
export function useTargetAgentTitle(input: {
  serverId: string | undefined;
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail | undefined;
}): string | undefined {
  const agentId = getAlpToolTargetAgentId(input.toolName, input.detail, input.mcp);
  const { serverId } = input;
  return useSessionStore((state) => {
    if (!serverId || !agentId) return undefined;
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.title ?? undefined;
  });
}
