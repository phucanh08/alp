import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "commander";

const client = vi.hoisted(() => ({
  supportsBotTasks: vi.fn(() => true),
  fetchAgent: vi.fn(),
  listBotTasks: vi.fn(),
  createBotTask: vi.fn(),
  updateBotTask: vi.fn(),
  cancelBotTask: vi.fn(),
  moveBotTaskFirst: vi.fn(),
  requeueBotTask: vi.fn(),
  replyBotTask: vi.fn(),
  close: vi.fn(async () => {}),
}));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: vi.fn(async () => client) }));
const confirm = vi.hoisted(() => ({ ask: vi.fn(), interactive: vi.fn(() => false) }));
vi.mock("./confirm.js", () => ({
  confirmAnswer: confirm.ask,
  isInteractive: confirm.interactive,
}));

import { createBotCommand } from "./index.js";
import {
  runTaskAddCommand,
  runTaskCancelCommand,
  runTaskEditCommand,
  runTaskFirstCommand,
  runTaskListCommand,
  runTaskReplyCommand,
  runTaskRetryCommand,
} from "./task.js";

const options = { daemonTarget: { kind: "local" } } as never;
const command = {} as Command;

const summary = (row: { number: string; status: string; note: string }) => [
  row.number,
  row.status,
  row.note,
];
const noteOfRow = (row: { note: string }) => row.note;
const keepQuiet = () => true;
const idOfRow = (row: { id: string }) => row.id;
const writtenText = (calls: unknown[][]) => calls.map((call) => String(call[0])).join("");

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: "task-id-1",
    botId: "default",
    number: 3,
    title: "Deploy",
    description: "",
    createdBy: { kind: "user" },
    status: "queued",
    question: null,
    result: null,
    error: null,
    replies: [],
    attempts: 0,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

describe("alp bot task", () => {
  beforeEach(() => {
    for (const fn of Object.values(client)) if ("mockReset" in fn) fn.mockReset();
    client.supportsBotTasks.mockReturnValue(true);
    client.close.mockResolvedValue(undefined);
    // The suite may run inside an agent's shell; a user runs these commands with no agent id.
    vi.stubEnv("ALP_AGENT_ID", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("has ls, add, edit, cancel, first, retry and reply", () => {
    const tasks = createBotCommand().commands.find((c) => c.name() === "task")!;
    expect(tasks.commands.map((c) => c.name()).sort()).toEqual([
      "add",
      "cancel",
      "edit",
      "first",
      "ls",
      "reply",
      "retry",
    ]);
  });

  it("says to update a daemon that keeps no tasks", async () => {
    client.supportsBotTasks.mockReturnValue(false);
    await expect(runTaskListCommand(options, command)).rejects.toMatchObject({
      code: "BOT_TASKS_UNSUPPORTED",
    });
    expect(client.listBotTasks).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalled();
  });

  describe("ls", () => {
    const tasks = [
      task({ number: 1, status: "running", title: "A" }),
      task({ id: "b", number: 2, status: "waiting_user", title: "B", question: "Which env?" }),
      task({ id: "e", number: 5, status: "waiting_user", title: "E", waitingReason: "no_report" }),
      task({
        id: "f",
        number: 6,
        status: "waiting_user",
        title: "F",
        waitingReason: "future_code",
      }),
      task({ id: "c", number: 3, status: "done", title: "C", result: "built" }),
      task({ id: "d", number: 4, status: "failed", title: "D", error: "boom" }),
    ];

    it("lists the open tasks of the default Bot, with what the user must answer", async () => {
      client.listBotTasks.mockResolvedValue({
        tasks,
        queues: [{ botId: "default", blocked: null }],
      });
      const result = await runTaskListCommand(options, command);
      expect(client.listBotTasks).toHaveBeenCalledWith({ botId: "default" });
      expect(result.data.map(summary)).toEqual([
        ["#1", "running", ""],
        ["#2", "waiting_user", "asks: Which env?"],
        ["#5", "waiting_user", "parked: the Bot stopped without reporting a result"],
        ["#6", "waiting_user", "parked: future_code"],
      ]);
    });

    it("says on stderr why a Bot's open tasks cannot start", async () => {
      const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      try {
        client.listBotTasks.mockResolvedValue({
          tasks,
          queues: [{ botId: "default", blocked: "no_ready_provider" }],
        });
        await runTaskListCommand(options, command);
        expect(write).toHaveBeenCalledWith(expect.stringContaining("no agent provider is ready"));

        write.mockClear();
        client.listBotTasks.mockResolvedValue({
          tasks,
          queues: [{ botId: "default", blocked: "a_code_from_the_future" }],
        });
        await runTaskListCommand(options, command);
        expect(write).toHaveBeenCalledWith(expect.stringContaining("no open chat yet"));
      } finally {
        write.mockRestore();
      }
    });

    it("shows finished tasks with --all, and every Bot with --all-bots", async () => {
      client.listBotTasks.mockResolvedValue({ tasks, queues: [] });
      const result = await runTaskListCommand({ ...options, all: true, allBots: true }, command);
      expect(client.listBotTasks).toHaveBeenCalledWith({ botId: undefined });
      expect(result.data.map(noteOfRow)).toEqual([
        "",
        "asks: Which env?",
        "parked: the Bot stopped without reporting a result",
        "parked: future_code",
        "result: built",
        "error: boom",
      ]);
    });
  });

  it("adds a task to the chosen Bot", async () => {
    client.createBotTask.mockResolvedValue(task({ botId: "devops" }));
    const result = await runTaskAddCommand(
      "Deploy",
      { ...options, bot: "devops", description: "to staging" },
      command,
    );
    expect(client.createBotTask).toHaveBeenCalledWith({
      botId: "devops",
      title: "Deploy",
      description: "to staging",
    });
    expect(result.data).toMatchObject({ number: "#3", bot: "devops", status: "queued" });
  });

  it("turns a refusal into a message, not a crash", async () => {
    client.createBotTask.mockRejectedValue(new Error('No Bot with id "ghost"'));
    await expect(runTaskAddCommand("x", { ...options, bot: "ghost" }, command)).rejects.toEqual({
      code: "BOT_TASK_REQUEST_FAILED",
      message: 'No Bot with id "ghost"',
    });
  });

  describe("naming a task", () => {
    beforeEach(() => {
      client.listBotTasks.mockResolvedValue({
        tasks: [task({ id: "uuid-3", number: 3 })],
        queues: [],
      });
      client.cancelBotTask.mockResolvedValue(task({ status: "cancelled" }));
    });

    it.each(["3", "#3"])("finds task %s of the Bot by its number", async (ref) => {
      await runTaskCancelCommand(ref, options, command);
      expect(client.listBotTasks).toHaveBeenCalledWith({ botId: "default" });
      expect(client.cancelBotTask).toHaveBeenCalledWith("uuid-3");
    });

    it("uses anything else as the task's id", async () => {
      await runTaskCancelCommand("uuid-3", options, command);
      expect(client.listBotTasks).not.toHaveBeenCalled();
      expect(client.cancelBotTask).toHaveBeenCalledWith("uuid-3");
    });

    it("says when the Bot has no such number", async () => {
      await expect(runTaskCancelCommand("9", options, command)).rejects.toMatchObject({
        code: "TASK_NOT_FOUND",
      });
      expect(client.cancelBotTask).not.toHaveBeenCalled();
    });
  });

  it("edits, puts first and retries by task", async () => {
    client.listBotTasks.mockResolvedValue({ tasks: [task({ id: "uuid-3" })], queues: [] });
    client.updateBotTask.mockResolvedValue(task({ title: "Deploy prod" }));
    client.moveBotTaskFirst.mockResolvedValue(task());
    client.requeueBotTask.mockResolvedValue(task());
    const edited = await runTaskEditCommand("3", { ...options, title: "Deploy prod" }, command);
    expect(client.updateBotTask).toHaveBeenCalledWith({
      id: "uuid-3",
      title: "Deploy prod",
      description: undefined,
    });
    expect(edited.data.title).toBe("Deploy prod");
    await runTaskFirstCommand("3", options, command);
    expect(client.moveBotTaskFirst).toHaveBeenCalledWith("uuid-3");
    await runTaskRetryCommand("3", options, command);
    expect(client.requeueBotTask).toHaveBeenCalledWith("uuid-3");
  });

  describe("reply", () => {
    beforeEach(() => {
      client.listBotTasks.mockResolvedValue({
        tasks: [task({ id: "uuid-3", status: "waiting_user", question: "q" })],
        queues: [],
      });
      client.replyBotTask.mockResolvedValue(task());
    });

    it("joins the words of the answer and gives the answer its own id", async () => {
      await runTaskReplyCommand("3", ["use", "staging"], options, command);
      const call = client.replyBotTask.mock.calls[0]![0];
      expect(call).toMatchObject({ id: "uuid-3", text: "use staging" });
      expect(call.replyId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("keeps the id the user gives, so a retry is saved once", async () => {
      await runTaskReplyCommand("3", ["ok"], { ...options, replyId: "mine-1" }, command);
      expect(client.replyBotTask.mock.calls[0]![0].replyId).toBe("mine-1");
    });
  });

  describe("run by an agent (ALP_AGENT_ID)", () => {
    const hasRun = () =>
      [
        client.createBotTask,
        client.updateBotTask,
        client.cancelBotTask,
        client.moveBotTaskFirst,
        client.requeueBotTask,
        client.replyBotTask,
      ].some((fn) => fn.mock.calls.length > 0);

    beforeEach(() => {
      vi.stubEnv("ALP_AGENT_ID", "main-1");
      client.fetchAgent.mockResolvedValue({ agent: { id: "main-1" } });
      client.listBotTasks.mockResolvedValue({ tasks: [task()], queues: [] });
    });

    it("refuses reply, in words, and changes nothing", async () => {
      await expect(runTaskReplyCommand("3", ["yes"], options, command)).rejects.toMatchObject({
        code: "BOT_TASK_FORBIDDEN_FOR_AGENT",
        message: expect.stringContaining("An agent cannot answer a waiting task"),
      });
      expect(hasRun()).toBe(false);
      expect(client.close).toHaveBeenCalled();
    });

    it("refuses edit, first and retry", async () => {
      await expect(
        runTaskEditCommand("3", { ...options, title: "x" }, command),
      ).rejects.toMatchObject({
        code: "BOT_TASK_FORBIDDEN_FOR_AGENT",
      });
      await expect(runTaskFirstCommand("3", options, command)).rejects.toMatchObject({
        code: "BOT_TASK_FORBIDDEN_FOR_AGENT",
      });
      await expect(runTaskRetryCommand("3", options, command)).rejects.toMatchObject({
        code: "BOT_TASK_FORBIDDEN_FOR_AGENT",
      });
      expect(hasRun()).toBe(false);
    });

    it("adds a task as that agent, so the daemon applies the Main rules", async () => {
      client.createBotTask.mockResolvedValue(
        task({ createdBy: { kind: "agent", agentId: "main-1" } }),
      );
      const result = await runTaskAddCommand("Deploy", { ...options, bot: "devops" }, command);
      expect(client.createBotTask).toHaveBeenCalledWith({
        botId: "devops",
        title: "Deploy",
        description: undefined,
        callerAgentId: "main-1",
      });
      expect(result.data.by).toBe("agent main-1");
    });

    it("cancels as that agent, which the daemon limits to the agent's own tasks", async () => {
      client.cancelBotTask.mockResolvedValue(task({ status: "cancelled" }));
      await runTaskCancelCommand("3", options, command);
      expect(client.cancelBotTask).toHaveBeenCalledWith("task-id-1", undefined, "main-1");
    });

    it("refuses an agent on a host without Bot tasks, and sends nothing", async () => {
      client.supportsBotTasks.mockReturnValue(false);
      await expect(runTaskAddCommand("Deploy", options, command)).rejects.toMatchObject({
        code: "BOT_TASKS_UNSUPPORTED",
      });
      await expect(runTaskCancelCommand("3", options, command)).rejects.toMatchObject({
        code: "BOT_TASKS_UNSUPPORTED",
      });
      expect(hasRun()).toBe(false);
      // Not even a lookup of the caller or of the task number happens first.
      expect(client.fetchAgent).not.toHaveBeenCalled();
      expect(client.listBotTasks).not.toHaveBeenCalled();
    });

    it("lists only the tasks that agent gave", async () => {
      client.listBotTasks.mockResolvedValue({
        tasks: [
          task({ id: "mine", number: 1, createdBy: { kind: "agent", agentId: "main-1" } }),
          task({ id: "theirs", number: 2, createdBy: { kind: "agent", agentId: "main-2" } }),
          task({ id: "users", number: 3, createdBy: { kind: "user" } }),
        ],
        queues: [],
      });
      const result = await runTaskListCommand({ ...options, all: true }, command);
      expect(result.data.map(idOfRow)).toEqual(["mine"]);
    });

    it("lets a Bot's own chat see only its own Bot's tasks", async () => {
      client.fetchAgent.mockResolvedValue({
        agent: { id: "main-1", metadata: { "alp.bot": "specialist", "alp.bot-id": "devops" } },
      });
      client.listBotTasks.mockResolvedValue({
        tasks: [task({ id: "a", botId: "devops" }), task({ id: "b", botId: "default" })],
        queues: [],
      });
      const result = await runTaskListCommand({ ...options, allBots: true }, command);
      expect(result.data.map(idOfRow)).toEqual(["a"]);
    });

    it("refuses every command, reads and writes, when the daemon does not know the agent", async () => {
      client.fetchAgent.mockResolvedValue(null);
      const runs = [
        () => runTaskListCommand(options, command),
        () => runTaskAddCommand("Deploy", options, command),
        () => runTaskEditCommand("3", { ...options, title: "x" }, command),
        () => runTaskCancelCommand("3", options, command),
        () => runTaskFirstCommand("3", options, command),
        () => runTaskRetryCommand("3", options, command),
        () => runTaskReplyCommand("3", ["yes"], options, command),
      ];
      for (const run of runs) {
        await expect(run()).rejects.toMatchObject({ code: "BOT_TASK_UNKNOWN_AGENT" });
      }
      expect(hasRun()).toBe(false);
    });
  });

  describe("reply by the user", () => {
    const waiting = (overrides: Record<string, unknown> = {}) =>
      task({
        status: "waiting_user",
        question: "Deploy to production?",
        questionId: "q7abcdef-1111",
        ...overrides,
      });
    const terminal = (isTty: boolean) => confirm.interactive.mockReturnValue(isTty);
    beforeEach(() => confirm.interactive.mockReturnValue(false));
    afterEach(() => vi.restoreAllMocks());

    it("shows a short code of the question in ls", async () => {
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      const result = await runTaskListCommand(options, command);
      expect(result.data[0]).toMatchObject({ question: "q7abcd" });
    });

    it("answers the question whose code the user names, and sends its id", async () => {
      const write = vi.spyOn(process.stderr, "write").mockImplementation(keepQuiet);
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      client.replyBotTask.mockResolvedValue(task({ status: "queued" }));
      await runTaskReplyCommand("3", ["yes"], { ...options, question: "q7abcd" }, command);
      expect(writtenText(write.mock.calls)).toContain(
        "Answering #3 (default): Deploy to production?",
      );
      expect(client.replyBotTask).toHaveBeenCalledWith(
        expect.objectContaining({ id: "task-id-1", questionId: "q7abcdef-1111", text: "yes" }),
      );
      expect(confirm.ask).not.toHaveBeenCalled();
    });

    it("refuses a code that is not the question that waits now, and saves nothing", async () => {
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      await expect(
        runTaskReplyCommand("3", ["yes"], { ...options, question: "zzzzzz" }, command),
      ).rejects.toMatchObject({ code: "BOT_TASK_QUESTION_CHANGED" });
      expect(client.replyBotTask).not.toHaveBeenCalled();
    });

    it("refuses with no code when there is no terminal to ask in, and says how to give it", async () => {
      terminal(false);
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      await expect(runTaskReplyCommand("3", ["yes"], options, command)).rejects.toMatchObject({
        code: "BOT_TASK_QUESTION_REQUIRED",
        message: expect.stringContaining("--question"),
      });
      expect(client.replyBotTask).not.toHaveBeenCalled();
    });

    it("in a terminal asks to confirm the question, and sends the answer only on yes", async () => {
      terminal(true);
      vi.spyOn(process.stderr, "write").mockImplementation(keepQuiet);
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      client.replyBotTask.mockResolvedValue(task({ status: "queued" }));
      confirm.ask.mockResolvedValueOnce(false);
      await expect(runTaskReplyCommand("3", ["yes"], options, command)).rejects.toMatchObject({
        code: "BOT_TASK_REPLY_DECLINED",
      });
      expect(client.replyBotTask).not.toHaveBeenCalled();
      expect(confirm.ask).toHaveBeenCalledWith(expect.stringContaining("Deploy to production?"));
      confirm.ask.mockResolvedValueOnce(true);
      await runTaskReplyCommand("3", ["yes"], options, command);
      expect(client.replyBotTask).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: "q7abcdef-1111" }),
      );
    });

    it.each(["queued", "running", "done", "failed", "cancelled"])(
      "refuses at the command a task that is %s, with or without a question code",
      async (status) => {
        client.listBotTasks.mockResolvedValue({
          tasks: [waiting({ status, questionId: "q7abcdef-1111" })],
          queues: [],
        });
        for (const extra of [{}, { question: "q7abcd" }]) {
          await expect(
            runTaskReplyCommand("3", ["yes"], { ...options, ...extra }, command),
          ).rejects.toMatchObject({
            code: "BOT_TASK_NOT_WAITING",
            message: expect.stringContaining(status),
          });
        }
        expect(client.replyBotTask).not.toHaveBeenCalled();
      },
    );

    it("tells the user when the Bot asked something else in the meantime, and saves nothing", async () => {
      client.listBotTasks.mockResolvedValue({ tasks: [waiting()], queues: [] });
      client.replyBotTask.mockRejectedValue(
        new Error("The task asks something else now. Read the new question first."),
      );
      await expect(
        runTaskReplyCommand("3", ["yes"], { ...options, question: "q7abcd" }, command),
      ).rejects.toMatchObject({
        code: "BOT_TASK_REQUEST_FAILED",
        message: expect.stringContaining("asks something else now"),
      });
    });

    it("sends no question id to a daemon that does not name questions", async () => {
      terminal(false);
      client.listBotTasks.mockResolvedValue({
        tasks: [task({ status: "waiting_user", question: "q" })],
        queues: [],
      });
      client.replyBotTask.mockResolvedValue(task());
      await runTaskReplyCommand("3", ["yes"], options, command);
      expect(client.replyBotTask.mock.calls[0]?.[0]).not.toHaveProperty("questionId");
    });
  });

  it("changes nothing for the user in a terminal, with or without the id of an agent unknown to the daemon", async () => {
    client.listBotTasks.mockResolvedValue({ tasks: [task()], queues: [] });
    client.createBotTask.mockResolvedValue(task());
    await runTaskAddCommand("Deploy", options, command);
    expect(client.createBotTask).toHaveBeenCalledWith({
      botId: "default",
      title: "Deploy",
      description: undefined,
    });
    expect(client.fetchAgent).not.toHaveBeenCalled();
  });
});
