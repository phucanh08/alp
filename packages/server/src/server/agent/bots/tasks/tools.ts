import { z } from "zod";

import type { BuiltInToolName } from "../../tools/tool-metadata.js";
import {
  AlpToolInputError,
  type AlpToolConfig,
  type AlpToolExecutionContext,
  type AlpToolResult,
} from "../../tools/types.js";
import { botIdOf } from "../../bot-tool-policy.js";
import { isTopLevelBotAgent } from "./runtime.js";
import type { BotTaskService } from "./service.js";
import { BotTaskError } from "./store.js";

export interface RegisterBotTaskToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: AlpToolConfig,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Inputs are validated by the catalog before execution.
    handler: (input: any, context: AlpToolExecutionContext) => Promise<AlpToolResult>,
  ) => void;
  /** The calling agent, or null for a caller that is not an agent. */
  resolveCaller: () => {
    id?: string;
    metadata?: Record<string, unknown> | undefined;
    labels?: Record<string, string> | undefined;
  } | null;
  service: () => BotTaskService | null;
}

const NOT_A_BOT =
  "Only a Bot's own agent can use the task tools. This agent is not a Bot, or it was created by another agent.";

function parkedNote(reason: string | null): string {
  return reason ? ` — parked: ${reason}` : "";
}

function textResult(text: string, structuredContent: Record<string, unknown>): AlpToolResult {
  return { content: [{ type: "text", text }], structuredContent };
}

/**
 * The two tools a Bot has for its tasks: read its own list and report on its running task. They
 * are the Bot's whole part in the queue. Adding, editing, cancelling, ordering and answering are
 * the user's, through `bot.task.*` ([docs/bot-tasks.md]).
 */
export function registerBotTaskTools(options: RegisterBotTaskToolsOptions): void {
  const withBot = async <T>(
    run: (botId: string, service: BotTaskService, agentId: string | undefined) => Promise<T>,
  ) => {
    const caller = options.resolveCaller();
    const botId = caller ? botIdOf(caller.metadata) : null;
    // Only the Bot's own agent: a worker (it has a parent) or any other agent is refused, even one
    // that copied the Bot's metadata.
    if (!caller || botId === null || !isTopLevelBotAgent(caller)) {
      throw new AlpToolInputError(NOT_A_BOT);
    }
    const service = options.service();
    if (!service) throw new AlpToolInputError("This daemon does not keep Bot tasks.");
    try {
      return await run(botId, service, caller.id);
    } catch (error) {
      if (error instanceof BotTaskError) throw new AlpToolInputError(error.message);
      throw error;
    }
  };

  const taskShape = z.object({
    id: z.string(),
    number: z.number(),
    title: z.string(),
    description: z.string(),
    status: z.string(),
    question: z.string().nullable(),
    waitingReason: z.string().nullable(),
    createdBy: z.string(),
  });

  options.registerTool(
    "list_bot_tasks",
    {
      title: "List your tasks",
      description:
        'Your own task list: the tasks that are queued, running or waiting for the user\'s answer, in the order you will get them. Use it to see which tasks wait for the user, for example to tell which one an unspecific "ok" may answer. It shows only your own tasks.',
      inputSchema: {},
      outputSchema: { tasks: z.array(taskShape) },
    },
    async () =>
      withBot(async (botId, service) => {
        const { tasks } = await service.list(botId);
        const open = tasks
          .filter(
            (task) =>
              task.status === "queued" ||
              task.status === "running" ||
              task.status === "waiting_user",
          )
          .map((task) => ({
            id: task.id,
            number: task.number,
            title: task.title,
            description: task.description,
            status: task.status,
            question: task.question,
            waitingReason: task.waitingReason ?? null,
            createdBy:
              task.createdBy.kind === "user" ? "the user" : `agent ${task.createdBy.agentId}`,
          }));
        const text =
          open.length === 0
            ? "You have no open tasks."
            : open
                .map(
                  (task) =>
                    `#${task.number} [${task.status}] ${task.title} (id ${task.id}, from ${task.createdBy})${task.question ? ` — asked: ${task.question}` : parkedNote(task.waitingReason)}`,
                )
                .join("\n");
        return textResult(text, { tasks: open });
      }),
  );

  options.registerTool(
    "report_bot_task",
    {
      title: "Report on your running task",
      description:
        'Report on the task you are working on. status "done": finished, text is a short result. status "failed": you cannot do it, text is the reason. status "waiting_user": you need the user\'s answer or approval first, text is the one question to ask; waiting frees you for your next task and the user\'s answer comes back to this task. You can only report on your own running task. Call it before your turn ends.',
      inputSchema: {
        taskId: z.string().min(1).describe("The task id from the message that gave you the task."),
        status: z.enum(["done", "failed", "waiting_user"]),
        attempt: z
          .number()
          .int()
          .optional()
          .describe(
            "Required: the attempt number from the message that gave you the task. A report without it, or with an old one, is refused.",
          ),
        text: z
          .string()
          .optional()
          .describe("The result (done), the reason (failed) or the question (waiting_user)."),
      },
      outputSchema: { taskId: z.string(), status: z.string() },
    },
    async (input: {
      taskId: string;
      status: "done" | "failed" | "waiting_user";
      attempt?: number;
      text?: string;
    }) =>
      withBot(async (botId, service, agentId) => {
        const report =
          input.status === "done"
            ? { status: "done" as const, text: input.text }
            : { status: input.status, text: input.text ?? "" };
        const task = await service.report(
          botId,
          input.taskId,
          report,
          agentId === undefined ? undefined : { agentId, attempt: input.attempt },
        );
        return textResult(`Task #${task.number} is now ${task.status}.`, {
          taskId: task.id,
          status: task.status,
        });
      }),
  );
}
