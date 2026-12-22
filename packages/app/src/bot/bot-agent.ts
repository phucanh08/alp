import type { JsonValue } from "@alp/protocol/agent-types";
import { BOT_ID_PATTERN } from "@alp/protocol/bots";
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
/** Every other Bot: an app from before several Bots only looks for `personal-assistant`. */
const SPECIALIST_METADATA_VALUE = "specialist";
export const BOT_ID_METADATA_KEY = "alp.bot-id";

/** The first Bot, whose agent and directory predate several Bots. */
export const DEFAULT_BOT_ID = "default";

// COMPAT(botProjectMemory): added in v0.20.0, remove with the "root" layout. Tells the daemon this
// Bot's system prompt keeps memory in `.alp/memory`, so it adds project memory and moves the old files.
export const BOT_MEMORY_LAYOUT_KEY = "alp.bot.memory";

export function buildBotMetadata(layout: BotMemoryLayout = "root"): Record<string, JsonValue> {
  return {
    [BOT_METADATA_KEY]: BOT_METADATA_VALUE,
    ...(layout === "project" ? { [BOT_MEMORY_LAYOUT_KEY]: "project" } : {}),
  };
}

/** What a Bot other than the default one carries; the daemon gives it project memory by itself. */
export function buildSpecialistMetadata(botId: string): Record<string, JsonValue> {
  return { [BOT_METADATA_KEY]: SPECIALIST_METADATA_VALUE, [BOT_ID_METADATA_KEY]: botId };
}

/**
 * Which Bot an agent is. `personal-assistant` is always the default Bot, whatever else it
 * carries. A specialist with no usable id is a Bot of nobody the app knows.
 */
export function botIdOfAgent(agent: Agent): string | null {
  const kind = agent.metadata?.[BOT_METADATA_KEY];
  if (kind === BOT_METADATA_VALUE) return DEFAULT_BOT_ID;
  if (kind !== SPECIALIST_METADATA_VALUE) return null;
  const id = agent.metadata?.[BOT_ID_METADATA_KEY];
  return typeof id === "string" && id !== DEFAULT_BOT_ID && BOT_ID_PATTERN.test(id) ? id : null;
}

/** True for the agent of any Bot, live or archived: workers keep pointing at the Bot that created them. */
export function hasBotMetadata(agent: Agent): boolean {
  const kind = agent.metadata?.[BOT_METADATA_KEY];
  return kind === BOT_METADATA_VALUE || kind === SPECIALIST_METADATA_VALUE;
}

export function isBotAgent(agent: Agent): boolean {
  return hasBotMetadata(agent) && !agent.archivedAt;
}

/** The oldest live agent of one Bot, so a stray second one never replaces the first. */
export function findBotAgent(
  agents: Iterable<Agent>,
  botId: string = DEFAULT_BOT_ID,
): Agent | null {
  let found: Agent | null = null;
  for (const agent of agents) {
    if (!isBotAgent(agent) || botIdOfAgent(agent) !== botId) continue;
    if (!found || agent.createdAt.getTime() < found.createdAt.getTime()) {
      found = agent;
    }
  }
  return found;
}
