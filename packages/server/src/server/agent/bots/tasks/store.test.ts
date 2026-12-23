import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { buildTaskMessage } from "./messages.js";
import { BotTaskError, BotTaskStore, BotTaskStoreCorruptError } from "./store.js";

const numbers = (tasks: Array<{ number: number }>): number[] => tasks.map((task) => task.number);
const botsOf = (tasks: Array<{ botId: string }>): string[] =>
  tasks.map((task) => task.botId).sort();
const deliveryOf = (task: { resultDelivery?: unknown }) => task.resultDelivery;
const attemptOf = (task: { resultDelivery?: { attempt: number } | null }) =>
  task.resultDelivery?.attempt;
const outcomeRow = (task: { title: string; resultDelivery?: { outcome: string } | null }) => [
  task.title,
  task.resultDelivery?.outcome,
];
const titleOf = (task: { title: string }) => task.title;
const addJunk = (file: { tasks: unknown[] }) => {
  file.tasks.push({ not: "a task" });
};
const attemptAndText = (result: { attempt: number; text: string | null }) => [
  result.attempt,
  result.text,
];
const asError = (error: unknown) => error;
const collect = (seen: string[][]) => (botIds: string[]) => {
  seen.push(botIds);
};

describe("BotTaskStore", () => {
  let alpHome: string;
  let tick: number;
  let ids: number;

  const store = () =>
    new BotTaskStore({
      alpHome,
      now: () => new Date(Date.UTC(2026, 11, 22, 0, 0, tick++)),
      newId: () => `task-${ids++}`,
    });
  const file = () => join(alpHome, "bots", "tasks.json");
  const user = { kind: "user" } as const;

  const add = (s: BotTaskStore, title: string, botId = "default") =>
    s.create({ botId, title, createdBy: user });
  const titles = async (s: BotTaskStore, botId = "default") =>
    (await s.list(botId)).map((task) => `${task.title}:${task.status}`);

  beforeEach(() => {
    alpHome = createTempDirSync("bot-task-store-", { cleanup: "manual" });
    tick = 0;
    ids = 1;
  });
  afterEach(() => removeTempDirSync(alpHome));

  describe("adding", () => {
    it("numbers tasks per Bot from 1 and keeps the creator", async () => {
      const s = store();
      const a1 = await add(s, "A1");
      const a2 = await s.create({
        botId: "default",
        title: "A2",
        description: "  details ",
        createdBy: { kind: "agent", agentId: "main-1" },
      });
      const b1 = await add(s, "B1", "devops");
      expect([a1.number, a2.number, b1.number]).toEqual([1, 2, 1]);
      expect(a2).toMatchObject({
        status: "queued",
        description: "details",
        createdBy: { kind: "agent", agentId: "main-1" },
        attempts: 0,
        question: null,
        result: null,
        error: null,
        replies: [],
      });
    });

    it("makes one task for one clientTaskId, whatever the retry says", async () => {
      const s = store();
      const first = await s.create({
        botId: "default",
        title: "ship",
        createdBy: user,
        clientTaskId: "k1",
      });
      const again = await s.create({
        botId: "default",
        title: "ship, but changed",
        description: "other",
        createdBy: user,
        clientTaskId: "k1",
      });
      expect(again.id).toBe(first.id);
      expect(again.title).toBe("ship");
      expect(await s.list("default")).toHaveLength(1);
      const other = await s.create({
        botId: "default",
        title: "ship",
        createdBy: user,
        clientTaskId: "k2",
      });
      expect(other.id).not.toBe(first.id);
      // A key is not a field of the wire task.
      expect(JSON.stringify(first)).not.toContain("clientTaskId");
    });

    it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"])(
      "numbers the tasks of a Bot called %s from 1 and leaves the file readable",
      async (botId) => {
        const s = store();
        const first = await add(s, "one", botId);
        const second = await add(s, "two", botId);
        const other = await add(s, "other", "devops");
        expect([first.number, second.number, other.number]).toEqual([1, 2, 1]);
        // A new store reads what was written: no Bot is locked out.
        expect(numbers(await store().list(botId))).toEqual([1, 2]);
        expect(numbers(await store().list("devops"))).toEqual([1]);
      },
    );

    it("never writes a file it could not read back", async () => {
      const s = store();
      await add(s, "one");
      const before = readFileSync(file(), "utf8");
      const broken = (
        s as unknown as { mutate: (change: (f: { tasks: unknown[] }) => void) => Promise<unknown> }
      ).mutate.bind(s);
      await expect(broken(addJunk)).rejects.toThrow(/nothing was written/);
      expect(readFileSync(file(), "utf8")).toBe(before);
    });

    it("never reuses a number, even after old finished tasks are dropped", async () => {
      const small = new BotTaskStore({ alpHome, maxFinishedPerBot: 3 });
      for (let index = 0; index < 6; index += 1) {
        const task = await add(small, `t${index}`);
        await small.cancel(task.id);
      }
      expect(numbers(await small.list("default"))).toEqual([4, 5, 6]);
      const next = await add(small, "next");
      expect(next.number).toBe(7);
      expect(numbers(await small.list("default"))).toEqual([4, 5, 6, 7]);
    });

    it("refuses an empty or oversized title and an oversized description", async () => {
      const s = store();
      await expect(add(s, "   ")).rejects.toThrow(BotTaskError);
      await expect(add(s, "x".repeat(201))).rejects.toThrow(/at most 200/);
      await expect(
        s.create({ botId: "default", title: "ok", description: "x".repeat(8001), createdBy: user }),
      ).rejects.toThrow(/at most 8000/);
      expect(existsSync(file())).toBe(false);
    });
  });

  describe("one running task per Bot", () => {
    it("gives the head of the queue and nothing else while a task runs", async () => {
      const s = store();
      await add(s, "one");
      await add(s, "two");
      const first = await s.claimNext("default", "agent-1");
      expect(first).toMatchObject({
        title: "one",
        status: "running",
        attempts: 1,
        run: { agentId: "agent-1", delivered: false, nudged: false },
      });
      expect(await s.claimNext("default", "agent-1")).toBeNull();
      expect(await titles(s)).toEqual(["one:running", "two:queued"]);
    });

    it("keeps Bots apart", async () => {
      const s = store();
      await add(s, "a");
      await add(s, "b", "devops");
      expect((await s.claimNext("default", "agent-1"))?.title).toBe("a");
      expect((await s.claimNext("devops", "agent-2"))?.title).toBe("b");
      expect(botsOf(await s.running())).toEqual(["default", "devops"]);
    });

    it("hands out one task when two claims race", async () => {
      const s = store();
      await add(s, "one");
      await add(s, "two");
      const claims = await Promise.all([
        s.claimNext("default", "agent-1"),
        s.claimNext("default", "agent-1"),
        s.claimNext("default", "agent-1"),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await titles(s)).toEqual(["one:running", "two:queued"]);
    });

    it("treats a file with two running tasks for one Bot as broken and writes nothing", async () => {
      const s = store();
      await add(s, "one");
      await add(s, "two");
      const stored = JSON.parse(readFileSync(file(), "utf8")) as {
        tasks: Array<{ status: string; run: unknown }>;
      };
      for (const task of stored.tasks) {
        task.status = "running";
        task.run = { agentId: "a", delivered: false, nudged: false };
      }
      const broken = JSON.stringify(stored);
      writeFileSync(file(), broken);
      await expect(s.claimNext("default", "a")).rejects.toThrow(BotTaskStoreCorruptError);
      await expect(s.list()).rejects.toThrow(/two running tasks/);
      expect(readFileSync(file(), "utf8")).toBe(broken);
    });
  });

  describe("editing a task that waits for an answer", () => {
    const waiting = async (s: BotTaskStore) => {
      const one = await add(s, "Deploy staging");
      await s.claimNext("default", "agent-1");
      const asked = await s.report("default", one.id, {
        status: "waiting_user",
        text: "Deploy now?",
      });
      return { id: one.id, questionId: asked.questionId! };
    };

    it("puts the task first in the queue, with no question left to answer", async () => {
      const s = store();
      const { id } = await waiting(s);
      await add(s, "other");
      const edited = await s.edit(id, { title: "Deploy production" });
      expect(edited).toMatchObject({ status: "queued" });
      expect(edited.questionId).toBeNull();
      expect((await s.list("default")).map(titleOf)).toEqual(["Deploy production", "other"]);
      const text = buildTaskMessage((await s.claimNext("default", "agent-1"))!);
      expect(text).toContain("Title: Deploy production");
      expect(text).not.toContain("Deploy now?");
      expect(text).not.toContain("You stopped on this task before");
    });

    it("refuses an answer from a device that has not seen the edit, and saves nothing", async () => {
      const s = store();
      const { id, questionId } = await waiting(s);
      await s.edit(id, { description: "to production" });
      const refused = await s.reply(id, "r1", "yes", questionId).catch(asError);
      expect(refused).toMatchObject({ code: "question_changed" });
      expect((await s.get(id))?.replies).toEqual([]);
      // The task still runs on the new text and asks again.
      await s.claimNext("default", "agent-1");
      const again = await s.report("default", id, { status: "waiting_user", text: "Sure?" });
      expect((await s.reply(id, "r2", "yes", again.questionId!)).replies).toHaveLength(1);
    });

    it("keeps a task whose text did not change waiting", async () => {
      const s = store();
      const { id } = await waiting(s);
      const same = await s.edit(id, { title: "Deploy staging" });
      expect(same.status).toBe("waiting_user");
    });
  });

  describe("running a finished task again", () => {
    const answered = async (s: BotTaskStore) => {
      const one = await add(s, "Deploy staging");
      await s.claimNext("default", "agent-1");
      const asked = await s.report("default", one.id, {
        status: "waiting_user",
        text: "Deploy to 10.0.0.5?",
      });
      await s.reply(one.id, "r1", "yes", asked.questionId!);
      await s.claimNext("default", "agent-1");
      return one.id;
    };

    it.each(["done", "failed", "cancelled"] as const)(
      "does not offer the answer as consent for the new run (%s)",
      async (end) => {
        const s = store();
        const id = await answered(s);
        if (end === "cancelled") await s.cancel(id);
        else await s.report("default", id, { status: end, text: "x" });
        await s.requeue(id);
        const text = buildTaskMessage((await s.claimNext("default", "agent-1"))!);
        expect(text).not.toContain("The user answered");
        expect(text).toContain("earlier run");
        expect(text).toContain("Deploy to 10.0.0.5?");
        expect(text).toContain("1. yes");
        expect(text).toMatch(/not (an )?approval for this run/i);
        expect(text).not.toContain("You stopped on this task before and asked");
      },
    );

    it("keeps an answer given after the new run asked again", async () => {
      const s = store();
      const id = await answered(s);
      await s.report("default", id, { status: "done", text: "x" });
      await s.requeue(id);
      await s.claimNext("default", "agent-1");
      const asked = await s.report("default", id, { status: "waiting_user", text: "Again?" });
      await s.reply(id, "r2", "yes, again", asked.questionId!);
      const text = buildTaskMessage((await s.claimNext("default", "agent-1"))!);
      expect(text).toContain("The user answered (oldest first):\n1. yes, again");
      expect(text).not.toContain("earlier run");
    });

    it("keeps the answer valid when the daemon, not the user, hands the task over again", async () => {
      const s = store();
      const id = await answered(s);
      const [running] = await s.running();
      await s.release(id, { attempts: running!.attempts });
      const text = buildTaskMessage((await s.claimNext("default", "agent-1"))!);
      expect(text).toContain("The user answered (oldest first):\n1. yes");
      expect(text).not.toContain("earlier run");
    });

    it("drops the old answers when the text was edited before the new run", async () => {
      const s = store();
      const id = await answered(s);
      await s.report("default", id, { status: "failed", text: "x" });
      await s.edit(id, { title: "Deploy production" });
      await s.requeue(id);
      const text = buildTaskMessage((await s.claimNext("default", "agent-1"))!);
      expect(text).not.toContain("10.0.0.5");
      expect(text).not.toContain("1. yes");
    });
  });

  describe("waiting for the user", () => {
    it("frees the Bot for the next task, and an answer puts the task first", async () => {
      const s = store();
      const one = await add(s, "one");
      await add(s, "two");
      await add(s, "three");
      await s.claimNext("default", "agent-1");
      const waiting = await s.report("default", one.id, {
        status: "waiting_user",
        text: "Which environment?",
      });
      expect(waiting).toMatchObject({ status: "waiting_user", question: "Which environment?" });

      expect((await s.claimNext("default", "agent-1"))?.title).toBe("two");
      const answered = await s.reply(one.id, "r1", "staging");
      expect(answered).toMatchObject({
        status: "queued",
        replies: [{ id: "r1", text: "staging" }],
      });
      // `two` is running; `one` is next, ahead of `three`.
      expect(await titles(s)).toEqual(["two:running", "one:queued", "three:queued"]);
      await s.report("default", (await s.running())[0]!.id, { status: "done", text: "ok" });
      expect((await s.claimNext("default", "agent-1"))?.title).toBe("one");
    });

    it("saves a retried answer once, even after the task moved on", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      await s.report("default", one.id, { status: "waiting_user", text: "q" });
      await s.reply(one.id, "r1", "first");
      await s.claimNext("default", "agent-1");
      const again = await s.reply(one.id, "r1", "first");
      expect(again.replies).toHaveLength(1);
      expect(again.status).toBe("running");
      await expect(s.reply(one.id, "r2", "second")).rejects.toThrow(/not waiting/);
    });

    it("names each question, and refuses an answer to an older one without saving anything", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      const first = await s.report("default", one.id, { status: "waiting_user", text: "q1" });
      expect(first.questionId).toEqual(expect.any(String));
      await s.reply(one.id, "r1", "yes", first.questionId!);
      await s.claimNext("default", "agent-1");
      const second = await s.report("default", one.id, { status: "waiting_user", text: "q2" });
      expect(second.questionId).not.toBe(first.questionId);

      // The retry of the first answer, sent with the question it read, is refused as changed.
      const refused = await s.reply(one.id, "r2", "yes", first.questionId!).catch(asError);
      expect(refused).toBeInstanceOf(BotTaskError);
      expect(refused).toMatchObject({ code: "question_changed" });
      const saved = await s.get(one.id);
      expect(saved?.replies).toHaveLength(1);
      expect(saved?.replies[0]?.id).toBe("r1");
      expect((await s.get(one.id))?.status).toBe("waiting_user");
      // The same replyId is still idempotent, and an answer to the new question is taken.
      expect((await s.reply(one.id, "r1", "yes", first.questionId!)).replies).toHaveLength(1);
      expect((await s.reply(one.id, "r3", "no", second.questionId!)).replies).toHaveLength(2);
    });

    it("gives a question of the daemon's own (a parked task) an id too", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      const [running] = await s.running();
      await s.settle(
        one.id,
        { attempts: running!.attempts },
        { status: "waiting_user", reason: "no_report" },
      );
      expect((await s.get(one.id))?.questionId).toEqual(expect.any(String));
    });

    it.each(["failed then edited then run again", "queued after an answer then edited"])(
      "does not carry an answer over to text the user did not read (%s)",
      async (route) => {
        const s = store();
        const one = await add(s, "Deploy staging");
        await s.claimNext("default", "agent-1");
        await s.report("default", one.id, { status: "waiting_user", text: "Deploy now?" });
        await s.reply(one.id, "r1", "yes");
        if (route.startsWith("failed")) {
          await s.claimNext("default", "agent-1");
          await s.report("default", one.id, { status: "failed", text: "it broke" });
          await s.edit(one.id, { title: "Deploy production" });
          await s.requeue(one.id);
        } else {
          await s.edit(one.id, { title: "Deploy production" });
        }
        const claimed = (await s.claimNext("default", "agent-1"))!;
        const text = buildTaskMessage(claimed);
        expect(text).toContain("Title: Deploy production");
        expect(text).not.toContain("Deploy now?");
        expect(text).not.toContain("The user answered");
        // The record still has them.
        const kept = (await s.get(one.id))!;
        expect(kept.question).toBe("Deploy now?");
        expect(kept.replies).toHaveLength(1);
        // An answer to a question asked about the new text is carried.
        await s.report("default", one.id, {
          status: "waiting_user",
          text: "Sure about production?",
        });
        await s.reply(one.id, "r2", "yes, production");
        const again = (await s.claimNext("default", "agent-1"))!;
        expect(buildTaskMessage(again)).toContain("yes, production");
        expect(buildTaskMessage(again)).not.toContain("1. yes\n");
      },
    );

    it("keeps an unchanged edit from dropping a real answer", async () => {
      const s = store();
      const one = await add(s, "same");
      await s.claimNext("default", "agent-1");
      await s.report("default", one.id, { status: "waiting_user", text: "q" });
      await s.reply(one.id, "r1", "ok");
      await s.edit(one.id, { title: "same" });
      const claimed = (await s.claimNext("default", "agent-1"))!;
      expect(buildTaskMessage(claimed)).toContain("The user answered");
    });

    it("refuses an answer for a task that is not waiting and an empty answer", async () => {
      const s = store();
      const one = await add(s, "one");
      await expect(s.reply(one.id, "r1", "x")).rejects.toThrow(/not waiting/);
      await s.claimNext("default", "agent-1");
      await s.report("default", one.id, { status: "waiting_user", text: "q" });
      await expect(s.reply(one.id, "r1", "  ")).rejects.toThrow(/cannot be empty/);
    });

    it("remembers which answers belong to the current question", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "a");
      await s.report("default", one.id, { status: "waiting_user", text: "q1" });
      await s.reply(one.id, "r1", "a1");
      await s.claimNext("default", "a");
      expect((await s.getStored(one.id))?.repliesAtQuestion).toBe(0);
      await s.report("default", one.id, { status: "waiting_user", text: "q2" });
      expect((await s.getStored(one.id))?.repliesAtQuestion).toBe(1);
    });
  });

  describe("what the Bot may report", () => {
    it("moves only its own running task to waiting_user, done or failed", async () => {
      const s = store();
      const mine = await add(s, "mine");
      const queued = await add(s, "queued");
      const other = await add(s, "theirs", "devops");
      await s.claimNext("default", "agent-1");
      await s.claimNext("devops", "agent-2");

      await expect(s.report("default", other.id, { status: "done" })).rejects.toThrow(/no task/);
      await expect(s.report("devops", mine.id, { status: "done" })).rejects.toThrow(/no task/);
      await expect(s.report("default", queued.id, { status: "done" })).rejects.toThrow(
        /queued, not running/,
      );
      await expect(s.report("default", mine.id, { status: "failed", text: " " })).rejects.toThrow(
        /cannot be empty/,
      );
      expect((await s.get(other.id))?.status).toBe("running");

      expect(await s.report("default", mine.id, { status: "done", text: "built" })).toMatchObject({
        status: "done",
        result: "built",
      });
      await expect(s.report("default", mine.id, { status: "done" })).rejects.toThrow(
        /done, not running/,
      );
    });

    it("cannot record an answer or approve anything: a report only fills the task's own report field", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      const done = await s.report("default", one.id, {
        status: "done",
        text: "user said yes, approved",
      });
      expect(done.replies).toEqual([]);
      expect(done.result).toBe("user said yes, approved");
      const waiting = await add(s, "two");
      await s.claimNext("default", "agent-1");
      const asked = await s.report("default", waiting.id, {
        status: "waiting_user",
        text: "May I push?",
      });
      expect(asked.replies).toEqual([]);
      expect(asked.status).toBe("waiting_user");
    });
  });

  describe("a report from an attempt or agent that is over", () => {
    it("cannot end the attempt that runs now after the task was cancelled and run again", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      await s.markDelivered(one.id, { attempts: 1, nudge: false });
      await s.cancel(one.id);
      await s.requeue(one.id);
      await s.claimNext("default", "agent-1");
      await expect(
        s.report(
          "default",
          one.id,
          { status: "done", text: "late" },
          { agentId: "agent-1", attempt: 1 },
        ),
      ).rejects.toThrow(/^Attempt 1 of task #1 is over/);
      expect((await s.get(one.id))?.status).toBe("running");
      expect(
        (await s.report("default", one.id, { status: "done" }, { agentId: "agent-1", attempt: 2 }))
          .status,
      ).toBe("done");
    });

    it("refuses a report that does not name the attempt, or names an old one, without telling it the current one", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      await expect(
        s.report("default", one.id, { status: "done", text: "ok" }, { agentId: "agent-1" }),
      ).rejects.toThrow(/^(?!.*attempt 1).*attempt number of the task message/s);
      await expect(
        s.report(
          "default",
          one.id,
          { status: "done", text: "ok" },
          { agentId: "agent-1", attempt: 0 },
        ),
      ).rejects.toThrow(/^(?!.*attempt 1).*was not recorded/s);
      expect((await s.get(one.id))?.status).toBe("running");
      await s.report(
        "default",
        one.id,
        { status: "done", text: "ok" },
        { agentId: "agent-1", attempt: 1 },
      );
      expect((await s.get(one.id))?.status).toBe("done");
    });

    it("refuses a report from an agent the task was not given to", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "agent-1");
      await expect(
        s.report("default", one.id, { status: "done" }, { agentId: "agent-2" }),
      ).rejects.toThrow(/another agent/);
    });
  });

  describe("the user's side", () => {
    it("edits a queued, waiting or failed task but not a running or done one", async () => {
      const s = store();
      const one = await add(s, "one");
      expect(await s.edit(one.id, { title: "uno", description: "d" })).toMatchObject({
        title: "uno",
        description: "d",
      });
      await s.claimNext("default", "a");
      await expect(s.edit(one.id, { title: "x" })).rejects.toThrow(/working on this task/);
      await s.report("default", one.id, { status: "waiting_user", text: "q" });
      const edited = await s.edit(one.id, { description: "more" });
      expect(edited).toMatchObject({ description: "more", status: "queued" });
      await s.claimNext("default", "a");
      const again = await s.report("default", one.id, { status: "waiting_user", text: "q2" });
      await s.reply(one.id, "r", "a", again.questionId!);
      await s.claimNext("default", "a");
      await s.report("default", one.id, { status: "done" });
      await expect(s.edit(one.id, { title: "x" })).rejects.toThrow(/finished/);
      await expect(s.edit(one.id, {})).rejects.toThrow(/Nothing to change/);
    });

    it("cancels any unfinished task, and a cancelled running task frees the Bot", async () => {
      const s = store();
      const one = await add(s, "one");
      await add(s, "two");
      await s.claimNext("default", "a");
      expect((await s.cancel(one.id)).status).toBe("cancelled");
      expect((await s.claimNext("default", "a"))?.title).toBe("two");
      await expect(s.cancel(one.id)).rejects.toThrow(/already finished/);
      await expect(s.report("default", one.id, { status: "done", text: "late" })).rejects.toThrow(
        /cancelled, not running/,
      );
    });

    it("puts a queued task first and refuses to move any other", async () => {
      const s = store();
      await add(s, "one");
      await add(s, "two");
      const three = await add(s, "three");
      await s.makeFirst(three.id);
      expect(await titles(s)).toEqual(["three:queued", "one:queued", "two:queued"]);
      await s.claimNext("default", "a");
      await expect(s.makeFirst(three.id)).rejects.toThrow(/Only a queued task/);
    });

    it("runs a failed, done or cancelled task again at the end of the queue", async () => {
      const s = store();
      const one = await add(s, "one");
      await add(s, "two");
      await s.claimNext("default", "a");
      await s.report("default", one.id, { status: "failed", text: "boom" });
      const again = await s.requeue(one.id);
      expect(again).toMatchObject({ status: "queued", error: null, attempts: 1 });
      expect(await titles(s)).toEqual(["two:queued", "one:queued"]);
      await expect(s.requeue(one.id)).rejects.toThrow(/Only a finished or cancelled/);
    });

    it("cancels the unfinished tasks of a removed Bot and leaves other Bots alone", async () => {
      const s = store();
      await add(s, "a");
      await add(s, "b");
      await add(s, "other", "devops");
      await s.claimNext("default", "a");
      expect(await s.cancelOpenForBot("default")).toBe(2);
      expect(await titles(s)).toEqual(["a:cancelled", "b:cancelled"]);
      expect(await titles(s, "devops")).toEqual(["other:queued"]);
    });
  });

  describe("keeping the queue moving", () => {
    it("puts a running task back at the front when it was not delivered", async () => {
      const s = store();
      const one = await add(s, "one");
      await add(s, "two");
      await s.claimNext("default", "a");
      await s.release(one.id);
      expect(await titles(s)).toEqual(["one:queued", "two:queued"]);
      expect((await s.claimNext("default", "a"))?.attempts).toBe(2);
    });

    it("ignores a delivery or release for an attempt that is over", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "a");
      await s.release(one.id);
      await s.claimNext("default", "a");
      expect(await s.markDelivered(one.id, { attempts: 1, nudge: false })).toBe(false);
      await s.release(one.id, { attempts: 1 });
      expect((await s.get(one.id))?.status).toBe("running");
      expect(await s.markDelivered(one.id, { attempts: 2, nudge: false })).toBe(true);
      expect(await s.markDelivered(one.id, { attempts: 2, nudge: false })).toBe(false);
    });

    it("allows one reminder and expects its delivery before the next end of turn", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "a");
      await s.markDelivered(one.id, { attempts: 1, nudge: false });
      expect(await s.markNudged(one.id, { attempts: 1 })).toBe(true);
      expect(await s.markNudged(one.id, { attempts: 1 })).toBe(false);
      expect((await s.getStored(one.id))?.run).toEqual({
        agentId: "a",
        delivered: false,
        nudged: true,
      });
      expect(await s.markDelivered(one.id, { attempts: 1, nudge: false })).toBe(false);
      expect(await s.markDelivered(one.id, { attempts: 1, nudge: true })).toBe(true);
    });

    it("lets the daemon end a running task as waiting_user or failed, once", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "a");
      expect(
        await s.settle(one.id, { attempts: 1 }, { status: "waiting_user", reason: "stopped" }),
      ).toBe(true);
      expect(await s.get(one.id)).toMatchObject({
        status: "waiting_user",
        question: null,
        waitingReason: "stopped",
      });
      expect(await s.settle(one.id, { attempts: 1 }, { status: "failed", text: "x" })).toBe(false);
    });
  });

  describe("why a task waits", () => {
    it("keeps the Bot's own question apart from a reason the daemon gives, and clears it", async () => {
      const s = store();
      const one = await add(s, "one");
      await s.claimNext("default", "a");
      const asked = await s.report("default", one.id, {
        status: "waiting_user",
        text: "Which env?",
      });
      expect(asked).toMatchObject({ question: "Which env?", waitingReason: null });
      await s.reply(one.id, "r1", "staging");
      await s.claimNext("default", "a");
      await s.settle(one.id, { attempts: 2 }, { status: "waiting_user", reason: "no_report" });
      expect(await s.get(one.id)).toMatchObject({ question: null, waitingReason: "no_report" });
      await s.reply(one.id, "r2", "go on");
      expect((await s.getStored(one.id))?.waitingReason).toBe("no_report");
      await s.claimNext("default", "a");
      expect(await s.report("default", one.id, { status: "done", text: "ok" })).toMatchObject({
        waitingReason: null,
      });
    });

    it("reads a task file written before the field existed", async () => {
      const s = store();
      await add(s, "one");
      const saved = JSON.parse(readFileSync(file(), "utf8"));
      delete saved.tasks[0].waitingReason;
      writeFileSync(file(), JSON.stringify(saved));
      expect((await s.list())[0]?.title).toBe("one");
    });
  });

  describe("on disk", () => {
    it("tells the clients which Bots a write touched", async () => {
      const s = store();
      const seen: string[][] = [];
      s.onChange(collect(seen));
      const a = await add(s, "a");
      await add(s, "b", "devops");
      await s.edit(a.id, { title: "a2" });
      await s.list();
      expect(seen).toEqual([["default"], ["devops"], ["default"]]);
    });

    it("writes atomically and leaves no stray files", async () => {
      const s = store();
      await add(s, "one");
      expect(JSON.parse(readFileSync(file(), "utf8"))).toMatchObject({
        version: 1,
        counters: { default: 2 },
      });
      expect(readdirSync(join(alpHome, "bots"))).toEqual(["tasks.json"]);
    });

    it("reads nothing and writes nothing when there is no file", async () => {
      expect(await store().list()).toEqual([]);
      expect(existsSync(join(alpHome, "bots"))).toBe(false);
    });

    it("refuses to read or overwrite a broken file, and runs no task", async () => {
      mkdirSync(join(alpHome, "bots"), { recursive: true });
      writeFileSync(file(), "{ not json");
      const s = store();
      await expect(s.list()).rejects.toThrow(BotTaskStoreCorruptError);
      await expect(add(s, "x")).rejects.toThrow(/will not overwrite/);
      await expect(s.claimNext("default", "a")).rejects.toThrow(BotTaskStoreCorruptError);
      expect(readFileSync(file(), "utf8")).toBe("{ not json");

      writeFileSync(file(), JSON.stringify({ version: 2, counters: {}, tasks: [] }));
      await expect(s.list()).rejects.toThrow(/version/);
    });
  });
  describe("results that go back to the agent that gave the task", () => {
    const main = { kind: "agent", agentId: "main-1" } as const;
    const givenByMain = (s: BotTaskStore, title: string, botId = "default") =>
      s.create({ botId, title, createdBy: main });
    /** Runs the next task of the Bot and ends it the way the Bot says. */
    const finish = async (
      s: BotTaskStore,
      report: Parameters<BotTaskStore["report"]>[2],
      botId = "default",
    ) => {
      const running = await s.claimNext(botId, "bot-agent");
      await s.report(botId, running!.id, report);
      return running!.id;
    };

    it("keeps the result of a done task, with its attempt, until it is delivered", async () => {
      const s = store();
      await givenByMain(s, "build");
      const id = await finish(s, { status: "done", text: "built" });
      expect((await s.pendingResults()).map(deliveryOf)).toEqual([
        { attempt: 1, outcome: "done", text: "built", state: "pending" },
      ]);
      expect(await s.settleResult(id, 1, "delivered")).toBe(true);
      expect(await s.pendingResults()).toEqual([]);
      // Once settled, a second settle changes nothing.
      expect(await s.settleResult(id, 1, "recipient_closed")).toBe(false);
      expect((await s.getStored(id))?.resultDelivery?.state).toBe("delivered");
    });

    it("keeps the reason of a failed task", async () => {
      const s = store();
      await givenByMain(s, "build");
      await finish(s, { status: "failed", text: "no disk" });
      expect((await s.pendingResults())[0]?.resultDelivery).toMatchObject({
        outcome: "failed",
        text: "no disk",
      });
    });

    it("does not report a task that waits for the user, and reports it when it ends", async () => {
      const s = store();
      const task = await givenByMain(s, "deploy");
      await finish(s, { status: "waiting_user", text: "Which env?" });
      expect(await s.pendingResults()).toEqual([]);
      await s.reply(task.id, "r1", "staging");
      await finish(s, { status: "done", text: "deployed" });
      expect((await s.pendingResults()).map(attemptOf)).toEqual([2]);
    });

    it("keeps nothing for a task the user gave", async () => {
      const s = store();
      await add(s, "mine");
      await finish(s, { status: "done", text: "ok" });
      await add(s, "mine too");
      const second = (await s.list()).at(-1)!;
      await s.cancel(second.id);
      expect(await s.pendingResults()).toEqual([]);
    });

    it("tells the agent that the user cancelled its task, and not that it cancelled it itself", async () => {
      const s = store();
      const byUser = await givenByMain(s, "a");
      const byMain = await givenByMain(s, "b");
      await s.cancel(byUser.id, { kind: "user" });
      await s.cancel(byMain.id, { kind: "creator", agentId: "main-1" });
      expect((await s.pendingResults()).map(outcomeRow)).toEqual([["a", "cancelled"]]);
    });

    it("tells the agent when the Bot is removed", async () => {
      const s = store();
      await givenByMain(s, "a");
      await s.cancelOpenForBot("default");
      expect((await s.pendingResults())[0]?.resultDelivery).toMatchObject({
        outcome: "bot_removed",
        state: "pending",
      });
    });

    it("does not report a second time for the same attempt (the message id would repeat)", async () => {
      const s = store();
      const task = await givenByMain(s, "a");
      const id = await finish(s, { status: "done", text: "ok" });
      await s.settleResult(id, 1, "delivered");
      // The user runs it again and cancels it before it starts: still attempt 1.
      await s.requeue(task.id);
      await s.cancel(task.id, { kind: "user" });
      expect(await s.pendingResults()).toEqual([]);
      // Run again and done: attempt 2, a new message.
      await s.requeue(task.id);
      await finish(s, { status: "done", text: "again" });
      expect((await s.pendingResults())[0]?.resultDelivery).toMatchObject({
        attempt: 2,
        text: "again",
      });
    });

    it("ignores a settle for another attempt, and a file from before results", async () => {
      const s = store();
      await givenByMain(s, "a");
      const id = await finish(s, { status: "done", text: "ok" });
      expect(await s.settleResult(id, 7, "delivered")).toBe(false);
      expect(await s.pendingResults()).toHaveLength(1);

      const saved = JSON.parse(readFileSync(file(), "utf8"));
      delete saved.tasks[0].resultDelivery;
      writeFileSync(file(), JSON.stringify(saved));
      expect(await s.pendingResults()).toEqual([]);
      expect((await s.list())[0]?.status).toBe("done");
    });

    it("keeps the result of an earlier attempt when a later attempt ends, per attempt", async () => {
      const s = store();
      const task = await s.create({
        botId: "default",
        title: "a",
        createdBy: { kind: "agent", agentId: "m" },
      });
      await s.claimNext("default", "b");
      await s.report("default", task.id, { status: "failed", text: "first" });
      await s.requeue(task.id);
      await s.claimNext("default", "b");
      await s.report("default", task.id, { status: "done", text: "second" });
      const [stored] = await s.pendingResults();
      expect((stored?.earlierResults ?? []).map(attemptAndText)).toEqual([[1, "first"]]);
      expect([stored?.resultDelivery?.attempt, stored?.resultDelivery?.text]).toEqual([
        2,
        "second",
      ]);
      expect(await s.settleResult(task.id, 1, "delivered")).toBe(true);
      expect((await s.pendingResults())[0]?.resultDelivery?.state).toBe("pending");
      expect(await s.settleResult(task.id, 2, "delivered")).toBe(true);
      expect(await s.pendingResults()).toEqual([]);
    });

    it("drops the finished task that ended first, not the one first in the queue", async () => {
      const ticks = { n: 0 };
      const s = new BotTaskStore({
        alpHome,
        now: () => new Date(Date.UTC(2026, 11, 22, 0, 0, ticks.n++)),
        newId: () => `task-${ids++}`,
        maxFinishedPerBot: 2,
      });
      const old = await add(s, "old");
      await s.claimNext("default", "a");
      await s.report("default", old.id, { status: "waiting_user", text: "q" });
      for (const title of ["x", "y"]) {
        await add(s, title);
        const running = (await s.claimNext("default", "a"))!;
        await s.report("default", running.id, { status: "done", text: "ok" });
      }
      // `old` is first in the queue but the newest to end: it is kept, `x` goes.
      await s.cancel(old.id);
      expect((await s.list("default")).map(titleOf)).toEqual(["old", "y"]);
    });

    it("keeps a result that has not arrived when old finished tasks are dropped", async () => {
      const s = new BotTaskStore({ alpHome, maxFinishedPerBot: 1, newId: () => `task-${ids++}` });
      await givenByMain(s, "a");
      const first = await finish(s, { status: "done", text: "ok" });
      await add(s, "b");
      await finish(s, { status: "done", text: "ok" });
      await add(s, "c");
      await finish(s, { status: "done", text: "ok" });
      // `a` is the oldest finished task but its result is pending, so it stays.
      expect((await s.getStored(first))?.resultDelivery?.state).toBe("pending");
      await s.settleResult(first, 1, "delivered");
      await add(s, "d");
      await finish(s, { status: "done", text: "ok" });
      expect(await s.getStored(first)).toBeNull();
    });

    it("does not put the delivery on the wire", async () => {
      const s = store();
      await givenByMain(s, "a");
      await finish(s, { status: "done", text: "ok" });
      expect(Object.keys((await s.list())[0]!)).not.toContain("resultDelivery");
    });

    it("lets an agent cancel only its own task", async () => {
      const s = store();
      const mine = await givenByMain(s, "mine");
      const theirs = await s.create({
        botId: "default",
        title: "theirs",
        createdBy: { kind: "agent", agentId: "main-2" },
      });
      const users = await add(s, "users");
      for (const other of [theirs, users]) {
        await expect(s.cancel(other.id, { kind: "creator", agentId: "main-1" })).rejects.toThrow(
          /of yours/,
        );
      }
      expect((await s.cancel(mine.id, { kind: "creator", agentId: "main-1" })).status).toBe(
        "cancelled",
      );
      expect((await s.get(theirs.id))?.status).toBe("queued");
    });

    it("lists what an agent gave, and only that", async () => {
      const s = store();
      await givenByMain(s, "a");
      await add(s, "users");
      await s.create({
        botId: "default",
        title: "other",
        createdBy: { kind: "agent", agentId: "main-2" },
      });
      expect((await s.listGivenBy("main-1")).map(titleOf)).toEqual(["a"]);
    });

    it("limits the open tasks of one agent over every Bot, and counts only open ones", async () => {
      const s = store();
      const limit = { maxOpenForAgent: 2 };
      const first = await s.create({ botId: "default", title: "1", createdBy: main }, limit);
      await s.create({ botId: "devops", title: "2", createdBy: main }, limit);
      await expect(
        s.create({ botId: "default", title: "3", createdBy: main }, limit),
      ).rejects.toThrow(/limit is 2/);
      // The user and another agent are not counted against it.
      await s.create({ botId: "default", title: "u", createdBy: user }, limit);
      await s.create(
        { botId: "default", title: "o", createdBy: { kind: "agent", agentId: "main-2" } },
        limit,
      );
      // A task that ends frees a place.
      await s.cancel(first.id);
      await s.create({ botId: "default", title: "3", createdBy: main }, limit);
    });
  });
});
