import type { Logger } from "pino";
import { isBotAgentMetadata } from "../agent/bot-tool-policy.js";
import { resolveUtracodeMainMode } from "./main-mode.js";
import { resolveTier } from "./opt-in.js";
import { MAIN_INSTRUCTIONS, mainModeInstructions } from "./prompts.js";
import type { UtracodeLibrary } from "./library.js";
import { buildSkillsPrompt, markCommandConflicts } from "./skills.js";

/** The providers UtraCode can start Workers on. */
export const UTRACODE_PROVIDER_IDS = ["claude", "codex"] as const;

/**
 * Prompts of the old plugin that the native ones replace. A session the plugin also opened must not
 * carry both, so the daemon drops plugin prompts that start with one of these.
 */
export const SUPERSEDED_PLUGIN_PROMPT_PREFIXES: readonly string[] = [
  "Bạn là Main, điều phối công việc của UtraCode",
  "Bạn là Worker tầng ",
  "Provider đang tạm tắt:",
];

export function disabledProvidersNotice(disabled: readonly string[]): string | undefined {
  if (!disabled.length) return undefined;
  const enabled = UTRACODE_PROVIDER_IDS.filter((id) => !disabled.includes(id));
  return `Provider đang tạm tắt: ${disabled.join(", ")}. Chỉ dùng ${enabled.join(", ")}; không truyền provider hoặc model của provider tắt (sẽ báo lỗi), và để agent có mặc định tự chuyển provider.`;
}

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

/**
 * What a native session open appends to the system prompt: the Main instructions and the mode of its
 * UtraCode button for an opted-in Main, and the disabled-provider notice for every UtraCode tier.
 * Workers carry their tier text in the system prompt `create_worker` built, so it is not repeated
 * here. The Bot has no button and keeps the flexible mode.
 */
export function createUtracodeLaunchPrompts(deps: {
  library: Pick<UtracodeLibrary, "disabledProviders" | "enabledByDefault" | "mainMode">;
  workspaceMetadata: (workspaceId: string) => Promise<Record<string, unknown> | undefined>;
}) {
  return async function launchPrompts(
    input: LaunchPromptInput,
  ): Promise<LaunchPromptContribution | null> {
    if (input.purpose !== "interactive") return null;
    const metadata = input.workspaceId
      ? await deps.workspaceMetadata(input.workspaceId)
      : undefined;
    const tier = resolveTier({
      labels: input.labels,
      workspaceMetadata: metadata,
      enabledByDefault: await deps.library.enabledByDefault().catch(() => true),
    });
    if (tier.kind === "off") return null;
    const notice = disabledProvidersNotice(await deps.library.disabledProviders().catch(() => []));
    const main =
      tier.kind === "main" && input.workspaceId
        ? `${MAIN_INSTRUCTIONS}\n\n${mainModeInstructions(
            isBotAgentMetadata(input.metadata)
              ? "flexible"
              : resolveUtracodeMainMode({
                  labels: input.labels,
                  workspaceMetadata: metadata,
                  hostDefault: await deps.library.mainMode().catch(() => "flexible" as const),
                }),
          )}`
        : undefined;
    const prompts = [...(main ? [main] : []), ...(notice ? [notice] : [])];
    return { prompts, supersedes: SUPERSEDED_PLUGIN_PROMPT_PREFIXES };
  };
}

/**
 * Lists the skills an interactive agent can use: names and descriptions, never bodies, like project
 * memory. Skills follow the UtraCode opt-in and are read again on every launch and resume. The Bot
 * gets the skills of its own directory and the host's, like any project.
 */
export function createSkillsLaunchPrompts(deps: {
  library: Pick<UtracodeLibrary, "enabledByDefault" | "listSkills" | "listCommands">;
  workspace: (
    workspaceId: string,
  ) => Promise<{ cwd: string; metadata?: Record<string, unknown> } | null | undefined>;
  logger: Logger;
}) {
  return async function skillsLaunchPrompts(
    input: LaunchPromptInput,
  ): Promise<LaunchPromptContribution | null> {
    if (input.purpose !== "interactive" || !input.workspaceId) return null;
    const workspace = await deps.workspace(input.workspaceId);
    if (!workspace) return null;
    const tier = resolveTier({
      labels: input.labels,
      workspaceMetadata: workspace.metadata,
      enabledByDefault: await deps.library.enabledByDefault().catch(() => true),
    });
    if (tier.kind === "off") return null;
    try {
      const skills = markCommandConflicts(
        await deps.library.listSkills(workspace.cwd),
        await deps.library.listCommands(workspace.cwd),
      );
      const prompt = buildSkillsPrompt(skills);
      return prompt ? { prompts: [prompt], supersedes: [] } : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.logger.warn({ err: error, cwd: workspace.cwd }, "Failed to load skills");
      return {
        prompts: [`# Skills\n\nThe skills could not be loaded: ${message}`],
        supersedes: [],
      };
    }
  };
}
