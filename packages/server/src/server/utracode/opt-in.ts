/**
 * UtraCode is opt-in. An agent takes part when its session or its workspace chose it:
 * - session: label `paseo.utracode=main` (set by the user at creation; agents cannot write `paseo.*`)
 * - workspace: workspace metadata `utracode: true`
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
}

export function resolveTier({ labels, workspaceMetadata }: TierInput): UtracodeTier {
  const depthLabel = labels?.[UTRACODE_DEPTH_LABEL];
  if (depthLabel !== undefined) {
    const depth = Number(depthLabel);
    if (Number.isInteger(depth) && depth >= 1) {
      const noSubWorkers = labels?.[UTRACODE_NO_SUB_WORKERS_LABEL] === "true";
      return { kind: "worker", depth, canDelegate: depth < MAX_WORKER_DEPTH && !noSubWorkers };
    }
  }
  if (
    labels?.[UTRACODE_LABEL] === "main" ||
    workspaceMetadata?.[UTRACODE_WORKSPACE_METADATA_KEY] === true
  ) {
    return { kind: "main" };
  }
  return { kind: "off" };
}
