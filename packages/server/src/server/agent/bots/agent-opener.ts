import { promises as fs } from "node:fs";

import type { JsonValue, ProviderSnapshotEntry } from "@alp/protocol/agent-types";
import {
  buildBotMetadata,
  buildBotSystemPrompt,
  buildSpecialistMetadata,
  pickBotModeId,
  pickReadyProvider,
} from "@alp/protocol/bot-agent-launch";
import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import type { BotMemoryProfile } from "@alp/protocol/bot-identity";
import { BOT_QUEUE_BLOCKED } from "@alp/protocol/bot-tasks";
import type { Logger } from "pino";

import type { BotAgentGate } from "./agent-gate.js";
import type { BotRecord } from "./registry.js";

/** What the daemon creates for a Bot: the fields the app's create request carries. */
export interface BotAgentCreation {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
  cwd: string;
  modeId?: string;
  systemPrompt: string;
  metadata: Record<string, JsonValue>;
  /**
   * False once the Bot has been removed. The creation checks it before it registers anything and
   * after, and takes back what it made (agent, workspace) if the Bot is gone.
   */
  stillWanted: () => Promise<boolean>;
}

/** Thrown by a creation that found the Bot removed and took back what it had made. */
export class BotRemovedWhileOpeningError extends Error {
  constructor(botId: string) {
    super(`Bot "${botId}" was removed while its agent was being made`);
    this.name = "BotRemovedWhileOpeningError";
  }
}

export type BotAgentOpening =
  | { kind: "ready"; agentId: string; created: boolean }
  | { kind: "blocked"; reason: string; detail?: string };

export interface BotAgentOpenerDependencies {
  gate: BotAgentGate;
  registry: { get(botId: string): Promise<BotRecord | null> };
  readIdentity: (directory: string) => Promise<BotMemoryProfile>;
  /** The provider catalog as `get_providers_snapshot` gives it to an app that names no directory. */
  listProviders: () => Promise<readonly ProviderSnapshotEntry[]>;
  findAgent: (botId: string) => Promise<string | null>;
  /** Creates the agent in the Bot's directory, registering its workspace as a client's create does. */
  createAgent: (creation: BotAgentCreation) => Promise<{ agentId: string }>;
  /** Archives an agent the Bot no longer has a right to (its profile was removed while it opened). */
  archiveAgent: (agentId: string) => Promise<unknown>;
  ensureDirectory?: (directory: string) => Promise<void>;
  logger: Logger;
}

const blocked = (reason: string, detail?: string): BotAgentOpening => ({
  kind: "blocked",
  reason,
  ...(detail ? { detail } : {}),
});

/**
 * Opens the agent of a Bot that has work and none running, as the app does when the user writes
 * the first message: the Bot's own directory, the system prompt and the metadata from
 * `bot-agent-launch.ts`, the provider and model of its profile (else the first ready provider), and
 * the session mode the app starts it in. It makes the agent and sends nothing: the dispatcher hands
 * the task over through the agent's message queue as for any Bot.
 *
 * It runs in the Bot's lock and looks for the agent again inside it, so a create the app made
 * a moment earlier is found and never doubled.
 */
export class BotAgentOpener {
  constructor(private readonly deps: BotAgentOpenerDependencies) {}

  open(botId: string): Promise<BotAgentOpening> {
    return this.deps.gate.exclusive(botId, () => this.openLocked(botId));
  }

  private async openLocked(botId: string): Promise<BotAgentOpening> {
    const { deps } = this;
    const existing = await deps.findAgent(botId);
    if (existing !== null) return { kind: "ready", agentId: existing, created: false };

    const record = await deps.registry.get(botId);
    if (!record) return blocked(BOT_QUEUE_BLOCKED.noAgent);
    const isDefault = botId === DEFAULT_BOT_ID;
    const identity = await deps.readIdentity(record.directory);
    // The app's Bot screen shows the naming conversation, not the chat, until the default Bot has
    // a name and an icon decision. An agent opened now would work out of sight and the user's
    // first message there would try to make a second one.
    if (isDefault && (identity.name === null || !identity.iconDecided)) {
      return blocked(BOT_QUEUE_BLOCKED.notSetUp);
    }

    const entries = await deps.listProviders();
    const provider = chooseProvider(record, entries);
    if (typeof provider !== "string") return provider;

    await (deps.ensureDirectory ?? ensureDirectory)(record.directory);
    const modeId = pickBotModeId(provider);
    const thinkingOptionId = savedThinking(record, provider, entries);
    const stillWanted = async () => (await deps.registry.get(botId)) !== null;
    let created: { agentId: string };
    try {
      created = await deps.createAgent({
        provider,
        cwd: record.directory,
        systemPrompt: buildBotSystemPrompt(
          identity.name,
          record.directory,
          "project",
          isDefault ? undefined : { specialty: record.specialty },
        ),
        ...(modeId ? { modeId } : {}),
        ...(record.model ? { model: record.model } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
        metadata: isDefault ? buildBotMetadata("project") : buildSpecialistMetadata(botId),
        stillWanted,
      });
    } catch (error) {
      // Removed while it opened: the creation took back what it made, and there is nothing to retry.
      if (error instanceof BotRemovedWhileOpeningError || !(await stillWanted())) {
        return blocked(BOT_QUEUE_BLOCKED.noAgent);
      }
      throw error;
    }
    // The Bot may have been removed while the agent was being made: removal archives the agents it
    // sees, and this one did not exist yet.
    if (!(await deps.registry.get(botId))) {
      await deps.archiveAgent(created.agentId).catch((error: unknown) => {
        deps.logger.warn({ err: error, botId }, "could not archive the agent of a removed Bot");
      });
      return blocked(BOT_QUEUE_BLOCKED.noAgent);
    }
    deps.logger.info({ botId, agentId: created.agentId, provider }, "opened a Bot's agent");
    return { kind: "ready", agentId: created.agentId, created: true };
  }
}

/**
 * The provider the Bot starts on: the profile's, which must be ready and offer the profile's model,
 * else the first the host reports ready. A string is the provider; an object says why there is none.
 */
function chooseProvider(
  record: BotRecord,
  entries: readonly ProviderSnapshotEntry[],
): string | BotAgentOpening {
  const provider = record.provider ?? pickReadyProvider(entries);
  if (provider === null) {
    // Providers still loading may turn out ready: that is an opening in progress, not a verdict.
    const loading = entries.find((entry) => entry.enabled && entry.status === "loading");
    if (loading) return blocked(BOT_QUEUE_BLOCKED.opening, `${loading.provider} is loading`);
    return blocked(BOT_QUEUE_BLOCKED.noReadyProvider);
  }
  // The app picks after the catalog has loaded. A provider listed before the first ready one that
  // is still loading may turn out ready, so the choice waits for it instead of going to whichever
  // provider answered first.
  if (!record.provider) {
    const firstReady = entries.findIndex((entry) => entry.provider === provider);
    const loading = entries
      .slice(0, firstReady)
      .find((entry) => entry.enabled && entry.status === "loading");
    if (loading) return blocked(BOT_QUEUE_BLOCKED.opening, `${loading.provider} is loading`);
  }
  const entry = entries.find((candidate) => candidate.provider === provider);
  if (entry?.enabled && entry.status === "loading") {
    return blocked(BOT_QUEUE_BLOCKED.opening, `${provider} is loading`);
  }
  if (!entry || !entry.enabled || entry.status !== "ready") {
    return blocked(BOT_QUEUE_BLOCKED.providerNotReady, entry?.error ?? provider);
  }
  if (record.model && entry.models?.length && !entry.models.some((m) => m.id === record.model)) {
    return blocked(BOT_QUEUE_BLOCKED.modelNotFound, record.model);
  }
  return provider;
}

/** The default Bot's directory is not made until its first agent; the others are made with the Bot. */
async function ensureDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
}

/**
 * The thinking level the profile saved, when the model still offers it. One it no longer offers is
 * left out, so the agent opens on the model's default as a new chat does.
 */
function savedThinking(
  record: BotRecord,
  provider: string,
  entries: readonly ProviderSnapshotEntry[],
): string | undefined {
  const level = record.thinkingOptionId;
  if (!level || !record.model) return undefined;
  const entry = entries.find((candidate) => candidate.provider === provider);
  const model = entry?.models?.find((candidate) => candidate.id === record.model);
  return model?.thinkingOptions?.some((option) => option.id === level) ? level : undefined;
}
