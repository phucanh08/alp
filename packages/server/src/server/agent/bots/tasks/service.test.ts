import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { BotTaskService } from "./service.js";
import { BotTaskError, BotTaskStore } from "./store.js";

const logger = pino({ level: "silent" });
const user = { kind: "user" } as const;

describe("BotTaskService", () => {
  let alpHome: string;
  let store: BotTaskStore;
  let agents: Map<string, string | null>;
  let withdraw: ReturnType<typeof vi.fn>;
  let stopWork: ReturnType<typeof vi.fn>;
  let messageTakenBack: ReturnType<typeof vi.fn>;
  let service: BotTaskService;
  let profilesSaved: boolean;
  let n: number;

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-service-", { cleanup: "manual" });
    n = 1;
    store = new BotTaskStore({ alpHome, newId: () => `t${n++}` });
    agents = new Map([["default", "agent-1"]]);
    withdraw = vi.fn(async () => undefined);
    stopWork = vi.fn(async () => undefined);
    messageTakenBack = vi.fn();
    profilesSaved = true;
    service = new BotTaskService({
      store,
      dispatcher: {
        poke: () => undefined,
        stopWork,
        messageTakenBack,
        onBlockedChange: () => () => undefined,
        blockedOf: async (botId) => (agents.get(botId) ? null : "no_agent"),
      },
      runtime: { withdraw },
      hasBot: async (botId) => agents.has(botId),
      profilesSaved: async () => profilesSaved,
      logger,
    });
  });
  afterEach(() => removeTempDirSync(alpHome));

  it("at startup ends the tasks of a Bot with no profile, and tells the Main", async () => {
    agents.set("devops", null);
    await service.create({
      botId: "devops",
      title: "a",
      createdBy: { kind: "agent", agentId: "m" },
    });
    await service.create({ botId: "default", title: "b", createdBy: user });
    agents.delete("devops"); // the daemon stopped between the two steps of the removal
    expect(await service.cancelTasksOfRemovedBots()).toEqual(["devops"]);
    const tasks = await store.list();
    expect(tasks.map((task) => `${task.title}:${task.status}`)).toEqual([
      "a:cancelled",
      "b:queued",
    ]);
    const [pending] = await store.pendingResults();
    expect(pending?.resultDelivery).toMatchObject({ outcome: "bot_removed", state: "pending" });
  });

  it("does not end any task when the Bot profiles cannot be read", async () => {
    await service.create({ botId: "default", title: "b", createdBy: user });
    const broken = new BotTaskService({
      store,
      dispatcher: {
        poke: () => undefined,
        stopWork,
        messageTakenBack,
        onBlockedChange: () => () => undefined,
        blockedOf: async () => null,
      },
      runtime: { withdraw },
      profilesSaved: async () => true,
      hasBot: async () => {
        throw new Error("bots.json cannot be read");
      },
      logger,
    });
    expect(await broken.cancelTasksOfRemovedBots()).toEqual([]);
    expect((await store.list())[0]?.status).toBe("queued");
  });

  it("adds a task only for a Bot that exists", async () => {
    await expect(service.create({ botId: "ghost", title: "x", createdBy: user })).rejects.toThrow(
      /No Bot with id "ghost"/,
    );
    expect(await store.list()).toEqual([]);
    expect(await service.create({ botId: "default", title: "x", createdBy: user })).toMatchObject({
      number: 1,
      status: "queued",
    });
  });

  it("says in the queue state that a Bot with no live agent cannot move", async () => {
    agents.set("devops", null);
    await service.create({ botId: "default", title: "a", createdBy: user });
    await service.create({ botId: "devops", title: "b", createdBy: user });
    const { tasks, queues } = await service.list();
    expect(tasks).toHaveLength(2);
    expect(queues).toEqual(
      expect.arrayContaining([
        { botId: "default", blocked: null },
        { botId: "devops", blocked: "no_agent" },
      ]),
    );
    expect((await service.list("devops")).tasks.map((task) => task.title)).toEqual(["b"]);
    expect((await service.list("nothing-yet")).queues).toEqual([
      { botId: "nothing-yet", blocked: "no_agent" },
    ]);
  });

  it("gives the tasks and queue state of the Bots that changed", async () => {
    await service.create({ botId: "default", title: "a", createdBy: user });
    const snapshot = await service.snapshot(["default"]);
    expect(snapshot.tasks.map((task) => task.title)).toEqual(["a"]);
    expect(snapshot.queues).toEqual([{ botId: "default", blocked: null }]);
  });

  it("does not cancel the tasks of Bots with no profile when the profile file is missing", async () => {
    agents.set("devops", null);
    await service.create({
      botId: "devops",
      title: "a",
      createdBy: { kind: "agent", agentId: "m" },
    });
    agents.delete("devops");
    profilesSaved = false;
    expect(await service.cancelTasksOfRemovedBots()).toEqual([]);
    expect((await store.list()).map((task) => task.status)).toEqual(["queued"]);
    expect(await store.pendingResults()).toEqual([]);
    // The profile file is back: now the Bot really is gone.
    profilesSaved = true;
    expect(await service.cancelTasksOfRemovedBots()).toEqual(["devops"]);
  });

  describe("a cancel that races the dispatcher", () => {
    // The dispatcher claims the task between the service's read and the store's cancel.
    const raceWith = async (taken: boolean) => {
      const one = await service.create({ botId: "default", title: "a", createdBy: user });
      const queued = await store.getStored(one.id);
      vi.spyOn(store, "getStored").mockResolvedValueOnce(queued);
      await store.claimNext("default", "agent-1");
      withdraw.mockResolvedValue(taken);
      await service.cancel(one.id);
    };

    it("sends no cancel notice for a message that was taken back", async () => {
      await raceWith(true);
      expect(withdraw).toHaveBeenCalledWith("agent-1", "bot-task:t1:1");
      expect(stopWork).not.toHaveBeenCalled();
    });

    it("stops the work of a message the queue was already handing over", async () => {
      await raceWith(false);
      expect(stopWork).toHaveBeenCalledTimes(1);
    });
  });

  it("takes back the message of a cancelled task the Bot has not received", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    await service.cancel(one.id);
    expect(withdraw).toHaveBeenCalledWith("agent-1", "bot-task:t1:1");
  });

  it("tells the dispatcher a message was taken back, so no turn is waited for", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    withdraw.mockResolvedValueOnce(true);
    await service.cancel(one.id);
    expect(messageTakenBack).toHaveBeenCalledWith("agent-1", "bot-task:t1:1");
    messageTakenBack.mockClear();
    const two = await service.create({ botId: "default", title: "b", createdBy: user });
    await store.claimNext("default", "agent-1");
    withdraw.mockResolvedValueOnce(false); // the queue is already handing it to the provider
    await service.cancel(two.id);
    expect(messageTakenBack).not.toHaveBeenCalled();
  });

  it("stops the work of a running task before the store ends it, so the next task waits", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    let statusWhenStopped: string | undefined;
    stopWork.mockImplementation(async () => {
      statusWhenStopped = (await store.get(one.id))?.status;
    });
    await service.cancel(one.id);
    expect(stopWork).toHaveBeenCalledWith(expect.objectContaining({ id: one.id }), {
      kind: "user",
    });
    expect(statusWhenStopped).toBe("running");
    expect((await store.get(one.id))?.status).toBe("cancelled");
  });

  it("still cancels when stopping the work fails, and asks nothing of a queued task", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    const two = await service.create({ botId: "default", title: "b", createdBy: user });
    await store.claimNext("default", "agent-1");
    stopWork.mockRejectedValueOnce(new Error("provider gone"));
    expect((await service.cancel(one.id)).status).toBe("cancelled");
    await service.cancel(two.id);
    expect(stopWork).toHaveBeenCalledTimes(1);
  });

  it("takes back the reminder when that is the message that waits", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    await store.markDelivered(one.id, { attempts: 1, nudge: false });
    await store.markNudged(one.id, { attempts: 1 });
    await service.cancel(one.id);
    expect(withdraw).toHaveBeenCalledWith("agent-1", "bot-task-nudge:t1:1");
  });

  it("refuses the late report of a delivered task that was cancelled", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    await store.markDelivered(one.id, { attempts: 1, nudge: false });
    await service.cancel(one.id);
    expect(withdraw).not.toHaveBeenCalled();
    await expect(
      service.report("default", one.id, { status: "done", text: "late" }),
    ).rejects.toThrow(BotTaskError);
  });

  it("does not change, answer or run again a task of a Bot that is gone", async () => {
    const one = await service.create({ botId: "default", title: "a", createdBy: user });
    await store.claimNext("default", "agent-1");
    await store.report("default", one.id, { status: "waiting_user", text: "q" });
    agents.delete("default");
    await expect(service.reply(one.id, "r", "ok")).rejects.toThrow(/no longer exists/);
    await expect(service.update(one.id, { title: "x" })).rejects.toThrow(/no longer exists/);
    await expect(service.requeue(one.id)).rejects.toThrow(/no longer exists/);
    await expect(service.makeFirst(one.id)).rejects.toThrow(/no longer exists/);
  });

  it("ends a removed Bot's unfinished tasks", async () => {
    await service.create({ botId: "default", title: "a", createdBy: user });
    expect(await service.cancelOpenForBot("default")).toBe(1);
    expect((await store.list()).map((task) => task.status)).toEqual(["cancelled"]);
  });
});
