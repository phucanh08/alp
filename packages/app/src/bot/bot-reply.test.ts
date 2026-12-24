import { describe, expect, it, vi } from "vitest";
import { createReplySender } from "./bot-reply";

interface Request {
  id: string;
  replyId: string;
  questionId?: string;
  text: string;
}

function setup(reply: (request: Request) => Promise<void>) {
  let counter = 0;
  const calls: Request[] = [];
  const sender = createReplySender({
    reply: (request) => {
      calls.push(request);
      return reply(request);
    },
    newId: () => `r${++counter}`,
  });
  return { sender, calls };
}

describe("createReplySender", () => {
  it("sends a double tap once: the second call is the first", async () => {
    let finish: () => void = () => {};
    const { sender, calls } = setup(() => new Promise<void>((resolve) => (finish = resolve)));
    const first = sender.send("t17", "ok deploy", "q1");
    const second = sender.send("t17", "ok deploy", "q1");
    expect(second).toBe(first);
    finish();
    await Promise.all([first, second]);
    expect(calls).toEqual([{ id: "t17", replyId: "r1", questionId: "q1", text: "ok deploy" }]);
  });

  it("retries a failed send with the same replyId, so a lost response cannot save it twice", async () => {
    const reply = vi
      .fn<(request: Request) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);
    const { sender, calls } = setup(reply);
    await expect(sender.send("t17", "ok")).rejects.toThrow("offline");
    await sender.send("t17", "ok");
    expect(calls.map((call) => call.replyId)).toEqual(["r1", "r1"]);
  });

  it("gives an edited text, another task, or a repeat after success its own replyId", async () => {
    const { sender, calls } = setup(async () => {});
    await sender.send("t17", "ok");
    await sender.send("t17", "ok");
    await sender.send("t14", "ok");
    expect(calls.map((call) => call.replyId)).toEqual(["r1", "r2", "r3"]);

    const failing = setup(async () => {
      throw new Error("x");
    });
    await expect(failing.sender.send("t1", "a")).rejects.toThrow();
    await expect(failing.sender.send("t1", "b")).rejects.toThrow();
    expect(failing.calls.map((call) => call.replyId)).toEqual(["r1", "r2"]);
  });

  it("knows the id of an answer that was sent and not confirmed", async () => {
    const { sender } = setup(async () => {
      throw new Error("x");
    });
    expect(sender.pendingId("t1", "a")).toBeNull();
    await expect(sender.send("t1", "a")).rejects.toThrow();
    expect(sender.pendingId("t1", "a")).toBe("r1");
    expect(sender.pendingId("t1", "b")).toBeNull();
    expect(sender.pendingId("t2", "a")).toBeNull();
  });

  it("answers only the task it was asked about", async () => {
    const { sender, calls } = setup(async () => {});
    await sender.send("t17", "ok deploy");
    expect(calls.map((call) => call.id)).toEqual(["t17"]);
  });
});

describe("createReplySender and the question", () => {
  it("keeps the first questionId across a retry of the same answer", async () => {
    const reply = vi
      .fn<(request: Request) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);
    const { sender, calls } = setup(reply);
    await expect(sender.send("t17", "ok", "q1")).rejects.toThrow();
    await sender.send("t17", "ok", "q2");
    expect(calls.map((call) => call.questionId)).toEqual(["q1", "q1"]);
  });

  it("starts a fresh answer, with a new id, after the old one was dropped", async () => {
    const { sender, calls } = setup(async () => {
      throw new Error("x");
    });
    await expect(sender.send("t17", "ok", "q1")).rejects.toThrow();
    sender.discard("t17", "ok");
    await expect(sender.send("t17", "ok", "q2")).rejects.toThrow();
    expect(calls.map((call) => [call.replyId, call.questionId])).toEqual([
      ["r1", "q1"],
      ["r2", "q2"],
    ]);
  });
});
