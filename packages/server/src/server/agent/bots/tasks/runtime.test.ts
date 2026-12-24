import { describe, expect, it, vi } from "vitest";

import { createBotTaskRuntime, isTopLevelBotAgent } from "./runtime.js";

interface Record {
  id: string;
  createdAt: string;
  metadata: { [key: string]: string };
  labels: { [key: string]: string };
}

const bot = (id: string, createdAt: string, botId = "default", labels = {}): Record => ({
  id,
  createdAt,
  metadata:
    botId === "default"
      ? { "alp.bot": "personal-assistant" }
      : { "alp.bot": "specialist", "alp.bot-id": botId },
  labels,
});

function setup(records: Record[] = []) {
  const manager = {
    hasInFlightRun: vi.fn(() => false),
    hasPendingPermissions: vi.fn(() => false),
    getAgentWaitingOn: vi.fn(() => 0),
    hasPendingWakeup: vi.fn(() => false),
    cancelAgentRun: vi.fn(async () => ({ status: "settled" }) as never),
  };
  const enqueue = vi.fn(async () => ({}) as never);
  const hasPending = vi.fn(() => false);
  const withdraw = vi.fn(async () => ({}) as never);
  const accepted: string[] = [];
  let delivered = false;
  const runtime = createBotTaskRuntime({
    openAgent: async () => ({ kind: "blocked", reason: "no_ready_provider" }),
    agentManager: manager,
    agentStorage: { listActive: async () => records as never },
    messages: () => ({ enqueue, hasPending, withdraw }) as never,
    receipts: () => ({
      accept: async ({ messageId, admit }) => {
        accepted.push(messageId);
        if (!delivered) await admit();
      },
    }),
  });
  return {
    runtime,
    manager,
    enqueue,
    hasPending,
    withdraw,
    accepted,
    setDelivered: () => (delivered = true),
  };
}

describe("isTopLevelBotAgent", () => {
  it("is a Bot's own agent, not a worker and not a plain agent", () => {
    expect(isTopLevelBotAgent(bot("a", "2026-01-01"))).toBe(true);
    expect(isTopLevelBotAgent(bot("a", "2026-01-01", "devops"))).toBe(true);
    expect(
      isTopLevelBotAgent(bot("a", "2026-01-01", "default", { "paseo.parent-agent-id": "p" })),
    ).toBe(false);
    expect(isTopLevelBotAgent({ metadata: {}, labels: {} })).toBe(false);
    expect(isTopLevelBotAgent({ metadata: { "alp.bot": "specialist" }, labels: {} })).toBe(false);
  });
});

describe("Bot task runtime", () => {
  describe("finding a Bot's agent", () => {
    it("takes the oldest agent of that Bot, as the app does, and only its own", async () => {
      const { runtime } = setup([
        bot("old", "2026-01-01T00:00:00Z"),
        bot("new", "2026-02-01T00:00:00Z"),
        bot("other", "2026-03-01T00:00:00Z", "devops"),
        bot("worker", "2026-04-01T00:00:00Z", "default", { "paseo.parent-agent-id": "new" }),
        { id: "plain", createdAt: "2026-05-01T00:00:00Z", metadata: {}, labels: {} },
      ]);
      expect(await runtime.findAgent("default")).toBe("old");
      expect(await runtime.findAgent("devops")).toBe("other");
      expect(await runtime.findAgent("missing")).toBeNull();
    });
  });

  describe("telling a Bot that is still busy from one that has ended", () => {
    it.each([
      [
        "a turn runs",
        (m: ReturnType<typeof setup>) => m.manager.hasInFlightRun.mockReturnValue(true),
      ],
      [
        "a permission waits",
        (m: ReturnType<typeof setup>) => m.manager.hasPendingPermissions.mockReturnValue(true),
      ],
      [
        "it waits for its worker or background work",
        (m: ReturnType<typeof setup>) => m.manager.getAgentWaitingOn.mockReturnValue(1),
      ],
      [
        "a wakeup is planned",
        (m: ReturnType<typeof setup>) => m.manager.hasPendingWakeup.mockReturnValue(true),
      ],
      [
        "a message is queued for it",
        (m: ReturnType<typeof setup>) => m.hasPending.mockReturnValue(true),
      ],
    ])("is blocked while %s", (_label, block) => {
      const s = setup();
      expect(s.runtime.isBlocked("a")).toBe(false);
      block(s);
      expect(s.runtime.isBlocked("a")).toBe(true);
    });
  });

  describe("stopping work", () => {
    it("reads the turn, the workers it waits for, and stops the turn", async () => {
      const s = setup();
      expect(s.runtime.isTurnRunning("a")).toBe(false);
      s.manager.hasInFlightRun.mockReturnValue(true);
      expect(s.runtime.isTurnRunning("a")).toBe(true);
      expect(s.runtime.hasWaitingWork("a")).toBe(false);
      s.manager.getAgentWaitingOn.mockReturnValue(2);
      expect(s.runtime.hasWaitingWork("a")).toBe(true);
      await s.runtime.interrupt("a");
      expect(s.manager.cancelAgentRun).toHaveBeenCalledWith("a");
    });
  });

  describe("sending a task", () => {
    it("queues it behind the running turn, marked as a Bot task, without waking an archived Bot", async () => {
      const s = setup();
      const result = await s.runtime.send({
        agentId: "a",
        messageId: "bot-task:t1:1",
        taskId: "t1",
        title: "#1 Deploy",
        text: "Task",
      });
      expect(result).toBe("sent");
      expect(s.accepted).toEqual(["bot-task:t1:1"]);
      expect(s.enqueue).toHaveBeenCalledTimes(1);
      const [message] = s.enqueue.mock.calls[0] as unknown as [Record<string, unknown>];
      expect(message).toMatchObject({
        recipientId: "a",
        messageId: "bot-task:t1:1",
        source: { kind: "bot-task", taskId: "t1", title: "#1 Deploy" },
        unarchive: false,
      });
      // Not steering, not interrupting: the default is to wait for the turn that runs.
      expect(message).not.toHaveProperty("activeTurnBehavior");
      expect(typeof message.fingerprint).toBe("string");
    });

    it("does not put a message in the queue again when an earlier process delivered it", async () => {
      const s = setup();
      s.setDelivered();
      expect(
        await s.runtime.send({
          agentId: "a",
          messageId: "bot-task:t1:1",
          taskId: "t1",
          title: "#1 Deploy",
          text: "Task",
        }),
      ).toBe("already_delivered");
      expect(s.enqueue).not.toHaveBeenCalled();
    });

    it("takes a message back from the queue", async () => {
      const s = setup();
      await s.runtime.withdraw("a", "bot-task:t1:1");
      expect(s.withdraw).toHaveBeenCalledWith("a", "bot-task:t1:1");
    });
  });
});
