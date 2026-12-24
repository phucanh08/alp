import type { QueuedAgentMessagePayload, QueuedMessageSender } from "@alp/protocol/messages";
import { AgentQueueCollection } from "@alp/protocol/sync/resources";
import type {
  AgentMessageDelivery,
  PersistedQueuedMessage,
} from "../agent/agent-messages/index.js";
import { createMemoryCollectionBackend, type MemoryCollectionBackend } from "../sync/index.js";

export type AgentQueueBackend = MemoryCollectionBackend<
  { agentId: string },
  QueuedAgentMessagePayload,
  { held: boolean }
>;

/**
 * The daemon's own messages are not in the queue clients see: its usage-limit continuation waits
 * as background work with its own Cancel, and a Bot task is in the task list. Clients reject a
 * sender kind they do not know.
 */
function isListed(record: PersistedQueuedMessage): boolean {
  return record.source?.kind !== "usage-limit-reset" && record.source?.kind !== "bot-task";
}

function toQueuedMessageSender(source: PersistedQueuedMessage["source"]): QueuedMessageSender {
  if (!source || source.kind === "usage-limit-reset" || source.kind === "bot-task") {
    return { kind: "user" };
  }
  switch (source.kind) {
    case "agent-message":
      return {
        kind: "agent_message",
        agentId: source.agentId,
        ...(source.serverId ? { serverId: source.serverId } : {}),
        ...(source.title ? { title: source.title } : {}),
      };
    case "agent-notification":
      return {
        kind: "agent_notification",
        agentId: source.agentId,
        ...(source.serverId ? { serverId: source.serverId } : {}),
        ...(source.title ? { title: source.title } : {}),
        event: source.event,
      };
    case "change-request-update":
      return {
        kind: "change_request_update",
        url: source.url,
      };
  }
}

export function toQueuedAgentMessagePayload(
  record: PersistedQueuedMessage,
): QueuedAgentMessagePayload {
  return {
    id: record.id,
    seq: record.seq,
    enqueuedAt: record.enqueuedAt,
    text: record.text,
    ...(record.attachments.length > 0 ? { attachments: record.attachments } : {}),
    ...(record.providerSwitch ? { providerSwitch: record.providerSwitch } : {}),
    sender: toQueuedMessageSender(record.source),
    held: record.held,
    state: record.state,
  };
}

/**
 * The agent queue as a synced collection. Queue changes re-read only partitions someone
 * subscribes to; the rest are marked stale and re-read when a client returns.
 */
export function createAgentQueueBackend(options: {
  agentMessages: Pick<AgentMessageDelivery, "list" | "onChange">;
  onError?: (error: unknown, args: { agentId: string }) => void;
}): AgentQueueBackend {
  const { agentMessages } = options;
  return createMemoryCollectionBackend({
    resource: AgentQueueCollection,
    read: async ({ agentId }) => {
      const { held, items } = await agentMessages.list(agentId);
      return { items: items.filter(isListed).map(toQueuedAgentMessagePayload), meta: { held } };
    },
    onChange: (notify) => agentMessages.onChange((agentId) => notify({ agentId })),
    onError: options.onError,
  });
}
