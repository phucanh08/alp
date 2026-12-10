/* eslint-disable complexity, typescript-eslint/consistent-type-definitions, no-shadow, no-nested-ternary -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { sandboxChildSource } from "../bundled.gen.js";
import { createAgentPool } from "./agent-pool.js";
import type { WorkflowHost } from "./host.js";
import { enabledProviders } from "./model-resolver.js";
import {
  appendStep,
  createRun,
  runResultLimitBytes,
  runsRoot,
  updateRun,
  writeResult,
  type RunRequest,
} from "./run-store.js";
import type { WorkflowScript } from "./source.js";

export const defaultMaxTokens = 2_000_000;
export const runTimeoutMs = 30 * 60_000;
export const sandboxFlags = ["--permission", "--max-old-space-size=64"];
const maxLogs = 16;
const resultPreviewLength = 4_000;

export type RunOptions = {
  host: WorkflowHost;
  // Thư mục dữ liệu của host chứa runs/.
  dataDir: string;
  callerId: string;
  permissionParentId?: string | null;
  workspaceId: string;
  runId: string;
  // Bên gọi đã gọi registerRun (để báo lỗi lưu trữ ngay cho agent) nên runWorkflow không tạo lại.
  runRegistered?: boolean;
  workflow: WorkflowScript;
  args?: unknown;
  maxTokens?: number;
  signal: AbortSignal;
  // Lý do huỷ (vd. bị resume thay thế) được ghi vào run thay cho "Plugin đã dừng.".
  abortReason?: () => string | undefined;
  timeoutMs?: number;
  cache?: Parameters<typeof createAgentPool>[0]["cache"];
  resolveAgent: Parameters<typeof createAgentPool>[0]["resolveAgent"];
  workerRole: Parameters<typeof createAgentPool>[0]["workerRole"];
  listReferences?: Parameters<typeof createAgentPool>[0]["listReferences"];
  roleSkills?: Parameters<typeof createAgentPool>[0]["roleSkills"];
  disabledProviders?: Parameters<typeof createAgentPool>[0]["disabledProviders"];
};

type SandboxOptions = RunOptions & { enabledProviders: string[] };
type Outcome = { value: unknown } | { error: string };

// Quy ước D2: script cần người dùng quyết định thì trả { status: "needs_decision", questions: [...] }.
export function needsDecision(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { status?: unknown }).status === "needs_decision"
  );
}

export function splitsPair(text: string, index: number) {
  const high = text.charCodeAt(index - 1);
  const low = text.charCodeAt(index);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

function clip(text: string, limit: number) {
  return text.length <= limit
    ? text
    : `${text.slice(0, splitsPair(text, limit) ? limit - 1 : limit)}… (đã cắt bớt)`;
}

function executeSandbox(
  options: SandboxOptions,
  signal: AbortSignal,
  getStopMessage: () => string,
  agent: (request: unknown) => Promise<string | object | null>,
  spent: () => number,
  log: (text: string) => void,
  onFailedSteps: (steps: string[], total: number) => void = () => {},
): Promise<Outcome> {
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    let finished = false;
    const chunks: string[] = [];
    let resultBytes = 0;
    const finish = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      if (child) {
        child.once("close", () => resolve(outcome));
        child.kill("SIGKILL");
      } else resolve(outcome);
    };
    const abort = () => finish({ error: getStopMessage() });
    if (signal.aborted) return abort();

    const send = (message: object) => {
      if (finished) return;
      child?.send(message, (error) => {
        if (error) finish({ error: `Lỗi IPC của workflow. ${error.message}` });
      });
    };
    try {
      child = spawn(process.execPath, [...sandboxFlags, "--eval", sandboxChildSource], {
        env: { ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      child.once("error", (error) =>
        finish({ error: `Không chạy được sandbox. ${error.message}` }),
      );
      child.once("exit", (code, exitSignal) =>
        finish({
          error: `Sandbox đã dừng trước khi trả kết quả (mã ${code ?? exitSignal}).`,
        }),
      );
      child.on("message", (message: unknown) => {
        if (finished || !message || typeof message !== "object" || !("op" in message)) return;
        if (message.op === "agent" && "id" in message && Number.isSafeInteger(message.id)) {
          const id = message.id;
          void agent(message).then((value) =>
            send({ op: "result", id, value, spent: spent(), maxTokens: options.maxTokens }),
          );
        } else if (message.op === "done_chunk") {
          if (
            !("index" in message) ||
            message.index !== chunks.length ||
            !("text" in message) ||
            typeof message.text !== "string" ||
            !message.text.length
          ) {
            return finish({ error: "Chunk kết quả workflow bị thiếu hoặc sai thứ tự." });
          }
          resultBytes += Buffer.byteLength(message.text);
          if (resultBytes > runResultLimitBytes) {
            return finish({ error: "Kết quả workflow vượt giới hạn 8 MiB." });
          }
          chunks.push(message.text);
        } else if (message.op === "done_end") {
          if (!("count" in message) || message.count !== chunks.length) {
            return finish({ error: "Số lượng chunk kết quả workflow không khớp." });
          }
          try {
            finish({ value: JSON.parse(chunks.join("")) });
          } catch {
            finish({ error: "Kết quả workflow không phải JSON hợp lệ." });
          }
        } else if (
          message.op === "failed_steps" &&
          "steps" in message &&
          Array.isArray(message.steps)
        ) {
          const total =
            "total" in message && typeof message.total === "number"
              ? message.total
              : message.steps.length;
          onFailedSteps(
            message.steps.flatMap((entry: unknown) => {
              const { step, reason } = (entry ?? {}) as { step?: unknown; reason?: unknown };
              return typeof step === "string"
                ? [`${clip(step, 120)}: ${typeof reason === "string" ? clip(reason, 200) : "lỗi"}`]
                : [];
            }),
            total,
          );
        } else if (
          message.op === "error" &&
          "error" in message &&
          typeof message.error === "string"
        ) {
          finish({ error: clip(message.error, 1600) });
        } else if (
          (message.op === "log" || message.op === "phase") &&
          "text" in message &&
          typeof message.text === "string"
        ) {
          log(message.op === "phase" ? `Giai đoạn ${message.text}` : message.text);
        }
      });
      signal.addEventListener("abort", abort, { once: true });
      send({
        op: "start",
        source: options.workflow.source,
        args: options.args ?? null,
        maxTokens: options.maxTokens,
        enabledProviders: options.enabledProviders,
      });
    } catch (error) {
      finish({ error: String(error) });
    }
  });
}

export function registerRun({
  runId,
  callerId,
  workspaceId,
  workflow,
  dataDir,
  request,
}: Pick<RunOptions, "runId" | "callerId" | "workspaceId" | "workflow" | "dataDir"> & {
  request?: RunRequest;
}) {
  return createRun(
    {
      runId,
      callerId,
      workspaceId,
      workflow: workflow.meta.name,
      sourceHash: createHash("sha256").update(workflow.source).digest("hex"),
      request,
    },
    dataDir,
  );
}

export async function runWorkflow(options: RunOptions) {
  const maxTokens = options.maxTokens ?? defaultMaxTokens;
  const timeoutMs = options.timeoutMs ?? runTimeoutMs;
  const { host, callerId, workflow, runId, dataDir } = options;
  if (!options.runRegistered) await registerRun(options);
  const stop = new AbortController();
  const { signal } = stop;
  let stopMessage = "Daemon đã dừng.";
  const stopForPlugin = () => {
    stopMessage = options.abortReason?.() ?? stopMessage;
    stop.abort();
  };
  options.signal.addEventListener("abort", stopForPlugin, { once: true });
  if (options.signal.aborted) stopForPlugin();
  const timer = setTimeout(() => {
    stopMessage = "Workflow đã hết thời gian chạy.";
    stop.abort();
  }, timeoutMs);
  const logs = new Set<string>();
  let omittedLogs = false;
  const log = (text: string) => {
    const entry = clip(text, 500);
    if (logs.has(entry)) return;
    if (logs.size >= maxLogs) omittedLogs = true;
    else logs.add(entry);
  };
  let stats = { created: 0, spent: 0 };
  let savings = { cached: 0, saved: 0 };
  let outcome: Outcome;
  let failedSteps: string[] = [];
  let failedTotal = 0;
  try {
    const pool = createAgentPool({
      ...options,
      maxTokens,
      signal,
      deadline: Date.now() + timeoutMs,
      log,
      saveStep: (step) => appendStep(runId, step, dataDir),
    });
    // Script biết provider nào còn bật để quyết định có kiểm "hai provider phải khác nhau" hay không.
    const disabled = (await Promise.resolve(options.disabledProviders?.()).catch(() => [])) ?? [];
    outcome = await executeSandbox(
      { ...options, maxTokens, enabledProviders: enabledProviders(disabled) },
      signal,
      () => stopMessage,
      pool.request,
      () => pool.stats().spent,
      log,
      (steps, total) => {
        failedSteps = steps;
        failedTotal = total;
      },
    );
    stop.abort();
    await pool.drain();
    stats = pool.stats();
    savings = pool.savings();
  } catch (error) {
    outcome = { error: clip(String(error), 1600) };
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", stopForPlugin);
    stop.abort();
  }

  if (options.signal.aborted) outcome = { error: options.abortReason?.() ?? "Daemon đã dừng." };
  let result = "";
  if ("value" in outcome) {
    try {
      await writeResult(runId, outcome.value, dataDir);
      const json = JSON.stringify(outcome.value);
      const path = resolve(runsRoot(dataDir), runId, "result.json");
      result = `${clip(json, resultPreviewLength)}\nTệp kết quả (${Buffer.byteLength(json)} byte) ${path}\nĐọc tiếp qua read_workflow_result.`;
    } catch (error) {
      outcome = { error: clip(`Không lưu được kết quả workflow. ${String(error)}`, 1600) };
    }
  }
  await updateRun(
    runId,
    {
      status: "value" in outcome ? "done" : options.signal.aborted ? "aborted" : "failed",
      agents: stats.created,
      error: "error" in outcome ? outcome.error : undefined,
    },
    dataDir,
  );
  if (!options.signal.aborted) {
    const header = `Workflow "${workflow.meta.name}" (run ${runId})`;
    const summary =
      "error" in outcome
        ? `${header} gặp lỗi.\n${outcome.error}`
        : needsDecision(outcome.value)
          ? `${header} CẦN QUYẾT ĐỊNH của người dùng (status needs_decision).\nKết quả ${result}\n` +
            `Hỏi người dùng các câu trong questions, rồi chạy lại run_workflow với cùng name hoặc scriptPath, resumeFromRunId "${runId}", giữ nguyên args gốc và thêm args.decisions chứa câu trả lời (run không lưu args). Các bước đã xong dùng cache.`
          : `${header} đã hoàn thành.\nKết quả ${result}`;
    await host.notify({
      recipientId: callerId,
      messageId: runId,
      text: [
        summary,
        ...(failedSteps.length
          ? [
              `CÓ BƯỚC LỖI (${failedTotal}), kết quả có thể dở: ${failedSteps.slice(0, 20).join("; ")}${failedTotal > 20 ? `; … (đủ ${failedTotal} bản ghi trong failedSteps của kết quả nếu là object)` : ""}`,
            ]
          : []),
        `Đã chạy ${stats.created} agent và dùng ${stats.spent} token.`,
        ...(options.cache
          ? [`${savings.cached} bước dùng cache, tiết kiệm ${savings.saved} token.`]
          : []),
        ...[...logs].map((entry) => `- ${entry}`),
        ...(omittedLogs ? ["- Còn log đã được cắt bớt."] : []),
      ].join("\n"),
    });
  }
  return { ...outcome, ...stats };
}
