import { randomUUID } from "node:crypto";
import type { AgentDefinition } from "../definitions.js";
import type { UtracodeLibrary } from "../library.js";
import type { UtracodeTier } from "../opt-in.js";
import type { WorkflowHost } from "./host.js";
import { registerRun, runWorkflow, splitsPair } from "./runner.js";
import {
  markInterruptedRuns,
  pruneRuns,
  readResult,
  readRun,
  readSteps,
  type RunStep,
} from "./run-store.js";
import { loadWorkflow } from "./source.js";

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_ARGS_BYTES = 128 * 1024;
const MAX_PAGE_LENGTH = 32 * 1024;

export class WorkflowToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowToolError";
  }
}

export interface RunWorkflowInput {
  caller: { id: string; cwd: string; workspaceId: string | undefined; tier: UtracodeTier };
  name?: string;
  scriptPath?: string;
  args?: unknown;
  resumeFromRunId?: string;
  budget?: { maxTokens?: number };
}

export interface RunWorkflowAccepted {
  runId: string;
  workflow: string;
}

export interface ReadResultInput {
  workspaceId: string | undefined;
  runId: string;
  offset: number;
  limit: number;
}

interface ActiveRun {
  callerId: string;
  workspaceId: string;
  controller: AbortController;
  done: Promise<void>;
  abortReason?: string;
}

/** Only Main and tier 1 Workers run workflows; the agents a workflow starts cannot start more. */
export function canRunWorkflow(tier: UtracodeTier): boolean {
  return tier.kind === "main" || (tier.kind === "worker" && tier.depth === 1);
}

export function createWorkflowService(input: {
  library: UtracodeLibrary;
  host: WorkflowHost;
  /** Aborts every run, for daemon shutdown. */
  signal?: AbortSignal;
  /** Replaces the sandbox runner in tests. */
  run?: typeof runWorkflow;
}) {
  const { library, host } = input;
  const execute = input.run ?? runWorkflow;
  const daemonSignal = input.signal ?? new AbortController().signal;
  const active = new Map<string, ActiveRun>();
  let ready: Promise<void> | undefined;

  // A run left `running` by a previous daemon is dead; prune old runs. Once, before the first run.
  function whenReady(): Promise<void> {
    ready ??= library
      .hostRoot()
      .then(async (dataDir) => {
        await markInterruptedRuns(dataDir);
        await pruneRuns(dataDir);
        return undefined;
      })
      .catch((error: unknown) => {
        console.error("[UtraCode] Could not clean up workflow runs at startup.", error);
      });
    return ready;
  }

  async function workerRole(cwd: string): Promise<AgentDefinition> {
    const role = (await library.resolveAgent("worker", cwd))?.definition;
    if (!role) throw new WorkflowToolError("The bundled worker role is missing.");
    return role;
  }

  async function assertMayResume(
    source: { callerId: string; workspaceId: string },
    caller: RunWorkflowInput["caller"],
    workspaceId: string,
  ) {
    if (source.workspaceId !== workspaceId) {
      throw new WorkflowToolError("Không tìm thấy run trong workspace hiện tại.");
    }
    let ancestor: string | undefined = source.callerId;
    const seen = new Set<string>();
    while (ancestor && ancestor !== caller.id && !seen.has(ancestor)) {
      seen.add(ancestor);
      const lineage = await host.lineage(ancestor);
      ancestor = lineage?.workspaceId === workspaceId ? lineage.parentId : undefined;
    }
    if (ancestor !== caller.id) {
      throw new WorkflowToolError("Chỉ người tạo run hoặc tổ tiên của họ được resume.");
    }
  }

  async function run(request: RunWorkflowInput): Promise<RunWorkflowAccepted> {
    const { caller } = request;
    if (!canRunWorkflow(caller.tier)) {
      throw new WorkflowToolError("Chỉ Main và Worker tầng 1 được chạy workflow.");
    }
    if (!caller.workspaceId) throw new WorkflowToolError("Cần có workspace để chạy workflow.");
    if (Boolean(request.name) === Boolean(request.scriptPath)) {
      throw new WorkflowToolError("Chọn đúng một tham số name hoặc scriptPath.");
    }
    if (request.resumeFromRunId !== undefined && !RUN_ID.test(request.resumeFromRunId)) {
      throw new WorkflowToolError("resumeFromRunId không hợp lệ.");
    }
    const workspaceId = caller.workspaceId;
    if (
      request.args !== undefined &&
      Buffer.byteLength(JSON.stringify(request.args)) > MAX_ARGS_BYTES
    ) {
      throw new WorkflowToolError("args vượt giới hạn 128 KiB.");
    }
    const dataDir = await library.hostRoot();
    const workflow = await loadWorkflow(
      caller.cwd,
      { name: request.name, scriptPath: request.scriptPath },
      library.customScript,
    ).catch((error: unknown) => {
      throw new WorkflowToolError(`Không nạp được workflow. ${String(error)}`);
    });
    await whenReady();
    if (daemonSignal.aborted) throw new WorkflowToolError("Yêu cầu đã bị hủy.");

    const runId = randomUUID();
    let cache: Map<string, RunStep> | undefined;
    let supersededCaller: string | undefined;
    const resumeId = request.resumeFromRunId;
    if (resumeId) {
      const live = active.get(resumeId);
      const source = live ?? (await readRun(resumeId, dataDir));
      if (!source) throw new WorkflowToolError("Không tìm thấy run trong workspace hiện tại.");
      await assertMayResume(source, caller, workspaceId);
      if (live) {
        live.abortReason = `Bị huỷ để resume bởi run ${runId}.`;
        live.controller.abort();
        await live.done;
        if (live.callerId !== caller.id) supersededCaller = live.callerId;
      } else if ("status" in source && source.status === "running") {
        throw new WorkflowToolError("Không xác nhận được run cũ đã dừng.");
      }
      cache = new Map((await readSteps(resumeId, dataDir)).map((step) => [step.key, step]));
    }
    if (daemonSignal.aborted) throw new WorkflowToolError("Yêu cầu đã bị hủy.");

    // Storage errors (creating the directory, pruning) go back to the calling agent.
    await registerRun({ runId, callerId: caller.id, workspaceId, workflow, dataDir });
    if (supersededCaller && resumeId) {
      await host
        .notify({
          recipientId: supersededCaller,
          sourceAgentId: caller.id,
          text: `Run ${resumeId} bị huỷ để resume bởi run ${runId}.`,
        })
        .catch((error: unknown) => {
          console.error(
            `[UtraCode] Could not tell agent ${supersededCaller} its run was superseded.`,
            error,
          );
        });
    }

    const controller = new AbortController();
    const entry: { abortReason?: string } = {};
    const onDaemonStop = () => controller.abort();
    daemonSignal.addEventListener("abort", onDaemonStop, { once: true });
    const lineage = caller.tier.kind === "worker" ? await host.lineage(caller.id) : undefined;
    const role = await workerRole(caller.cwd);
    const done = new Promise<void>((start) => setImmediate(start))
      .then(() =>
        execute({
          host,
          dataDir,
          callerId: caller.id,
          workspaceId,
          runId,
          runRegistered: true,
          workflow,
          args: request.args,
          permissionParentId: lineage?.parentId,
          maxTokens: request.budget?.maxTokens,
          cache,
          signal: controller.signal,
          abortReason: () => entry.abortReason,
          resolveAgent: async (id) => (await library.resolveAgent(id, caller.cwd))?.definition,
          workerRole: role,
          listReferences: async (id) => (await library.references(id, caller.cwd))?.files ?? [],
          disabledProviders: () => library.disabledProviders(),
        }),
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error(`[UtraCode] Could not deliver the workflow result (run ${runId}).`, error);
      })
      .finally(() => {
        active.delete(runId);
        daemonSignal.removeEventListener("abort", onDaemonStop);
      });
    active.set(runId, Object.assign(entry, { workspaceId, callerId: caller.id, controller, done }));
    return { runId, workflow: workflow.meta.name };
  }

  async function readWorkflowResult(request: ReadResultInput) {
    if (!request.workspaceId)
      throw new WorkflowToolError("Cần có workspace để đọc kết quả workflow.");
    if (!RUN_ID.test(request.runId)) throw new WorkflowToolError("runId không hợp lệ.");
    await whenReady();
    const dataDir = await library.hostRoot();
    const meta = await readRun(request.runId, dataDir);
    if (!meta || meta.workspaceId !== request.workspaceId) {
      throw new WorkflowToolError("Không tìm thấy run trong workspace hiện tại.");
    }
    const result = meta.status === "done" ? await readResult(request.runId, dataDir) : undefined;
    if (!result) throw new WorkflowToolError("Run chưa có kết quả.");
    const json = JSON.stringify(result.value);
    let offset = request.offset;
    if (splitsPair(json, offset)) --offset;
    let end = Math.min(json.length, offset + request.limit);
    if (splitsPair(json, end)) end += end === offset + 1 ? 1 : -1;
    const chunk = json.slice(offset, end);
    return {
      runId: request.runId,
      offset,
      nextOffset: end < json.length ? end : null,
      totalLength: json.length,
      chunk,
    };
  }

  return { run, readWorkflowResult, whenReady, activeRunIds: () => [...active.keys()] };
}

export type WorkflowService = ReturnType<typeof createWorkflowService>;
export const MAX_RESULT_PAGE_LENGTH = MAX_PAGE_LENGTH;
