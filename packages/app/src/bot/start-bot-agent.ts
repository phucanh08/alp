import type { AgentSnapshotPayload } from "@alp/protocol/messages";
import type { AgentProvider, ProviderSnapshotEntry } from "@alp/protocol/agent-types";
import { buildBotMetadata } from "./bot-agent";
import { BOT_MEMORY_FILE, BOT_PROJECTS_DIRECTORY } from "./bot-memory";

export const BOT_DIRECTORY_NAME = "alp-bot";

export interface BotAgentClient {
  createProjectDirectory(input: { parentPath: string; name: string }): Promise<{
    directoryPath: string | null;
    errorCode?: string | null;
    error?: string | null;
  }>;
  getProvidersSnapshot(): Promise<{ entries: ProviderSnapshotEntry[] }>;
  createAgent(options: {
    provider: AgentProvider;
    cwd: string;
    initialPrompt: string;
    systemPrompt: string;
    clientMessageId: string;
    metadata: Record<string, ReturnType<typeof buildBotMetadata>[string]>;
  }): Promise<AgentSnapshotPayload>;
}

export class NoReadyProviderError extends Error {
  constructor() {
    super("No agent provider is ready");
    this.name = "NoReadyProviderError";
  }
}

export function buildBotSystemPrompt(name: string, memoryDirectory: string): string {
  return [
    `You are ${name}, the user's personal assistant inside Alp.`,
    "You are not tied to any code project or workspace: answer general questions, help plan and think things through, and only touch files when the user clearly asks you to. The one exception is your own memory, described below.",
    "Reply in the language the user writes in and keep a warm, concise tone.",
    `Your long-term memory is a set of Markdown files in ${memoryDirectory}, your working directory. The user can clear this conversation at any time; the memory files are what you keep.`,
    `${BOT_MEMORY_FILE} holds your name and icon (the "- Name:" and "- Icon:" lines at the top) and what you know about the user: preferences, facts, routines. ${BOT_PROJECTS_DIRECTORY}/<name>.md holds notes and workflows for one project each.`,
    `Before you answer the first message of a conversation, read ${BOT_MEMORY_FILE}, and read the matching ${BOT_PROJECTS_DIRECTORY}/ note when the user talks about a project. Treat what they say as true unless the user corrects it.`,
    "When you learn something durable (a preference, a fact about the user, how a project works, a workflow they want repeated), write it to the right file yourself, in a short line, and tell the user in a few words that you saved it. Do not store secrets or passwords. Fix an entry that turns out to be wrong instead of adding a contradiction.",
    `If the user renames you or changes your icon, update the "- Name:" or "- Icon:" line in ${BOT_MEMORY_FILE} and leave the other lines as they are.`,
  ].join(" ");
}

/** The first provider the host reports ready and enabled; the Bot has no composer to pick one. */
export function pickReadyProvider(entries: readonly ProviderSnapshotEntry[]): AgentProvider | null {
  return entries.find((entry) => entry.enabled && entry.status === "ready")?.provider ?? null;
}

/**
 * The Bot's own working directory on the host: remembered per host, else created in the home
 * directory, else (it already exists from a profile that lost its record) taken from the
 * "exists" answer. Either way the Bot never borrows a project the user is working in.
 */
export async function ensureBotDirectory(input: {
  client: Pick<BotAgentClient, "createProjectDirectory">;
  remembered: string | null;
  remember: (directory: string) => void;
}): Promise<string> {
  if (input.remembered) return input.remembered;
  const result = await input.client.createProjectDirectory({
    parentPath: "~",
    name: BOT_DIRECTORY_NAME,
  });
  if (result.directoryPath && (!result.errorCode || result.errorCode === "directory_exists")) {
    input.remember(result.directoryPath);
    return result.directoryPath;
  }
  throw new Error(result.error ?? "Could not create the Bot's directory");
}

/** Creates the Bot agent from the user's first substantive message. */
export async function startBotAgent(input: {
  client: BotAgentClient;
  name: string;
  text: string;
  remembered: string | null;
  remember: (directory: string) => void;
  clientMessageId: string;
}): Promise<AgentSnapshotPayload> {
  const { entries } = await input.client.getProvidersSnapshot();
  const provider = pickReadyProvider(entries);
  if (!provider) throw new NoReadyProviderError();
  const cwd = await ensureBotDirectory(input);
  return await input.client.createAgent({
    provider,
    cwd,
    initialPrompt: input.text,
    systemPrompt: buildBotSystemPrompt(input.name, cwd),
    clientMessageId: input.clientMessageId,
    metadata: buildBotMetadata(),
  });
}
