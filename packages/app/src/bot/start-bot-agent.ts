import type { AgentSnapshotPayload } from "@alp/protocol/messages";
import type { AgentProvider, ProviderSnapshotEntry } from "@alp/protocol/agent-types";
import {
  buildBotSystemPrompt,
  pickBotModeId,
  pickReadyProvider,
} from "@alp/protocol/bot-agent-launch";
import { buildBotMetadata, buildSpecialistMetadata } from "./bot-agent";
import type { BotMemoryLayout } from "./bot-memory";

// The prompt, the start mode and the provider pick are shared with the daemon, which opens a Bot's
// agent when the Bot has tasks and none is running (`bot-agent-launch.ts` in the protocol package).
export { buildBotSystemPrompt, pickBotModeId, pickReadyProvider };

export const BOT_DIRECTORY_NAME = "alp-bot";

/**
 * The daemon opens a Bot's agent when the Bot has tasks, so a create the app sends in the same
 * moment is refused with `bot_agent_exists`, and the message names the agent that won. The client
 * hands the app only the message text (the code does not reach it), so the id is read from it.
 */
export function existingBotAgentId(error: unknown): string | null {
  const message = error instanceof Error ? error.message : "";
  return /already has an agent \(([^)\s]+)\)/.exec(message)?.[1] ?? null;
}

/**
 * Creates the Bot's agent with the user's first message, or, when the daemon got there first,
 * sends that message to the agent it made. The create's `clientMessageId` is the message id on
 * both paths, so the text reaches the Bot once. Any other failure is the caller's.
 */
async function createOrJoin(
  client: BotAgentClient,
  options: Parameters<BotAgentClient["createAgent"]>[0],
): Promise<{ id: string }> {
  try {
    return await client.createAgent(options);
  } catch (error) {
    const agentId = existingBotAgentId(error);
    if (!agentId) throw error;
    // Queued, so it never interrupts the turn the daemon started for a task.
    await client.sendAgentMessage(agentId, options.initialPrompt, {
      messageId: options.clientMessageId,
      activeTurnBehavior: "queue",
    });
    return { id: agentId };
  }
}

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
    modeId?: string;
    model?: string;
    metadata: Record<string, ReturnType<typeof buildBotMetadata>[string]>;
  }): Promise<AgentSnapshotPayload>;
  /** Used only to hand the message to an agent the daemon opened first (`bot_agent_exists`). */
  sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; activeTurnBehavior?: "queue" },
  ): Promise<unknown>;
}

export class NoReadyProviderError extends Error {
  constructor() {
    super("No agent provider is ready");
    this.name = "NoReadyProviderError";
  }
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
  name: string | null;
  text: string;
  remembered: string | null;
  remember: (directory: string) => void;
  clientMessageId: string;
  /** Where this host keeps the Bot's memory; "root" for a host without botProjectMemory. */
  memoryLayout?: BotMemoryLayout;
}): Promise<{ id: string }> {
  const { entries } = await input.client.getProvidersSnapshot();
  const provider = pickReadyProvider(entries);
  if (!provider) throw new NoReadyProviderError();
  const cwd = await ensureBotDirectory(input);
  return await createOrJoin(input.client, {
    provider,
    cwd,
    initialPrompt: input.text,
    systemPrompt: buildBotSystemPrompt(input.name, cwd, input.memoryLayout),
    clientMessageId: input.clientMessageId,
    ...(pickBotModeId(provider) ? { modeId: pickBotModeId(provider) } : {}),
    metadata: buildBotMetadata(input.memoryLayout),
  });
}

/** What `startSpecialistAgent` needs from a Bot's profile. */
export interface SpecialistTarget {
  id: string;
  name: string | null;
  specialty: string;
  /** The Bot's own directory; its memory is `.alp/memory` inside it. */
  directory: string;
  provider: string | null;
  model: string | null;
}

/**
 * Creates the agent of a Bot other than the first from the user's first message. The Bot's
 * directory comes from its profile, so nothing is created on the host here, and its model is the
 * profile's when the user set one; otherwise it is picked as for the first Bot.
 */
export async function startSpecialistAgent(input: {
  client: BotAgentClient;
  bot: SpecialistTarget;
  text: string;
  clientMessageId: string;
}): Promise<{ id: string }> {
  const { bot } = input;
  let provider = bot.provider;
  if (!provider) {
    const { entries } = await input.client.getProvidersSnapshot();
    provider = pickReadyProvider(entries);
  }
  if (!provider) throw new NoReadyProviderError();
  const modeId = pickBotModeId(provider);
  return await createOrJoin(input.client, {
    provider,
    cwd: bot.directory,
    initialPrompt: input.text,
    systemPrompt: buildBotSystemPrompt(bot.name, bot.directory, "project", {
      specialty: bot.specialty,
    }),
    clientMessageId: input.clientMessageId,
    ...(modeId ? { modeId } : {}),
    ...(bot.model ? { model: bot.model } : {}),
    metadata: buildSpecialistMetadata(bot.id),
  });
}
