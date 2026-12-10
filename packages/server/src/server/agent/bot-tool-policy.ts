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
  "inspect_workspace",
  "list_hosts",
  "list_providers",
  "list_models",
  "inspect_provider",
];

/**
 * COMPAT(botProjectMemory): added in v0.20.0, remove after the next stable release. An app that
 * keeps the Bot's memory in `.alp/memory` (its system prompt says so) tags the Bot with this entry;
 * an older app's Bot keeps `MEMORY.md` in its directory root and must not also get project memory.
 */
export const BOT_MEMORY_LAYOUT_KEY = "alp.bot.memory";
export const BOT_MEMORY_LAYOUT_PROJECT = "project";

/** The project-memory tools the Bot runs without asking; they only touch its own `.alp/memory`. */
export const BOT_PROJECT_MEMORY_TOOLS: readonly string[] = [
  "list_project_memory",
  "read_project_memory",
  "write_project_memory",
  "delete_project_memory",
  "read_project_skill",
];

export function isBotAgentMetadata(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.[BOT_METADATA_KEY] === BOT_METADATA_VALUE;
}

/** A Bot whose memory is the project memory of its own directory. */
export function usesBotProjectMemory(metadata: Record<string, unknown> | undefined): boolean {
  return (
    isBotAgentMetadata(metadata) && metadata?.[BOT_MEMORY_LAYOUT_KEY] === BOT_MEMORY_LAYOUT_PROJECT
  );
}

/** The launch-time grants for an agent: the Bot's read tools, nothing for any other agent. */
export function botToolPolicyFor(metadata: Record<string, unknown> | undefined): ToolPolicy | null {
  if (!isBotAgentMetadata(metadata)) return null;
  const tools = usesBotProjectMemory(metadata)
    ? [...BOT_PREAPPROVED_ALP_TOOLS, ...BOT_PROJECT_MEMORY_TOOLS]
    : BOT_PREAPPROVED_ALP_TOOLS;
  return {
    preapproved: tools.map((tool) => ({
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
