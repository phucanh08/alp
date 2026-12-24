import { AgentCreateError } from "@alp/client";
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
 * moment is refused with `bot_agent_exists`; the error names the agent that won.
 */
export function existingBotAgentId(error: unknown): string | null {
  if (!(error instanceof AgentCreateError) || error.code !== "bot_agent_exists") return null;
  return error.agentId ?? null;
}

/**
 * What the user chose in the first message's controls. The agent the message opens is made on it;
 * an agent the daemon opened first keeps the settings the daemon gave it (it is mid-task, and a
 * model changed under a running turn is not what the user asked for), and the choice stays in the
 * Bot's profile for the next one.
 */
export interface BotStartChoice {
  provider: string;
  model: string | null;
  thinkingOptionId: string | null;
  /** The mode picked for this message; null starts in the Bot's own (`pickBotModeId`). */
  modeId: string | null;
  providerOptions: Record<string, unknown>;
}

/** What the message carries besides its words. */
export interface BotStartMedia {
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: BotAgentCreateOptions["attachments"];
}

type BotAgentCreateOptions = Parameters<BotAgentClient["createAgent"]>[0];

/** The create options the user's choice and media add to the Bot's own. */
function chosenOptions(
  provider: string,
  choice: BotStartChoice | undefined,
  media: BotStartMedia | undefined,
): Partial<BotAgentCreateOptions> {
  const modeId = choice?.modeId || pickBotModeId(provider);
  return {
    ...(modeId ? { modeId } : {}),
    ...(choice?.model ? { model: choice.model } : {}),
    ...(choice?.thinkingOptionId ? { thinkingOptionId: choice.thinkingOptionId } : {}),
    ...(choice && Object.keys(choice.providerOptions).length > 0
      ? { providerOptions: choice.providerOptions }
      : {}),
    ...(media?.images?.length ? { images: media.images } : {}),
    ...(media?.attachments?.length ? { attachments: media.attachments } : {}),
  };
}

/**
 * Creates the Bot's agent with the user's first message, or, when the daemon got there first,
 * sends that message to the agent it made. The create's `clientMessageId` is the message id on
 * both paths, so the text reaches the Bot once. Any other failure is the caller's.
 */
async function createOrJoin(
  client: BotAgentClient,
  options: BotAgentCreateOptions,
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
      ...(options.images?.length ? { images: options.images } : {}),
      ...(options.attachments?.length ? { attachments: options.attachments } : {}),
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
    thinkingOptionId?: string;
    providerOptions?: Record<string, unknown>;
    images?: Array<{ data: string; mimeType: string }>;
    attachments?: Array<Record<string, unknown>>;
    metadata: Record<string, ReturnType<typeof buildBotMetadata>[string]>;
  }): Promise<AgentSnapshotPayload>;
  /** Used only to hand the message to an agent the daemon opened first (`bot_agent_exists`). */
  sendAgentMessage(
    agentId: string,
    text: string,
    options?: {
      messageId?: string;
      activeTurnBehavior?: "queue";
      images?: Array<{ data: string; mimeType: string }>;
      attachments?: Array<Record<string, unknown>>;
    },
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
  choice?: BotStartChoice;
  media?: BotStartMedia;
}): Promise<{ id: string }> {
  const provider =
    input.choice?.provider ??
    pickReadyProvider((await input.client.getProvidersSnapshot()).entries);
  if (!provider) throw new NoReadyProviderError();
  const cwd = await ensureBotDirectory(input);
  return await createOrJoin(input.client, {
    provider,
    cwd,
    initialPrompt: input.text,
    systemPrompt: buildBotSystemPrompt(input.name, cwd, input.memoryLayout),
    clientMessageId: input.clientMessageId,
    ...chosenOptions(provider, input.choice, input.media),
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
  choice?: BotStartChoice;
  media?: BotStartMedia;
}): Promise<{ id: string }> {
  const { bot } = input;
  let provider: string | null = input.choice?.provider ?? bot.provider;
  if (!provider) {
    const { entries } = await input.client.getProvidersSnapshot();
    provider = pickReadyProvider(entries);
  }
  if (!provider) throw new NoReadyProviderError();
  // With no choice the profile's model applies; with one, the choice is all the user asked for.
  const chosen = input.choice
    ? chosenOptions(provider, input.choice, input.media)
    : {
        ...chosenOptions(provider, undefined, input.media),
        ...(bot.model && bot.provider ? { model: bot.model } : {}),
      };
  return await createOrJoin(input.client, {
    provider,
    cwd: bot.directory,
    initialPrompt: input.text,
    systemPrompt: buildBotSystemPrompt(bot.name, bot.directory, "project", {
      specialty: bot.specialty,
    }),
    clientMessageId: input.clientMessageId,
    ...chosen,
    metadata: buildSpecialistMetadata(bot.id),
  });
}
