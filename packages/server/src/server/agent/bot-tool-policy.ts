import type { AgentLaunchContext } from "./agent-sdk-types.js";
import type { ToolPolicy } from "@alp/protocol/agent-types";
import { ALP_MCP_SERVER_NAME } from "./runtime-mcp-config.js";

/** Metadata the app puts on the Bot agent (`packages/app/src/bot/bot-agent.ts`). */
export const BOT_METADATA_KEY = "alp.bot";
export const BOT_METADATA_VALUE = "personal-assistant";

/**
 * The Alp tools the Bot runs without asking: the read-only ones it uses to look up the user's
 * sessions, on this host and on connected hosts (`list_hosts` gives their `serverId`), and the
 * provider catalog it needs to delegate (`list_providers`, `list_models`, `inspect_provider`; the last
 * only reads provider state and draft controls, it creates nothing). Every state-changing tool (create, prompt, archive, kill, update, schedules,
 * workspaces, terminals, browser) is absent on purpose and keeps prompting.
 *
 * Trust model: the Bot is identified by its agent metadata, so any client that can create agents can
 * tag one as the Bot. What that unlocks here is read-only session information the client could
 * already list through the daemon API. A user grant adds more (`bot-autonomy/`, docs/bot.md), so
 * its gate also requires the Bot to have no parent and no Alp tool can set agent metadata.
 */
export const BOT_PREAPPROVED_ALP_TOOLS: readonly string[] = [
  "list_agents",
  "get_agent_status",
  "get_agent_activity",
  "list_workspaces",
  "list_hosts",
  "list_providers",
  "list_models",
  "inspect_provider",
];

export function isBotAgentMetadata(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.[BOT_METADATA_KEY] === BOT_METADATA_VALUE;
}

/** The launch-time grants for an agent: the Bot's read tools, nothing for any other agent. */
export function botToolPolicyFor(metadata: Record<string, unknown> | undefined): ToolPolicy | null {
  if (!isBotAgentMetadata(metadata)) return null;
  return {
    preapproved: BOT_PREAPPROVED_ALP_TOOLS.map((tool) => ({
      kind: "mcp" as const,
      server: ALP_MCP_SERVER_NAME,
      tool,
    })),
  };
}

export function attachBotToolPreapproval(
  context: AgentLaunchContext,
  metadata: Record<string, unknown> | undefined,
): void {
  const policy = botToolPolicyFor(metadata);
  if (policy) context.preapprovedAlpTools = policy;
}
