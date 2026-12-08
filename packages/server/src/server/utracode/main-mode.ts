import type { AgentOptionToggleControl } from "../agent/agent-sdk-types.js";
import { isBotAgentMetadata } from "../agent/bot-tool-policy.js";
import type { UtracodeLibrary } from "./library.js";
import { resolveTier } from "./opt-in.js";

/**
 * How a UtraCode Main works, chosen with the UtraCode button on its composer (docs/utracode.md#main-mode).
 * - `flexible`: small work the Main does itself.
 * - `workflow-first`: every repo task goes through a workflow, small ones too.
 */
export const UTRACODE_MAIN_MODES = ["flexible", "workflow-first"] as const;
export type UtracodeMainMode = (typeof UTRACODE_MAIN_MODES)[number];

/** The user's choice for one agent. Reserved `paseo.*`, so no agent can write it. */
export const UTRACODE_MODE_LABEL = "paseo.utracode.mode";
/** A workspace's starting mode for its Mains, over the host's `mainMode`. */
export const UTRACODE_MODE_WORKSPACE_METADATA_KEY = "utracodeMainMode";
/** The button's option key. The daemon owns it: it never reaches the provider. */
export const UTRACODE_MODE_OPTION_KEY = "utracode_workflow_first";

export const UTRACODE_MODE_CONTROL: AgentOptionToggleControl = {
  type: "toggle",
  key: UTRACODE_MODE_OPTION_KEY,
  label: "UtraCode",
  description: "Prefer workflows: every repo task goes through a workflow, small ones too",
  tooltip: "Toggle UtraCode workflow-first",
  icon: "workflow",
};

export function parseUtracodeMainMode(value: unknown): UtracodeMainMode | undefined {
  return UTRACODE_MAIN_MODES.find((mode) => mode === value);
}

export function utracodeModeOptionValue(mode: UtracodeMainMode): boolean {
  return mode === "workflow-first";
}

/** The agent's own choice, then the workspace's, then the host's. */
export function resolveUtracodeMainMode(input: {
  labels: Readonly<Record<string, string>> | undefined;
  workspaceMetadata: Readonly<Record<string, unknown>> | undefined;
  hostDefault: UtracodeMainMode;
}): UtracodeMainMode {
  return (
    parseUtracodeMainMode(input.labels?.[UTRACODE_MODE_LABEL]) ??
    parseUtracodeMainMode(input.workspaceMetadata?.[UTRACODE_MODE_WORKSPACE_METADATA_KEY]) ??
    input.hostDefault
  );
}

/** Splits the button's key out of an options patch or create options. */
export function takeUtracodeModeOption<T extends Record<string, unknown>>(
  options: T,
): { rest: Omit<T, typeof UTRACODE_MODE_OPTION_KEY>; value: unknown; present: boolean } {
  const { [UTRACODE_MODE_OPTION_KEY]: value, ...rest } = options;
  return { rest, value, present: UTRACODE_MODE_OPTION_KEY in options };
}

export interface UtracodeMainModeTarget {
  labels: Readonly<Record<string, string>> | undefined;
  metadata?: Readonly<Record<string, unknown>>;
  /** An agent is matched by the workspace it belongs to. */
  workspaceId?: string | null;
  /** A draft has no workspace yet; it is matched by its directory. */
  cwd?: string;
}

export type UtracodeMainModeResolver = (
  target: UtracodeMainModeTarget,
) => Promise<UtracodeMainMode | null>;

/**
 * The mode of an agent that gets the UtraCode button, or null when it gets none: a Worker, the Bot,
 * an agent outside a workspace, or a workspace where UtraCode is off.
 */
export function createUtracodeMainModeResolver(deps: {
  library: Pick<UtracodeLibrary, "enabledByDefault" | "mainMode">;
  workspaceMetadata: (target: {
    workspaceId?: string | null;
    cwd?: string;
  }) => Promise<{ metadata?: Record<string, unknown> } | null>;
}): UtracodeMainModeResolver {
  return async function resolve(target) {
    if (isBotAgentMetadata(target.metadata)) return null;
    if (!target.workspaceId && !target.cwd) return null;
    const workspace = await deps.workspaceMetadata({
      workspaceId: target.workspaceId,
      cwd: target.cwd,
    });
    if (!workspace) return null;
    const tier = resolveTier({
      labels: target.labels,
      workspaceMetadata: workspace.metadata,
      enabledByDefault: await deps.library.enabledByDefault().catch(() => true),
    });
    if (tier.kind !== "main") return null;
    return resolveUtracodeMainMode({
      labels: target.labels,
      workspaceMetadata: workspace.metadata,
      hostDefault: await deps.library.mainMode().catch(() => "flexible" as const),
    });
  };
}
