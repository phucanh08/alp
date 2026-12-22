import type { AgentManager } from "../../agent-manager.js";
import type { AgentStorage } from "../../agent-storage.js";
import type { AgentMessageDelivery } from "../../agent-messages/index.js";
import { botIdOf } from "../../bot-tool-policy.js";
import type { MessageReceipts } from "../../../message-receipts/index.js";
import { fingerprintRequest } from "../../../message-receipts/index.js";
import type { BotTaskRuntime } from "./dispatcher.js";

/** Wire label namespace shared with Paseo clients; an agent that has this label has a parent. */
const PARENT_AGENT_LABEL = "paseo.parent-agent-id";

/** The Bot's own agent: tagged for the Bot and created by a person, never by another agent. */
export function isTopLevelBotAgent(record: {
  metadata?: Record<string, unknown> | undefined;
  labels?: Record<string, string> | undefined;
}): boolean {
  return botIdOf(record.metadata) !== null && !record.labels?.[PARENT_AGENT_LABEL];
}

export interface BotTaskRuntimeDependencies {
  agentManager: Pick<
    AgentManager,
    | "hasInFlightRun"
    | "hasPendingPermissions"
    | "getAgentWaitingOn"
    | "hasPendingWakeup"
    | "cancelAgentRun"
  >;
  agentStorage: Pick<AgentStorage, "listActive">;
  messages: () => Pick<AgentMessageDelivery, "enqueue" | "hasPending" | "withdraw">;
  receipts: () => Pick<MessageReceipts, "accept">;
}

/** The daemon's agents, queue and receipts as the dispatcher sees them. */
export function createBotTaskRuntime(deps: BotTaskRuntimeDependencies): BotTaskRuntime & {
  withdraw(agentId: string, messageId: string): Promise<void>;
} {
  return {
    async findAgent(botId) {
      const records = (await deps.agentStorage.listActive()).filter(
        (record) => botIdOf(record.metadata) === botId && isTopLevelBotAgent(record),
      );
      // The oldest, as the app's Bot screen picks it: a stray second agent never takes the Bot over.
      records.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      return records[0]?.id ?? null;
    },

    isBlocked(agentId) {
      const { agentManager } = deps;
      return (
        agentManager.hasInFlightRun(agentId) ||
        agentManager.hasPendingPermissions(agentId) ||
        agentManager.getAgentWaitingOn(agentId) > 0 ||
        agentManager.hasPendingWakeup(agentId) ||
        deps.messages().hasPending(agentId)
      );
    },

    isTurnRunning: (agentId) => deps.agentManager.hasInFlightRun(agentId),
    hasWaitingWork: (agentId) => deps.agentManager.getAgentWaitingOn(agentId) > 0,
    async interrupt(agentId) {
      await deps.agentManager.cancelAgentRun(agentId);
    },

    async send({ agentId, messageId, taskId, title, text }) {
      const request = { kind: "bot-task", messageId };
      let admitted = false;
      await deps.receipts().accept({
        agentId,
        messageId,
        request,
        admit: async () => {
          admitted = true;
          // No `activeTurnBehavior`: the message queues behind whatever turn runs, so a task never
          // cuts a chat with the user short. `unarchive: false`: an archived Bot stays archived.
          await deps.messages().enqueue({
            recipientId: agentId,
            messageId,
            fingerprint: fingerprintRequest(request),
            source: { kind: "bot-task", taskId, title },
            text,
            unarchive: false,
          });
        },
      });
      return admitted ? "sent" : "already_delivered";
    },

    async withdraw(agentId, messageId) {
      await deps.messages().withdraw(agentId, messageId);
    },
  };
}
