/* eslint-disable unicorn/prefer-set-has, preserve-caught-error -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { appendContained, readContained, writeContained } from "./contained-io.js";

// Durable workflow run state: <host root>/runs/<runId>/{run.json,steps.jsonl,result.json}.
// One directory per run; steps.jsonl is append-only so concurrent runs never collide.

export type RunStatus = "running" | "done" | "failed" | "interrupted" | "aborted";

export interface RunMeta {
  runId: string;
  workflow: string;
  sourceHash: string;
  callerId: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  agents: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
  /** What was asked, so a run can be resumed from the UI. Absent on runs older than this field. */
  request?: RunRequest;
}

/** The inputs of run_workflow. Stored with the run in the host's private data directory. */
export interface RunRequest {
  name?: string;
  scriptPath?: string;
  args?: unknown;
  maxTokens?: number;
  cwd: string;
  /** "main" or the depth of a Worker, to re-check who may run workflows. */
  callerTier: "main" | number;
}

export type NewRun = Pick<
  RunMeta,
  "runId" | "workflow" | "sourceHash" | "callerId" | "workspaceId"
> &
  Partial<Pick<RunMeta, "agents" | "inputTokens" | "outputTokens" | "request">>;

// Một lời gọi agent() đã xong. `key` là cache key (P3), phần còn lại tuỳ ý nhưng phải serialize được JSON.
export interface RunStep {
  key: string;
  result: unknown;
  inputTokens?: number;
  outputTokens?: number;
  [field: string]: unknown;
}

export interface PruneLimits {
  maxAgeMs: number;
  maxRuns: number;
  maxBytes: number;
}

export const runResultLimitBytes = 8 * 1024 * 1024;
const metaLimitBytes = 256 * 1024;
const stepLimitBytes = runResultLimitBytes;
const stepsFileLimitBytes = 32 * 1024 * 1024;

// D10: giữ 7 ngày, tối đa 50 run, tổng ≤ 200 MiB.
export const defaultPruneLimits: PruneLimits = {
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxRuns: 50,
  maxBytes: 200 * 1024 * 1024,
};

const runIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const statuses: RunStatus[] = ["running", "done", "failed", "interrupted", "aborted"];

export function runsRoot(dataDir: string) {
  return join(dataDir, "runs");
}

function assertRunId(runId: string) {
  if (!runIdPattern.test(runId)) throw new Error("Invalid runId.");
}

function parseMeta(text: string | undefined): RunMeta | undefined {
  if (text === undefined) return;
  try {
    const value = JSON.parse(text);
    if (
      value &&
      typeof value === "object" &&
      statuses.includes(value.status) &&
      typeof value.runId === "string"
    ) {
      return value as RunMeta;
    }
  } catch {
    // run.json hỏng: coi như không đọc được.
  }
}

export async function readRun(runId: string, dataDir: string): Promise<RunMeta | undefined> {
  assertRunId(runId);
  return parseMeta(await readContained(runsRoot(dataDir), [runId, "run.json"], metaLimitBytes));
}

async function saveRun(meta: RunMeta, dataDir: string) {
  await writeContained(
    runsRoot(dataDir),
    [meta.runId, "run.json"],
    JSON.stringify(meta, null, 2),
    true,
    metaLimitBytes,
  );
}

// Tạo run mới ở trạng thái running; dọn run cũ trước khi tạo (D10).
export async function createRun(
  input: NewRun,
  dataDir: string,
  limits = defaultPruneLimits,
): Promise<RunMeta> {
  assertRunId(input.runId);
  await pruneRuns(dataDir, limits);
  const now = Date.now();
  const meta: RunMeta = {
    runId: input.runId,
    workflow: input.workflow,
    sourceHash: input.sourceHash,
    callerId: input.callerId,
    workspaceId: input.workspaceId,
    status: "running",
    startedAt: now,
    updatedAt: now,
    agents: input.agents ?? 0,
    inputTokens: input.inputTokens ?? 0,
    outputTokens: input.outputTokens ?? 0,
    ...(input.request ? { request: input.request } : {}),
  };
  await saveRun(meta, dataDir);
  return meta;
}

const writes = new Map<string, Promise<unknown>>();

async function serialize<T>(path: string, write: () => Promise<T>) {
  const pending = (writes.get(path) ?? Promise.resolve()).then(write, write);
  writes.set(path, pending);
  try {
    return await pending;
  } finally {
    if (writes.get(path) === pending) writes.delete(path);
  }
}

// Cập nhật một phần run.json; tự đặt endedAt khi chuyển khỏi running.
export async function updateRun(
  runId: string,
  patch: Partial<Omit<RunMeta, "runId" | "startedAt">>,
  dataDir: string,
): Promise<RunMeta | undefined> {
  assertRunId(runId);
  return serialize(join(runsRoot(dataDir), runId, "run.json"), async () => {
    const current = await readRun(runId, dataDir);
    if (!current) return;
    const now = Date.now();
    const next: RunMeta = {
      ...current,
      ...patch,
      runId: current.runId,
      startedAt: current.startedAt,
      updatedAt: now,
    };
    if (next.status !== "running" && next.endedAt === undefined) next.endedAt = now;
    await saveRun(next, dataDir);
    return next;
  });
}

export async function appendStep(runId: string, step: RunStep, dataDir: string) {
  assertRunId(runId);
  const root = runsRoot(dataDir);
  await serialize(join(root, runId, "steps.jsonl"), () =>
    appendContained(
      root,
      [runId, "steps.jsonl"],
      `${JSON.stringify(step)}\n`,
      stepLimitBytes,
      stepsFileLimitBytes,
    ),
  );
}

// Đọc các bước đã xong. Dòng cuối ghi dở (crash giữa chừng) hoặc hỏng bị bỏ qua.
export async function readSteps(runId: string, dataDir: string): Promise<RunStep[]> {
  assertRunId(runId);
  const text = await readContained(runsRoot(dataDir), [runId, "steps.jsonl"], stepsFileLimitBytes);
  const steps: RunStep[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === "object" && typeof value.key === "string")
        steps.push(value as RunStep);
    } catch {
      // bỏ dòng hỏng
    }
  }
  return steps;
}

export async function writeResult(runId: string, result: unknown, dataDir: string) {
  assertRunId(runId);
  const text = JSON.stringify(result === undefined ? null : result);
  await writeContained(runsRoot(dataDir), [runId, "result.json"], text, true, runResultLimitBytes);
}

// Trả { value } nếu có kết quả, undefined nếu chưa có.
export async function readResult(
  runId: string,
  dataDir: string,
): Promise<{ value: unknown } | undefined> {
  assertRunId(runId);
  const text = await readContained(runsRoot(dataDir), [runId, "result.json"], runResultLimitBytes);
  if (text === undefined) return;
  return { value: JSON.parse(text) };
}

interface RunEntry {
  runId: string;
  meta?: RunMeta;
  time: number;
  bytes: number;
}

// Tổng dung lượng thư mục run; không theo liên kết tượng trưng.
async function directoryBytes(path: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = join(path, entry.name);
    const info = await lstat(child).catch(() => undefined);
    if (!info) continue;
    total += info.isDirectory() ? await directoryBytes(child) : info.size;
  }
  return total;
}

async function scanRuns(dataDir: string): Promise<RunEntry[]> {
  const root = runsRoot(dataDir);
  const names = await readdir(root).catch(() => [] as string[]);
  const entries: RunEntry[] = [];
  for (const runId of names) {
    if (!runIdPattern.test(runId)) continue;
    const path = join(root, runId);
    const info = await lstat(path).catch(() => undefined);
    if (!info) continue;
    if (!info.isDirectory()) {
      // Liên kết tượng trưng hoặc tệp lạ: chỉ xoá chính mục đó, không theo liên kết.
      entries.push({ runId, time: info.mtimeMs, bytes: info.size });
      continue;
    }
    const meta = await readRun(runId, dataDir).catch(() => undefined);
    entries.push({
      runId,
      meta,
      time: meta?.updatedAt ?? info.mtimeMs,
      bytes: await directoryBytes(path),
    });
  }
  return entries;
}

export async function listRuns(dataDir: string): Promise<RunMeta[]> {
  const metas = (await scanRuns(dataDir)).flatMap((entry) => (entry.meta ? [entry.meta] : []));
  return metas.sort((a, b) => b.startedAt - a.startedAt);
}

// Khi khởi động: run còn `running` thì tiến trình đã chết, đánh dấu `interrupted`. Trả danh sách runId đã đổi.
export async function markInterruptedRuns(dataDir: string): Promise<string[]> {
  const changed: string[] = [];
  for (const entry of await scanRuns(dataDir)) {
    if (entry.meta?.status !== "running") continue;
    try {
      await updateRun(entry.runId, { status: "interrupted" }, dataDir);
      changed.push(entry.runId);
    } catch {
      // một run hỏng không chặn khởi động
    }
  }
  return changed;
}

// Dọn run cũ nhất trước theo tuổi → số lượng → dung lượng. Không bao giờ xoá run đang chạy. Trả runId đã xoá.
export async function pruneRuns(
  dataDir: string,
  limits = defaultPruneLimits,
  now = Date.now(),
): Promise<string[]> {
  const root = runsRoot(dataDir);
  const entries = (await scanRuns(dataDir)).sort((a, b) => a.time - b.time); // cũ nhất trước
  const removed = new Set<string>();
  const remove = async (entry: RunEntry) => {
    await rm(join(root, entry.runId), { recursive: true, force: true });
    removed.add(entry.runId);
  };
  const removable = (entry: RunEntry) =>
    entry.meta?.status !== "running" && !removed.has(entry.runId);

  for (const entry of entries) {
    if (removable(entry) && now - entry.time > limits.maxAgeMs) await remove(entry);
  }
  const alive = () => entries.filter((entry) => !removed.has(entry.runId));
  for (const entry of entries) {
    if (alive().length <= limits.maxRuns) break;
    if (removable(entry)) await remove(entry);
  }
  let bytes = alive().reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of entries) {
    if (bytes <= limits.maxBytes) break;
    if (!removable(entry)) continue;
    await remove(entry);
    bytes -= entry.bytes;
  }
  return [...removed];
}
