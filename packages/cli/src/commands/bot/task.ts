import { randomUUID } from "node:crypto";

import { Command } from "commander";
import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import type { BotTask } from "@alp/protocol/bot-tasks";

import { DaemonConnectionError } from "@alp/client/internal/daemon-client-core";

import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  ListResult,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { confirmAnswer, isInteractive } from "./confirm.js";

interface TaskRow {
  id: string;
  number: string;
  bot: string;
  status: string;
  title: string;
  note: string;
  tries: string;
  by: string;
  /** A short code of the question a waiting task asks; `reply --question` takes it. */
  question: string;
}

const taskSchema: OutputSchema<TaskRow> = {
  idField: "id",
  columns: [
    { header: "#", field: "number", width: 5 },
    { header: "BOT", field: "bot", width: 14 },
    { header: "STATUS", field: "status", width: 13 },
    { header: "Q", field: "question", width: 7 },
    { header: "TITLE", field: "title", width: 34 },
    { header: "NOTE", field: "note", width: 40 },
    { header: "TRIES", field: "tries", width: 6 },
    { header: "BY", field: "by", width: 14 },
    { header: "ID", field: "id", width: 38 },
  ],
};

function oneLine(text: string, max = 60): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The daemon's own reasons, in words. An unknown code (a newer daemon) is shown as it is. */
const WAITING_REASONS: Record<string, string> = {
  no_report: "the Bot stopped without reporting a result",
  stopped: "its turn was stopped before it reported",
};
function describeReason(code: string): string {
  return WAITING_REASONS[code] ?? code;
}

/** What the user needs next: the question a waiting task asks, or how a finished one ended. */
function noteOf(task: BotTask): string {
  switch (task.status) {
    case "waiting_user":
      return task.waitingReason
        ? `parked: ${describeReason(task.waitingReason)}`
        : `asks: ${oneLine(task.question ?? "")}`;
    case "done":
      return task.result ? `result: ${oneLine(task.result)}` : "";
    case "failed":
      return `error: ${oneLine(task.error ?? "")}`;
    default:
      return "";
  }
}

const QUESTION_CODE_LENGTH = 6;

/** The first characters of the id of the question a task waits on: what `reply --question` takes. */
function questionCodeOf(task: BotTask): string {
  return task.status === "waiting_user" && task.questionId
    ? task.questionId.slice(0, QUESTION_CODE_LENGTH)
    : "";
}

function toRow(task: BotTask): TaskRow {
  return {
    id: task.id,
    number: `#${task.number}`,
    bot: task.botId,
    status: task.status,
    title: task.title,
    note: noteOf(task),
    tries: String(task.attempts),
    question: questionCodeOf(task),
    by: task.createdBy.kind === "user" ? "user" : `agent ${task.createdBy.agentId}`,
  };
}

async function connectTasks(options: CommandOptions) {
  const client = await connectToDaemon({ target: options.daemonTarget });
  if (!client.supportsBotTasks()) {
    await client.close().catch(() => {});
    throw {
      code: "BOT_TASKS_UNSUPPORTED",
      message: "This daemon does not keep Bot tasks. Update it first.",
    } satisfies CommandError;
  }
  return client;
}

type TasksClient = Awaited<ReturnType<typeof connectTasks>>;

/**
 * The agent that runs this command (`ALP_AGENT_ID`), if any. An agent is not the user: it gives
 * tasks as a Main and cancels only its own, and everything else about the queue is the user's. An
 * agent that unsets the variable in the user's shell is not caught here, the same as with any other
 * command of this CLI ([docs/bot-tasks.md#known-edges]).
 */
async function callerAgentOf(client: TasksClient): Promise<string | undefined> {
  return (await callerOf(client))?.agentId;
}

interface Caller {
  agentId: string;
  /** The Bot this agent is, when it is one (its chat); null for a Main or any other agent. */
  botId: string | null;
}

/**
 * Who runs the command. No `ALP_AGENT_ID`: the user. With it, the daemon must know that agent,
 * or the command is refused: an agent that picks another host must not become the user there.
 */
async function callerOf(client: TasksClient): Promise<Caller | undefined> {
  const agentId = process.env.ALP_AGENT_ID?.trim();
  if (!agentId) return undefined;
  const found = await client.fetchAgent({ agentId }).catch((error: unknown) => {
    // A missing agent is a daemon answer; a lost or timed-out connection is not.
    if (error instanceof DaemonConnectionError) throw error;
    return null;
  });
  if (found?.agent.id !== agentId) {
    throw {
      code: "BOT_TASK_UNKNOWN_AGENT",
      message:
        "ALP_AGENT_ID names an agent this daemon does not know (it belongs to another host). Bot task commands are refused so that nothing is recorded as the user's.",
    } satisfies CommandError;
  }
  return { agentId, botId: botIdOfAgent(found.agent.metadata) };
}

function botIdOfAgent(metadata: Record<string, unknown> | undefined): string | null {
  const kind = metadata?.["alp.bot"];
  if (kind === "personal-assistant") return DEFAULT_BOT_ID;
  const id = metadata?.["alp.bot-id"];
  return kind === "specialist" && typeof id === "string" ? id : null;
}

function refusedForAgent(action: string): never {
  throw {
    code: "BOT_TASK_FORBIDDEN_FOR_AGENT",
    message: `An agent cannot ${action}: that is the user's. Ask the user, or use give_bot_task and cancel_given_bot_task for tasks you gave.`,
  } satisfies CommandError;
}

/** A daemon refusal is a message for the user, not a crash with a stack trace. */
async function asCommandError<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw {
      code: "BOT_TASK_REQUEST_FAILED",
      message: error instanceof Error ? error.message : String(error),
    } satisfies CommandError;
  }
}

function botOf(options: CommandOptions): string {
  return options.bot === undefined ? DEFAULT_BOT_ID : String(options.bot);
}

/** `3`, `#3` (that Bot's task number) or the task's own id. */
async function resolveTask(client: TasksClient, ref: string, botId: string): Promise<string> {
  const number = /^#?(\d+)$/.exec(ref);
  if (!number) return ref;
  const { tasks } = await client.listBotTasks({ botId });
  const found = tasks.find((task) => task.number === Number(number[1]));
  if (!found) {
    throw {
      code: "TASK_NOT_FOUND",
      message: `Bot "${botId}" has no task #${number[1]}`,
    } satisfies CommandError;
  }
  return found.id;
}

/** The task a reference names, when the daemon lists it, and its id either way. */
async function findTask(
  client: TasksClient,
  ref: string,
  botId: string,
): Promise<{ id: string; task: BotTask | null }> {
  const number = /^#?(\d+)$/.exec(ref);
  const { tasks } = await client.listBotTasks(number ? { botId } : {});
  const found = number ? tasks.find((task) => task.number === Number(number[1])) : undefined;
  if (number && !found) {
    throw {
      code: "TASK_NOT_FOUND",
      message: `Bot "${botId}" has no task #${number[1]}`,
    } satisfies CommandError;
  }
  const task = found ?? tasks.find((candidate) => candidate.id === ref) ?? null;
  return { id: task?.id ?? ref, task };
}

/** What a client says about a queue that cannot move (`BOT_QUEUE_BLOCKED` in the protocol). */
function blockedNote(blocked: string): string {
  switch (blocked) {
    case "opening":
      return "is being opened; its queued tasks start in a moment.";
    case "no_ready_provider":
      return "cannot start: no agent provider is ready. Its queued tasks start when one is.";
    case "provider_not_ready":
      return "cannot start: the provider of its profile is not ready (not signed in or disabled). Its queued tasks start when it is.";
    case "model_not_found":
      return "cannot start: the model of its profile is not offered by its provider. Edit the Bot or fix the provider; its queued tasks start then.";
    case "not_set_up":
      return "has no name yet; open it in the app to set it up, and its queued tasks start.";
    case "open_failed":
      return "could not be started; the daemon will try again. See the daemon log.";
    default:
      return "has no open chat yet; its queued tasks start when it has one.";
  }
}

const OPEN = new Set(["queued", "running", "waiting_user"]);

function visibleTo(caller: Caller, task: BotTask): boolean {
  if (caller.botId !== null) return task.botId === caller.botId;
  return task.createdBy.kind === "agent" && task.createdBy.agentId === caller.agentId;
}

export async function runTaskListCommand(
  options: CommandOptions,
  _command: Command,
): Promise<ListResult<TaskRow>> {
  const client = await connectTasks(options);
  try {
    const caller = await callerOf(client);
    const { tasks: listed, queues } = await asCommandError(() =>
      client.listBotTasks({ botId: options.allBots ? undefined : botOf(options) }),
    );
    // An agent sees what concerns it: a Main the tasks it gave, a Bot its own queue. The user sees
    // everything.
    const tasks = caller ? listed.filter((task) => visibleTo(caller, task)) : listed;
    const shown = options.all ? tasks : tasks.filter((task) => OPEN.has(task.status));
    for (const queue of queues) {
      if (queue.blocked !== null && shown.some((task) => task.botId === queue.botId)) {
        process.stderr.write(`Bot "${queue.botId}" ${blockedNote(queue.blocked)}\n`);
      }
    }
    return { type: "list", data: shown.map(toRow), schema: taskSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runTaskAddCommand(
  title: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<TaskRow>> {
  const client = await connectTasks(options);
  try {
    const callerAgentId = await callerAgentOf(client);
    const task = await asCommandError(() =>
      client.createBotTask({
        botId: botOf(options),
        title,
        description: options.description === undefined ? undefined : String(options.description),
        ...(callerAgentId === undefined ? {} : { callerAgentId }),
      }),
    );
    return { type: "single", data: toRow(task), schema: taskSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runTaskEditCommand(
  ref: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<TaskRow>> {
  const client = await connectTasks(options);
  try {
    if ((await callerAgentOf(client)) !== undefined) refusedForAgent("edit a task");
    const id = await resolveTask(client, ref, botOf(options));
    const task = await asCommandError(() =>
      client.updateBotTask({
        id,
        title: options.title === undefined ? undefined : String(options.title),
        description: options.description === undefined ? undefined : String(options.description),
      }),
    );
    return { type: "single", data: toRow(task), schema: taskSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

type SimpleChange = "cancelBotTask" | "moveBotTaskFirst" | "requeueBotTask";

const SIMPLE_CHANGE_FOR_AGENT: Record<SimpleChange, string | null> = {
  // An agent cancels the tasks it gave, and nothing else.
  cancelBotTask: null,
  moveBotTaskFirst: "put a task first",
  requeueBotTask: "run a task again",
};

function simpleCommand(change: SimpleChange) {
  return async function run(
    ref: string,
    options: CommandOptions,
    _command: Command,
  ): Promise<SingleResult<TaskRow>> {
    const client = await connectTasks(options);
    try {
      const callerAgentId = await callerAgentOf(client);
      const refused = SIMPLE_CHANGE_FOR_AGENT[change];
      if (callerAgentId !== undefined && refused !== null) refusedForAgent(refused);
      const id = await resolveTask(client, ref, botOf(options));
      const task = await asCommandError(() =>
        change === "cancelBotTask" && callerAgentId !== undefined
          ? client.cancelBotTask(id, undefined, callerAgentId)
          : client[change](id),
      );
      return { type: "single", data: toRow(task), schema: taskSchema };
    } finally {
      await client.close().catch(() => {});
    }
  };
}

export const runTaskCancelCommand = simpleCommand("cancelBotTask");
export const runTaskFirstCommand = simpleCommand("moveBotTaskFirst");
export const runTaskRetryCommand = simpleCommand("requeueBotTask");

/**
 * Which question the user's answer is for. The newest one is never taken on trust: the user names
 * it (`--question <code>` from `ls`), or confirms the question that is shown. Without a terminal
 * and without the code nothing is sent. A daemon that does not name questions has nothing to name.
 */
async function questionToAnswer(
  task: BotTask | undefined,
  options: CommandOptions,
): Promise<string | undefined> {
  if (task && task.status !== "waiting_user") {
    throw {
      code: "BOT_TASK_NOT_WAITING",
      message: `Task #${task.number} is ${task.status}, not waiting for an answer. Nothing was sent.`,
    } satisfies CommandError;
  }
  if (!task?.questionId) return undefined;
  const asked = task.waitingReason
    ? `parked: ${describeReason(task.waitingReason)}`
    : (task.question ?? "");
  const code = typeof options.question === "string" ? options.question.trim() : "";
  if (code.length > 0) {
    if (!task.questionId.startsWith(code)) {
      throw {
        code: "BOT_TASK_QUESTION_CHANGED",
        message: `Task #${task.number} no longer asks question ${code}. It asks (code ${questionCodeOf(task)}): ${asked}\nRun \`alp bot task ls\` and answer again with the new code.`,
      } satisfies CommandError;
    }
    process.stderr.write(`Answering #${task.number} (${task.botId}): ${asked}\n`);
    return task.questionId;
  }
  if (!isInteractive()) {
    throw {
      code: "BOT_TASK_QUESTION_REQUIRED",
      message: `Task #${task.number} waits for an answer to: ${asked}\nSay which question you answer: add --question ${questionCodeOf(task)} (the code in the Q column of \`alp bot task ls\`). The newest question is not assumed, because the Bot may have asked another one since you read the list.`,
    } satisfies CommandError;
  }
  const shown = `Answering #${task.number} (${task.botId}): ${asked}\nIs this the question you are answering?`;
  if (!(await confirmAnswer(shown))) {
    throw {
      code: "BOT_TASK_REPLY_DECLINED",
      message: "Nothing was sent.",
    } satisfies CommandError;
  }
  return task.questionId;
}

export async function runTaskReplyCommand(
  ref: string,
  text: string[],
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<TaskRow>> {
  const client = await connectTasks(options);
  try {
    // The answer to a waiting task is the user's own; no agent gives it, a Main included.
    if ((await callerAgentOf(client)) !== undefined) refusedForAgent("answer a waiting task");
    const target = await findTask(client, ref, botOf(options));
    const questionId = await questionToAnswer(target.task ?? undefined, options);
    const task = await asCommandError(() =>
      client.replyBotTask({
        id: target.id,
        // A fresh id per command; pass --reply-id to retry the same answer safely.
        replyId: options.replyId === undefined ? randomUUID() : String(options.replyId),
        ...(questionId === undefined ? {} : { questionId }),
        text: text.join(" "),
      }),
    );
    return { type: "single", data: toRow(task), schema: taskSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

const botOption = ["--bot <id>", "The Bot (default: default)"] as const;

export function createBotTaskCommand(): Command {
  const task = new Command("task").description(
    "A Bot's task list: it works on one task at a time. A task is a number (3 or #3, with --bot) or an id",
  );
  addJsonAndDaemonHostOptions(
    task
      .command("ls")
      .description("List a Bot's open tasks, in the order it gets them")
      .option(...botOption)
      .option("--all-bots", "List every Bot's tasks")
      .option("--all", "Include finished and cancelled tasks"),
  ).action(withOutput(runTaskListCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("add")
      .description("Add a task to a Bot's queue")
      .argument("<title>", "What to do, in a line")
      .option(...botOption)
      .option("--description <text>", "Details"),
  ).action(withOutput(runTaskAddCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("edit")
      .description("Change a task that is not running or done")
      .argument("<task>", "Task number or id")
      .option(...botOption)
      .option("--title <text>", "New title")
      .option("--description <text>", "New description"),
  ).action(withOutput(runTaskEditCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("cancel")
      .description("Cancel a task that is not finished")
      .argument("<task>", "Task number or id")
      .option(...botOption),
  ).action(withOutput(runTaskCancelCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("first")
      .description("Put a queued task in front of the others")
      .argument("<task>", "Task number or id")
      .option(...botOption),
  ).action(withOutput(runTaskFirstCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("retry")
      .description("Run a done, failed or cancelled task again, after the queued ones")
      .argument("<task>", "Task number or id")
      .option(...botOption),
  ).action(withOutput(runTaskRetryCommand));
  addJsonAndDaemonHostOptions(
    task
      .command("reply")
      .description("Answer a task that waits for you; it goes to the front of the queue")
      .argument("<task>", "Task number or id")
      .argument("<text...>", "Your answer")
      .option(...botOption)
      .option(
        "--question <code>",
        "The question you answer: the code in the Q column of `ls`. Without it you are asked to confirm the question",
      )
      .option("--reply-id <id>", "Your own id for this answer; the same id is saved once"),
  ).action(withOutput(runTaskReplyCommand));
  return task;
}
