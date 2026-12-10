import type { JsonValue } from "@alp/protocol/agent-types";
import type { Agent } from "@/stores/session-store";
import type { BotMemoryLayout } from "./bot-memory";

/**
 * The Bot's agent is an ordinary agent that carries this metadata entry, so no protocol or
 * persistence of its own is needed: the daemon stores it with the agent, which is how a reopened
 * Bot finds its earlier conversation. The `/bot` screen creates it in the Bot's own directory,
 * never in a workspace the user opened.
 */
export const BOT_METADATA_KEY = "alp.bot";
const BOT_METADATA_VALUE = "personal-assistant";

// COMPAT(botProjectMemory): added in v0.20.0, remove with the "root" layout. Tells the daemon this
// Bot's system prompt keeps memory in `.alp/memory`, so it adds project memory and moves the old files.
export const BOT_MEMORY_LAYOUT_KEY = "alp.bot.memory";

export function buildBotMetadata(layout: BotMemoryLayout = "root"): Record<string, JsonValue> {
  return {
    [BOT_METADATA_KEY]: BOT_METADATA_VALUE,
    ...(layout === "project" ? { [BOT_MEMORY_LAYOUT_KEY]: "project" } : {}),
  };
}

/** True for a Bot agent live or archived: workers keep pointing at the Bot that created them. */
export function hasBotMetadata(agent: Agent): boolean {
  return agent.metadata?.[BOT_METADATA_KEY] === BOT_METADATA_VALUE;
}

export function isBotAgent(agent: Agent): boolean {
  return hasBotMetadata(agent) && !agent.archivedAt;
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
