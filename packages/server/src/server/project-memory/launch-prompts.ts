import type { Logger } from "pino";
import { isBotAgentMetadata } from "../agent/bot-tool-policy.js";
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
 * memory that fails to load is reported to the agent instead of blocking its launch. The Bot is
 * skipped: it keeps its own memory in ~/alp-bot and its hidden workspace is not a user project.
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
    if (isBotAgentMetadata(input.metadata)) return null;
    const location = await resolveProjectMemoryLocation({
      workspaceId: input.workspaceId,
      labels: input.labels,
      enabledByDefault: await deps.enabledByDefault().catch(() => true),
      workspaces: deps.workspaces,
      projects: deps.projects,
    });
    if (!location) return null;
    try {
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
