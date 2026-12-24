import type { AgentLaunchContext } from "./agent-sdk-types.js";
import type { ToolPolicy } from "@alp/protocol/agent-types";
import {
  BOT_ID_METADATA_KEY,
  BOT_MEMORY_LAYOUT_KEY,
  BOT_METADATA_KEY,
  BOT_METADATA_VALUE,
  BOT_SPECIALIST_METADATA_VALUE,
} from "@alp/protocol/bot-agent-launch";
import { BOT_ID_PATTERN } from "@alp/protocol/bots";
import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import { ALP_MCP_SERVER_NAME } from "./runtime-mcp-config.js";

// The metadata a Bot's agent carries is built in the protocol package, where the app and the
// daemon (which opens a Bot's agent when it has tasks) share it.
export {
  BOT_ID_METADATA_KEY,
  BOT_METADATA_KEY,
  BOT_METADATA_VALUE,
  BOT_SPECIALIST_METADATA_VALUE,
} from "@alp/protocol/bot-agent-launch";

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
export { BOT_MEMORY_LAYOUT_KEY } from "@alp/protocol/bot-agent-launch";
export const BOT_MEMORY_LAYOUT_PROJECT = "project";

/** The project-memory tools the Bot runs without asking; they only touch its own `.alp/memory`. */
export const BOT_PROJECT_MEMORY_TOOLS: readonly string[] = [
  "list_project_memory",
  "read_project_memory",
  "write_project_memory",
  "delete_project_memory",
  "read_project_skill",
];

/**
 * The tools a Bot has for its task queue: read its own list and report on its running task. The
 * handlers answer only to the Bot's own agent, so preapproving them gives a Bot nothing it could
 * not already do. A specialist with no valid id has no queue and gets neither.
 */
export const BOT_TASK_TOOLS: readonly string[] = ["list_bot_tasks", "report_bot_task"];

/**
 * The tools a Main has to give work to the Bots of its project. Preapproved for every agent that is
 * not a Bot: the handlers answer only to a top-level agent in a project a Bot looks after, so the
 * grant gives a worker or a stray agent nothing (`bots/tasks/delegation.ts`).
 */
export const MAIN_BOT_TASK_TOOLS: readonly string[] = [
  "list_project_bots",
  "give_bot_task",
  "list_given_bot_tasks",
  "cancel_given_bot_task",
];

/**
 * True for the default Bot and for a specialist, whether or not the specialist names a valid id.
 * Every limit on the Bot (read tools, mode ceiling, schedule ceiling, no parent) hangs on this, so
 * a specialist with a missing or broken id still gets the limits and none of the grants.
 */
export function isBotAgentMetadata(metadata: Record<string, unknown> | undefined): boolean {
  const kind = metadata?.[BOT_METADATA_KEY];
  return kind === BOT_METADATA_VALUE || kind === BOT_SPECIALIST_METADATA_VALUE;
}

/**
 * The Bot's id. `personal-assistant` is always the default Bot, whatever else the metadata says.
 * A specialist is only a Bot with a valid `alp.bot-id`; without one there is no id and no grant.
 */
export function botIdOf(metadata: Record<string, unknown> | undefined): string | null {
  const kind = metadata?.[BOT_METADATA_KEY];
  if (kind === BOT_METADATA_VALUE) return DEFAULT_BOT_ID;
  if (kind !== BOT_SPECIALIST_METADATA_VALUE) return null;
  const id = metadata?.[BOT_ID_METADATA_KEY];
  return typeof id === "string" && id !== DEFAULT_BOT_ID && BOT_ID_PATTERN.test(id) ? id : null;
}

/**
 * A Bot whose memory is the project memory of its own directory. A specialist has no older layout,
 * so it always is; the default Bot is only when its app tagged it.
 */
export function usesBotProjectMemory(metadata: Record<string, unknown> | undefined): boolean {
  if (metadata?.[BOT_METADATA_KEY] === BOT_SPECIALIST_METADATA_VALUE) return true;
  return (
    isBotAgentMetadata(metadata) && metadata?.[BOT_MEMORY_LAYOUT_KEY] === BOT_MEMORY_LAYOUT_PROJECT
  );
}

/** The launch-time grants for an agent: the Bot's read tools, nothing for any other agent. */
export function botToolPolicyFor(metadata: Record<string, unknown> | undefined): ToolPolicy | null {
  if (!isBotAgentMetadata(metadata)) return null;
  const tools = [
    ...BOT_PREAPPROVED_ALP_TOOLS,
    ...(usesBotProjectMemory(metadata) ? BOT_PROJECT_MEMORY_TOOLS : []),
    ...(botIdOf(metadata) !== null ? BOT_TASK_TOOLS : []),
  ];
  return {
    preapproved: tools.map((tool) => ({
      kind: "mcp" as const,
      server: ALP_MCP_SERVER_NAME,
      tool,
    })),
  };
}

/**
 * What every agent runs without asking: a Bot's tools for a Bot, the Main's tools for any other.
 * `own` is the agent's own policy. One that refuses what it does not list (`unmatched: "deny"`, as a
 * daemon execution's has) is not widened: it gets no Main tools, so its policy binds it as written.
 */
export function launchToolPolicyFor(
  metadata: Record<string, unknown> | undefined,
  own?: ToolPolicy | undefined,
): ToolPolicy {
  const bot = botToolPolicyFor(metadata);
  if (bot) return bot;
  if (own?.unmatched === "deny") return { preapproved: [] };
  return {
    preapproved: MAIN_BOT_TASK_TOOLS.map((tool) => ({
      kind: "mcp" as const,
      server: ALP_MCP_SERVER_NAME,
      tool,
    })),
  };
}

export function attachBotToolPreapproval(
  context: AgentLaunchContext,
  metadata: Record<string, unknown> | undefined,
  own?: ToolPolicy | undefined,
): void {
  context.preapprovedAlpTools = launchToolPolicyFor(metadata, own);
}
