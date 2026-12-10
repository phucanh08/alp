/**
 * UtraCode is opt-in. An agent takes part when its session or its workspace chose it:
 * - session: label `paseo.utracode=main` (set by the user at creation; agents cannot write `paseo.*`)
 * - workspace: workspace metadata `utracode: true` (on) or `utracode: false` (off); without the key
 *   the workspace inherits the host default (`enabledByDefault` in the host settings, ON unless set)
 * Workers created by `create_worker` carry a depth label and stay in the tier hierarchy.
 */
export const UTRACODE_LABEL = "paseo.utracode";
export const UTRACODE_DEPTH_LABEL = "paseo.utracode.depth";
export const UTRACODE_NO_SUB_WORKERS_LABEL = "paseo.utracode.no-sub-workers";
/** Marks the WorkFlow Maker agent. */
export const UTRACODE_MAKER_LABEL = "paseo.utracode.maker";
/** Run that created a workflow agent. */
export const UTRACODE_RUN_LABEL = "paseo.utracode.run";
export const UTRACODE_WORKSPACE_METADATA_KEY = "utracode";
export const MAX_WORKER_DEPTH = 3;

export type UtracodeTier =
  | { kind: "off" }
  | { kind: "main" }
  | { kind: "worker"; depth: number; canDelegate: boolean };

export interface TierInput {
  labels: Readonly<Record<string, string>> | undefined;
  workspaceMetadata: Readonly<Record<string, unknown>> | undefined;
  /** The host default for workspaces that carry no explicit `utracode` flag. */
  enabledByDefault: boolean;
}

/** `true` or `false` is an explicit workspace choice; anything else inherits the host default. */
export function workspaceOptIn(
  workspaceMetadata: Readonly<Record<string, unknown>> | undefined,
): boolean | undefined {
  const value = workspaceMetadata?.[UTRACODE_WORKSPACE_METADATA_KEY];
  return typeof value === "boolean" ? value : undefined;
}

/** Whether the daemon recorded this agent as a Worker, the WorkFlow Maker or a workflow agent. */
export function isUtracodeWorker(labels: Readonly<Record<string, string>> | undefined): boolean {
  return (
    resolveTier({ labels, workspaceMetadata: undefined, enabledByDefault: false }).kind === "worker"
  );
}

export function resolveTier({
  labels,
  workspaceMetadata,
  enabledByDefault,
}: TierInput): UtracodeTier {
  const depthLabel = labels?.[UTRACODE_DEPTH_LABEL];
  if (depthLabel !== undefined) {
    const depth = Number(depthLabel);
    if (Number.isInteger(depth) && depth >= 1) {
      const noSubWorkers = labels?.[UTRACODE_NO_SUB_WORKERS_LABEL] === "true";
      return { kind: "worker", depth, canDelegate: depth < MAX_WORKER_DEPTH && !noSubWorkers };
    }
  }
  // The session label is the user's own choice for this agent, so it outranks a workspace `false`.
  if (labels?.[UTRACODE_LABEL] === "main") return { kind: "main" };
  return (workspaceOptIn(workspaceMetadata) ?? enabledByDefault)
    ? { kind: "main" }
    : { kind: "off" };
}
