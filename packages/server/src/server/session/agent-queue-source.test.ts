import { expect, test } from "vitest";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "../agent/agent-messages/index.js";
import { createAgentQueueBackend } from "./agent-queue-source.js";

test("the daemon's usage limit continuation is not in the queue clients sync", async () => {
  const agentMessages = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    isRunning: () => true,
    dispatch: async () => "turn_started",
    onError: (error) => {
      throw error;
    },
    schedule: () => () => undefined,
  });
  await agentMessages.enqueue({
    recipientId: "agent",
    text: "Continue",
    source: { kind: "usage-limit-reset" },
  });
  await agentMessages.enqueue({ recipientId: "agent", text: "A person's message" });
  expect((await agentMessages.list("agent")).items).toHaveLength(2);

  const backend = createAgentQueueBackend({ agentMessages });
  const synced = JSON.stringify(await backend.read({ agentId: "agent" }));
  expect(synced).toContain("A person's message");
  expect(synced).not.toContain("Continue");
  backend.close();
  await agentMessages.close();
});
