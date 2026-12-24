import type { Logger } from "pino";
import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import { botIdOf, isBotAgentMetadata, usesBotProjectMemory } from "../agent/bot-tool-policy.js";
import { migrateLegacyBotMemory } from "./bot-migration.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import {
  buildProjectMemoryPrompt,
  readProjectMemorySnapshot,
  resolveProjectMemoryLocation,
} from "./project-memory.js";

export interface LaunchPromptInput {
  labels: Readonly<Record<string, string>> | undefined;
  workspaceId: string | null | undefined;
  purpose: string;
  metadata?: Record<string, unknown>;
}

export interface LaunchPromptContribution {
  prompts: string[];
  supersedes: readonly string[];
}

export type LaunchPromptSource = (
  input: LaunchPromptInput,
) => Promise<LaunchPromptContribution | null>;

/** Runs every source in order and concatenates what they contribute. */
export function combineLaunchPrompts(sources: readonly LaunchPromptSource[]): LaunchPromptSource {
  return async function launchPrompts(input) {
    const prompts: string[] = [];
    const supersedes: string[] = [];
    for (const source of sources) {
      const contribution = await source(input);
      if (!contribution) continue;
      prompts.push(...contribution.prompts);
      supersedes.push(...contribution.supersedes);
    }
    return prompts.length > 0 || supersedes.length > 0 ? { prompts, supersedes } : null;
  };
}

/**
 * Appends the project memory index to every interactive agent opened in a project workspace. A
 * memory that fails to load is reported to the agent instead of blocking its launch. The Bot's
 * directory counts as a project: its memory is `.alp/memory` there, always on, and its old
 * root-level memory is moved in on first launch. A Bot from an older app (no layout tag) keeps the
 * old layout and gets nothing here.
 */
export function createProjectMemoryLaunchPrompts(deps: {
  workspaces: Pick<WorkspaceRegistry, "get">;
  projects: Pick<ProjectRegistry, "get">;
  /** UtraCode's host default; memory follows the same opt-in. */
  enabledByDefault: () => Promise<boolean>;
  logger: Logger;
}): LaunchPromptSource {
  return async function projectMemoryLaunchPrompts(input) {
    if (input.purpose !== "interactive" || !input.workspaceId) return null;
    const isBot = isBotAgentMetadata(input.metadata);
    if (isBot && !usesBotProjectMemory(input.metadata)) return null;
    const location = await resolveProjectMemoryLocation({
      workspaceId: input.workspaceId,
      labels: input.labels,
      enabledByDefault: await deps.enabledByDefault().catch(() => true),
      workspaces: deps.workspaces,
      projects: deps.projects,
      alwaysOn: isBot,
    });
    if (!location) return null;
    try {
      // Only the default Bot has an older layout to move; a specialist starts in `.alp/memory`.
      if (isBot && botIdOf(input.metadata) === DEFAULT_BOT_ID)
        await migrateLegacyBotMemory(location);
      const snapshot = await readProjectMemorySnapshot(location);
      return { prompts: [buildProjectMemoryPrompt(location, snapshot)], supersedes: [] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.logger.warn({ err: error, dir: location.dir }, "Failed to load project memory");
      return {
        prompts: [
          `# Project memory\n\nProject memory in ${location.dir} could not be loaded: ${message}`,
        ],
        supersedes: [],
      };
    }
  };
}
