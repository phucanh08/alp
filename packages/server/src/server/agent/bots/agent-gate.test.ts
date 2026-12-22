import { describe, expect, it } from "vitest";

import { BotAgentExistsError, BotAgentGate } from "./agent-gate.js";

const specialist = { "alp.bot": "specialist", "alp.bot-id": "devops" };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("BotAgentGate", () => {
  it("runs the tasks of one Bot one after the other, even when one throws", async () => {
    const gate = new BotAgentGate(async () => null);
    const events: string[] = [];
    const hold = deferred();
    const first = gate.exclusive("devops", async () => {
      events.push("first:start");
      await hold.promise;
      events.push("first:end");
      throw new Error("boom");
    });
    const second = gate.exclusive("devops", async () => {
      events.push("second");
    });
    const other = gate.exclusive("ops", async () => {
      events.push("other");
    });
    await other;
    expect(events).toEqual(["first:start", "other"]);
    hold.resolve();
    await expect(first).rejects.toThrow("boom");
    await second;
    expect(events).toEqual(["first:start", "other", "first:end", "second"]);
  });

  it("lets a create through while the Bot has no live agent", async () => {
    const gate = new BotAgentGate(async () => null);
    await expect(gate.guardCreate({ metadata: specialist }, async () => "made")).resolves.toBe(
      "made",
    );
  });

  it("refuses a create when the Bot has a live agent", async () => {
    const gate = new BotAgentGate(async () => "agent-1");
    const error = await gate
      .guardCreate({ metadata: specialist }, async () => "made")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BotAgentExistsError);
    expect(error).toMatchObject({ code: "bot_agent_exists", botId: "devops", agentId: "agent-1" });
  });

  it("lets only one of two creates through when they arrive together", async () => {
    let live: string | null = null;
    const gate = new BotAgentGate(async () => live);
    const create = async () => {
      await Promise.resolve();
      live = "agent-1";
      return "made";
    };
    const results = await Promise.allSettled([
      gate.guardCreate({ metadata: specialist }, create),
      gate.guardCreate({ metadata: specialist }, create),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  });

  it("does not look at agents that are not a Bot's own", async () => {
    const gate = new BotAgentGate(async () => "agent-1");
    await expect(gate.guardCreate({}, async () => "plain")).resolves.toBe("plain");
    await expect(
      gate.guardCreate({ metadata: { "alp.bot": "specialist" } }, async () => "no id"),
    ).resolves.toBe("no id");
    await expect(
      gate.guardCreate(
        { metadata: specialist, labels: { "paseo.parent-agent-id": "main" } },
        async () => "worker",
      ),
    ).resolves.toBe("worker");
    await expect(
      gate.guardCreate({ metadata: specialist, callerAgentId: "main" }, async () => "called"),
    ).resolves.toBe("called");
  });
});
