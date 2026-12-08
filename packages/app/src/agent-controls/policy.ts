import type { AgentMode } from "@alp/protocol/agent-types";

/** The UtraCode button a UtraCode Main gets from the daemon; on means workflow-first. */
export const UTRACODE_MODE_FEATURE_ID = "utracode_workflow_first";

/**
 * Options the daemon owns per agent rather than per provider. They are never remembered as a
 * provider's last-used value: one Main's choice must not become every new Main's, which would
 * override the workspace and host defaults.
 */
export function isAgentOwnedOption(key: string): boolean {
  return key === UTRACODE_MODE_FEATURE_ID;
}

export function withoutAgentOwnedOptions<T extends Record<string, unknown>>(
  options: T | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options ?? {}).filter(([key]) => !isAgentOwnedOption(key)),
  );
}
export const FAST_MODE_FEATURE_ID = "fast_mode";
export const SPEED_FEATURE_ID = "service_tier";

export function isPlanningAgentMode(mode: Pick<AgentMode, "id" | "colorTier">): boolean {
  return mode.colorTier === "planning" || mode.id === "plan" || mode.id.endsWith("#plan");
}

export function resolveNonPlanningModeId(
  modes: readonly AgentMode[],
  defaultModeId: string | null,
): string | null {
  const defaultMode = modes.find((mode) => mode.id === defaultModeId);
  if (defaultMode && !isPlanningAgentMode(defaultMode)) {
    return defaultMode.id;
  }
  return modes.find((mode) => !isPlanningAgentMode(mode))?.id ?? null;
}
