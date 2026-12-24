import os from "node:os";

import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import type { Logger } from "pino";

import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import { botIdOf } from "../bot-tool-policy.js";
import type { BotAutonomyStore } from "../bot-autonomy/store.js";
import { BotRegistry } from "./registry.js";
import { BotProfileService } from "./service.js";

export interface BotProfilesDependencies {
  alpHome: string;
  agentManager: Pick<AgentManager, "archiveAgentForClient">;
  agentStorage: Pick<AgentStorage, "listActive">;
  autonomyStore: Pick<BotAutonomyStore, "revokeAllForBot">;
  /** Ends the Bot's unfinished tasks. */
  cancelBotTasks: (botId: string) => Promise<number>;
  /** Called after a Bot is created or changed. */
  onChange?: (botId: string) => void;
  logger: Logger;
  homeDir?: () => string;
}

export function createBotProfiles(deps: BotProfilesDependencies): BotProfileService {
  const homeDir = deps.homeDir ?? os.homedir;
  const registry = new BotRegistry({
    alpHome: deps.alpHome,
    homeDir,
    logger: deps.logger,
    // The oldest live agent of the default Bot says where that Bot has always lived.
    findDefaultDirectory: async () => {
      const agents = (await deps.agentStorage.listActive()).filter(
        (agent) => botIdOf(agent.metadata) === DEFAULT_BOT_ID,
      );
      agents.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      return agents[0]?.cwd ?? null;
    },
  });
  return new BotProfileService({
    registry,
    homeDir,
    logger: deps.logger,
    ...(deps.onChange ? { onChange: deps.onChange } : {}),
    removal: {
      archiveBotAgents: async (botId) => {
        const agents = (await deps.agentStorage.listActive()).filter(
          (agent) => botIdOf(agent.metadata) === botId,
        );
        for (const agent of agents) await deps.agentManager.archiveAgentForClient(agent.id);
      },
      revokeBotGrants: async (botId, revokedBy) => {
        await deps.autonomyStore.revokeAllForBot(botId, revokedBy);
      },
      cancelBotTasks: async (botId) => {
        await deps.cancelBotTasks(botId);
      },
    },
  });
}
