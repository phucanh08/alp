import { describe, expect, it, vi } from "vitest";

import { markBotMessageDelivered } from "./delivered.js";

describe("markBotMessageDelivered", () => {
  const make = (receipt: (() => Promise<unknown>) | null) => {
    const dispatcher = { delivered: vi.fn(async () => undefined) };
    const results = { delivered: vi.fn(async () => undefined) };
    return {
      dispatcher,
      results,
      run: () =>
        markBotMessageDelivered({
          recipientId: "agent-1",
          messageId: "bot-task-result:t1:1",
          completeReceipt: receipt,
          dispatcher,
          results,
        }),
    };
  };

  it("writes the receipt, then marks the task and the result", async () => {
    const order: string[] = [];
    const h = make(async () => order.push("receipt"));
    h.dispatcher.delivered.mockImplementation(async () => void order.push("task"));
    h.results.delivered.mockImplementation(async () => void order.push("result"));
    await h.run();
    expect(order[0]).toBe("receipt");
    expect(order.sort()).toEqual(["receipt", "result", "task"]);
  });

  it("still marks the task and the result when the receipt cannot be written, then reports it", async () => {
    const h = make(async () => {
      throw new Error("receipt disk full");
    });
    await expect(h.run()).rejects.toThrow("receipt disk full");
    expect(h.dispatcher.delivered).toHaveBeenCalledWith("agent-1", "bot-task-result:t1:1");
    expect(h.results.delivered).toHaveBeenCalledWith("agent-1", "bot-task-result:t1:1");
  });

  it("lets one mark fail without skipping the other", async () => {
    const h = make(null);
    h.dispatcher.delivered.mockRejectedValue(new Error("tasks.json down"));
    await expect(h.run()).rejects.toThrow("tasks.json down");
    expect(h.results.delivered).toHaveBeenCalled();
  });
});
