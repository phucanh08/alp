import { z } from "zod";

import type { BuiltInToolName } from "../../tools/tool-metadata.js";
import {
  AlpToolInputError,
  type AlpToolConfig,
  type AlpToolExecutionContext,
  type AlpToolResult,
} from "../../tools/types.js";
import type { BotDelegation } from "./delegation.js";
import { BotTaskError } from "./store.js";

export interface RegisterBotDelegationToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: AlpToolConfig,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Inputs are validated by the catalog before execution.
    handler: (input: any, context: AlpToolExecutionContext) => Promise<AlpToolResult>,
  ) => void;
  /** The calling agent, or null for a caller that is not an agent. */
  resolveCaller: () => { id?: string } | null;
  delegation: () => BotDelegation | null;
}

const BLOCKED_TEXT: Record<string, string> = {
  opening: "the Bot's agent is being opened",
  no_agent: "the Bot has no agent yet",
  no_ready_provider: "no provider is ready for the Bot",
  provider_not_ready: "the Bot's provider is not ready or not signed in",
  model_not_found: "the Bot's model is not available",
  not_set_up: "the Bot is not set up yet (the user names it in the app)",
  open_failed: "the Bot's agent could not be opened",
};

function noteOf(task: {
  question: string | null;
  waitingReason: string | null;
  blocked: string | null;
}): string {
  if (task.question) return ` — the Bot asked the user: ${task.question}`;
  if (task.blocked)
    return ` — waiting: ${(Object.hasOwn(BLOCKED_TEXT, task.blocked) ? BLOCKED_TEXT[task.blocked] : null) ?? task.blocked}`;
  return task.waitingReason ? ` — parked: ${task.waitingReason}` : "";
}

function textResult(text: string, structuredContent: Record<string, unknown>): AlpToolResult {
  return { content: [{ type: "text", text }], structuredContent };
}

/**
 * The tools a Main has to give work to the Bots of its project. They are the Main's whole part:
 * giving a task, seeing it, cancelling it. The caller is the agent the daemon launched the tool
 * for, never a parameter, and the daemon checks who it is and which project it works in
 * (`BotDelegation`, [docs/bot-tasks.md#a-main-gives-a-bot-a-task]).
 */
export function registerBotDelegationTools(options: RegisterBotDelegationToolsOptions): void {
  const asMain = async <T>(run: (delegation: BotDelegation, agentId: string) => Promise<T>) => {
    const caller = options.resolveCaller();
    if (!caller?.id) throw new AlpToolInputError("Only an agent can give tasks to a Bot.");
    const delegation = options.delegation();
    if (!delegation) throw new AlpToolInputError("This daemon does not keep Bot tasks.");
    try {
      return await run(delegation, caller.id);
    } catch (error) {
      if (error instanceof BotTaskError) throw new AlpToolInputError(error.message);
      throw error;
    }
  };

  options.registerTool(
    "list_project_bots",
    {
      title: "List the Bots of this project",
      description:
        "The Bots that look after the project you work in, with what each one is for. Use it to find the Bot for work that belongs to its specialty, before giving it a task. An empty list means no Bot looks after this project.",
      inputSchema: {},
      outputSchema: {
        bots: z.array(
          z.object({ id: z.string(), name: z.string().nullable(), specialty: z.string() }),
        ),
      },
    },
    async () =>
      asMain(async (delegation, agentId) => {
        const bots = await delegation.botsFor(agentId);
        const text =
          bots.length === 0
            ? "No Bot looks after this project."
            : bots
                .map(
                  (bot) =>
                    `${bot.id}${bot.name ? ` (${bot.name})` : ""}: ${bot.specialty || "no specialty written"}`,
                )
                .join("\n");
        return textResult(text, { bots });
      }),
  );

  options.registerTool(
    "give_bot_task",
    {
      title: "Give a task to a Bot",
      description:
        "Give a task to a Bot of this project and return at once with its number. Do not wait: the Bot works through its own list, and its result (done, failed, or cancelled by the user) arrives later as a message in this chat. When the Bot needs the user's answer, the user answers in the Bot's own chat and you hear nothing until you ask with list_given_bot_tasks. Giving a task is your request, not the user's approval: the Bot still waits for the user's own yes before it deploys, pushes, deletes or spends money. If the user did not ask for this work, ask them before you give it. At most 10 of your tasks can be open at once.",
      inputSchema: {
        botId: z.string().min(1).describe("The Bot's id from list_project_bots."),
        title: z.string().min(1).describe("What to do, in a line."),
        description: z
          .string()
          .optional()
          .describe("Details the Bot needs: what, where, and what a good result looks like."),
      },
      outputSchema: { taskId: z.string(), number: z.number(), botId: z.string() },
    },
    async (input: { botId: string; title: string; description?: string }) =>
      asMain(async (delegation, agentId) => {
        const task = await delegation.give(agentId, input);
        return textResult(
          `Task #${task.number} is queued for Bot "${task.botId}" (task id ${task.id}). Its result will arrive as a message; do not wait for it.`,
          { taskId: task.id, number: task.number, botId: task.botId },
        );
      }),
  );

  options.registerTool(
    "list_given_bot_tasks",
    {
      title: "List the Bot tasks you gave",
      description:
        "The tasks you gave to Bots that are not finished: queued, running, or waiting for the user's answer (with the question the Bot asked). Finished tasks are not listed: their result already came as a message. It shows only your own tasks.",
      inputSchema: {},
      outputSchema: {
        tasks: z.array(
          z.object({
            id: z.string(),
            botId: z.string(),
            number: z.number(),
            title: z.string(),
            status: z.string(),
            question: z.string().nullable(),
            waitingReason: z.string().nullable(),
          }),
        ),
      },
    },
    async () =>
      asMain(async (delegation, agentId) => {
        const tasks = await delegation.given(agentId);
        const text =
          tasks.length === 0
            ? "You have no open tasks with a Bot."
            : tasks
                .map(
                  (task) =>
                    `#${task.number} [${task.status}] ${task.title} (Bot ${task.botId}, id ${task.id})${noteOf(task)}`,
                )
                .join("\n");
        return textResult(text, { tasks });
      }),
  );

  options.registerTool(
    "cancel_given_bot_task",
    {
      title: "Cancel a Bot task you gave",
      description:
        "Cancel a task you gave that is not finished. A Bot already working on it is stopped. You can only cancel your own tasks, never the user's or another agent's.",
      inputSchema: {
        taskId: z
          .string()
          .min(1)
          .describe("The task id from give_bot_task or list_given_bot_tasks."),
      },
      outputSchema: { taskId: z.string(), status: z.string() },
    },
    async (input: { taskId: string }) =>
      asMain(async (delegation, agentId) => {
        const task = await delegation.cancel(agentId, input.taskId);
        return textResult(`Task #${task.number} is now ${task.status}.`, {
          taskId: task.id,
          status: task.status,
        });
      }),
  );
}
