import type { AgentManager } from "../../agent-manager.js";
import type { AgentStorage } from "../../agent-storage.js";
import type { AgentMessageDelivery } from "../../agent-messages/index.js";
import { botIdOf } from "../../bot-tool-policy.js";
import type { MessageReceipts } from "../../../message-receipts/index.js";
import { fingerprintRequest } from "../../../message-receipts/index.js";
import type { BotAgentOpening } from "../agent-opener.js";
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

/**
 * The Bot's live agent: the oldest one without a parent, as the app's Bot screen picks it, so a
 * stray second agent never takes the Bot over. Read from storage, so an idle agent that is not
 * loaded still counts; archived agents do not.
 */
export async function findOpenBotAgent(
  agentStorage: Pick<AgentStorage, "listActive">,
  botId: string,
): Promise<string | null> {
  const records = (await agentStorage.listActive()).filter(
    (record) => botIdOf(record.metadata) === botId && isTopLevelBotAgent(record),
  );
  records.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return records[0]?.id ?? null;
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
  /** Opens the agent of a Bot that has none (`BotAgentOpener.open`). */
  openAgent: (botId: string) => Promise<BotAgentOpening>;
}

/** The daemon's agents, queue and receipts as the dispatcher sees them. */
export function createBotTaskRuntime(deps: BotTaskRuntimeDependencies): BotTaskRuntime & {
  /** True when the message is gone and the provider never admitted it. */
  withdraw(agentId: string, messageId: string): Promise<boolean>;
} {
  return {
    findAgent: (botId) => findOpenBotAgent(deps.agentStorage, botId),

    openAgent: (botId) => deps.openAgent(botId),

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

    async send({
      agentId,
      messageId,
      taskId,
      title,
      text,
      beforeDispatch,
      onAdmitted,
      onHandedBack,
    }) {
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
            beforeDispatch,
            onAdmitted,
            onHandedBack,
          });
        },
      });
      return admitted ? "sent" : "already_delivered";
    },

    async wasDelivered(agentId, messageId) {
      let missing = false;
      await deps.receipts().accept({
        agentId,
        messageId,
        request: { kind: "bot-task", messageId },
        // Asked for, never admitted: only the receipt is being read.
        admit: async () => {
          missing = true;
        },
      });
      return !missing;
    },

    async withdraw(agentId, messageId) {
      const result = await deps.messages().withdraw(agentId, messageId);
      // `not_found` means someone else (a client) already took it back: it is gone all the same.
      return result.status !== "already_dispatching";
    },
  };
}
