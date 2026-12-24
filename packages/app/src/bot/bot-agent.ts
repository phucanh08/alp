import {
  BOT_ID_METADATA_KEY,
  BOT_METADATA_KEY,
  BOT_METADATA_VALUE,
  BOT_SPECIALIST_METADATA_VALUE as SPECIALIST_METADATA_VALUE,
} from "@alp/protocol/bot-agent-launch";
import { BOT_ID_PATTERN } from "@alp/protocol/bots";
import type { Agent } from "@/stores/session-store";

/**
 * The Bot's agent is an ordinary agent that carries this metadata entry, so no protocol or
 * persistence of its own is needed: the daemon stores it with the agent, which is how a reopened
 * Bot finds its earlier conversation. The `/bot` screen creates it in the Bot's own directory,
 * never in a workspace the user opened.
 */
export {
  BOT_ID_METADATA_KEY,
  BOT_MEMORY_LAYOUT_KEY,
  BOT_METADATA_KEY,
  buildBotMetadata,
  buildSpecialistMetadata,
} from "@alp/protocol/bot-agent-launch";

/** The first Bot, whose agent and directory predate several Bots. */
export const DEFAULT_BOT_ID = "default";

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
