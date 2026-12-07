import { resolveTier } from "./opt-in.js";
import { MAIN_INSTRUCTIONS } from "./prompts.js";
import type { UtracodeLibrary } from "./library.js";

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
}

export interface LaunchPromptContribution {
  prompts: string[];
  supersedes: readonly string[];
}

/**
 * What a native session open appends to the system prompt: the Main instructions for an opted-in Main,
 * and the disabled-provider notice for every UtraCode tier. Workers carry their tier text in the
 * system prompt `create_worker` built, so it is not repeated here.
 */
export function createUtracodeLaunchPrompts(deps: {
  library: Pick<UtracodeLibrary, "disabledProviders" | "enabledByDefault">;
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
    const prompts = [
      ...(tier.kind === "main" && input.workspaceId ? [MAIN_INSTRUCTIONS] : []),
      ...(notice ? [notice] : []),
    ];
    return { prompts, supersedes: SUPERSEDED_PLUGIN_PROMPT_PREFIXES };
  };
}
