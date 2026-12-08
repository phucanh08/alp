/* eslint-disable complexity, typescript-eslint/consistent-type-definitions, no-shadow, no-nested-ternary -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { AgentDefinition } from "../definitions.js";
import { MODE_IDS as modeIds, roleProviderOptions } from "../definitions.js";
import {
  UTRACODE_DEPTH_LABEL,
  UTRACODE_LABEL,
  UTRACODE_RUN_LABEL,
  MAX_WORKER_DEPTH,
} from "../opt-in.js";
import { referenceListNote, toolRestrictionNote } from "../prompts.js";
import type { ChildRequest, WorkflowHost } from "./host.js";
import {
  createWorkerModelResolver,
  isModelLimitError,
  modelSwitchNotice,
} from "./model-resolver.js";
import type { RunStep } from "./run-store.js";

const maxConcurrentAgents = 4;
const maxAgents = 50;
const defaultAgentTimeoutMs = 10 * 60_000;
const maxAgentBodyBytes = 120 * 1024;

const requestSchema = z.object({
  op: z.literal("agent"),
  id: z.number().int().positive(),
  prompt: z.string().min(1),
  opts: z.strictObject({
    label: z.string().trim().min(1).max(120).optional(),
    phase: z.string().trim().min(1).max(120).optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    agentType: z.string().trim().min(1).optional(),
    provider: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).optional(),
    effort: z.string().trim().min(1).optional(),
    includeProvider: z.boolean().optional(),
    excludedProvider: z.enum(["codex", "claude"]).optional(),
    excludedModel: z.string().trim().min(1).optional(),
    timeoutMs: z.number().int().positive().max(2_147_483_647).optional(),
  }),
});

type Request = z.output<typeof requestSchema>;
type Answer = string | object | null;

type AgentRole = Pick<
  AgentDefinition,
  "provider" | "model" | "effort" | "id" | "systemPrompt" | "tools" | "disallowedTools"
> & {
  mode: keyof typeof modeIds.codex | undefined;
  skills?: readonly string[];
};

type AgentPoolOptions = {
  host: WorkflowHost;
  // Tra agent theo ID (repo, rồi host, rồi bản đi kèm).
  resolveAgent: (id: string) => Promise<AgentRole | undefined>;
  // Vai trò Worker mặc định khi agentType là "worker".
  workerRole: AgentRole;
  // Tên tệp references của agent: bước agent() nhận danh sách tệp như create_worker (nội dung đọc qua read_agent_reference).
  listReferences?: (id: string) => Promise<readonly string[]>;
  // Phần system prompt cho các skill mà agent khai báo (`skills:`); lỗi khi skill không tồn tại.
  roleSkills?: (names: readonly string[]) => Promise<string>;
  // Lưu một bước đã xong để resume.
  saveStep: (step: RunStep) => Promise<void>;
  cache?: Map<string, RunStep>;
  // Provider người dùng tạm tắt (D9), đọc mỗi lần chọn model.
  disabledProviders?: () => Promise<readonly string[]> | readonly string[];
  workspaceId: string;
  callerId: string;
  permissionParentId?: string | null;
  runId: string;
  deadline: number;
  maxTokens: number;
  signal: AbortSignal;
  log: (text: string) => void;
};

function digest(value: unknown) {
  const json = JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.keys(item)
        .sort()
        .map((key) => [key, item[key]]),
    );
  });
  return createHash("sha256").update(json).digest("hex");
}

export function createAgentPool(options: AgentPoolOptions) {
  const {
    host,
    workspaceId,
    callerId,
    permissionParentId,
    runId,
    deadline,
    maxTokens,
    signal,
    log,
  } = options;
  const { resolveAgent, workerRole } = options;
  const resolveWorkerModel = createWorkerModelResolver({
    disabledProviders: options.disabledProviders,
  });
  const permissionRecipients = new Set([callerId]);
  if (permissionParentId) permissionRecipients.add(permissionParentId);
  const pending = new Set<Promise<Answer>>();
  const occurrences = new Map<string, number>();
  let cached = 0;
  let saved = 0;
  const queue: { launch: () => Promise<Answer>; answer: (value: Answer) => void }[] = [];
  let active = 0;
  let attempted = 0;
  let created = 0;
  let spent = 0;

  const onStop = () => {
    for (const { answer } of queue.splice(0)) answer(null);
  };
  signal.addEventListener("abort", onStop, { once: true });

  function pump() {
    while (!signal.aborted && active < maxConcurrentAgents && queue.length) {
      const { launch, answer } = queue.shift()!;
      if (spent >= maxTokens || attempted >= maxAgents) {
        log(spent >= maxTokens ? "Đã hết ngân sách token." : "Đã đạt giới hạn 50 agent mỗi run.");
        answer(null);
        continue;
      }
      ++active;
      ++attempted;
      void launch()
        .then(answer)
        .finally(() => {
          --active;
          pump();
        });
    }
  }

  async function prepare(message: unknown): Promise<Answer> {
    if (signal.aborted) return Promise.resolve(null);
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) {
      log(`Đầu vào agent không hợp lệ. ${parsed.error.issues[0]?.message ?? ""}`);
      return Promise.resolve(null);
    }
    const req = parsed.data;
    const signature = digest([req.prompt, req.opts]);
    const occurrence = occurrences.get(signature) ?? 0;
    occurrences.set(signature, occurrence + 1);
    const profile = await resolveAgent(req.opts.agentType ?? "explorer");
    if (signal.aborted) return null;
    if (!profile && req.opts.agentType !== "worker")
      throw new Error(`Không có agent với ID "${req.opts.agentType}".`);
    const key = `${signature}:${digest(profile ?? workerRole)}:${occurrence}`;
    const hit = options.cache?.get(key);
    const usage = { inputTokens: 0, outputTokens: 0 };
    let result: Answer;
    if (
      hit &&
      hit.result !== null &&
      (typeof hit.result === "object" || typeof hit.result === "string")
    ) {
      result = hit.result;
      usage.inputTokens = hit.inputTokens ?? 0;
      usage.outputTokens = hit.outputTokens ?? 0;
      ++cached;
      saved += usage.inputTokens + usage.outputTokens;
    } else {
      if (attempted + queue.length >= maxAgents) {
        log("Đã đạt giới hạn 50 agent mỗi run.");
        return null;
      }
      result = await new Promise<Answer>((answer) => {
        queue.push({ launch: () => runAgent(req, profile, usage), answer });
        pump();
      });
    }
    if (result !== null) {
      await options
        .saveStep({ key, result, ...usage })
        .catch((error) => log(`Không lưu được bước. ${error}`));
    }
    return result;
  }

  function request(message: unknown) {
    const task = prepare(message).catch((error) => {
      log(String(error));
      return null;
    });
    pending.add(task);
    void task.then(() => pending.delete(task));
    return task;
  }

  async function runAgent(
    { id, prompt, opts }: Request,
    profile: AgentRole | undefined,
    tokens: { inputTokens: number; outputTokens: number },
  ): Promise<Answer> {
    const label = opts.label ?? `Agent ${id}`;
    const prefix = opts.phase ? `${opts.phase} / ${label}` : label;
    const expiresAt = Math.min(deadline, Date.now() + (opts.timeoutMs ?? defaultAgentTimeoutMs));
    try {
      const launch = await resolveWorkerModel(host, opts.provider, opts.model, opts.effort, {
        mode: profile?.mode,
        requireEffort: true,
        defaults: profile,
        excludedProvider: opts.excludedProvider,
        excludedModel: opts.excludedModel,
      });
      if (!launch.config) throw new Error(launch.error);
      const validator = opts.schema && z.fromJSONSchema(opts.schema);
      const role = profile ?? workerRole;
      const referenceFiles =
        profile?.id && options.listReferences ? await options.listReferences(profile.id) : [];
      const skills =
        role.skills?.length && options.roleSkills ? await options.roleSkills(role.skills) : "";
      const systemPrompt = [
        role.systemPrompt,
        toolRestrictionNote(role.tools ?? [], role.disallowedTools),
        profile?.id ? referenceListNote(profile.id, referenceFiles) : "",
        skills,
      ]
        .filter((part) => part.trim().length > 0)
        .join("\n\n");
      const schemaInstruction = opts.schema
        ? `Chỉ trả JSON đúng schema sau, không dùng Markdown hoặc thêm lời giải thích ngoài JSON.\n${JSON.stringify(opts.schema)}`
        : "";

      let limitError: string | undefined;
      async function runAttempt(
        selection: NonNullable<typeof launch.config>,
        notice?: string,
      ): Promise<Answer> {
        if (signal.aborted) return null;
        if (Date.now() >= expiresAt) {
          log(`${prefix}: hết thời gian.`);
          return null;
        }
        // Verifier chạy cùng provider với bên tạo kết quả (provider khác bị tắt hoặc không khả dụng): gắn cảnh báo.
        const sameProviderVerification =
          Boolean(opts.excludedProvider) && selection.provider === opts.excludedProvider;
        const answerWithProvider = (value: Answer) =>
          fitAnswer(
            value !== null && opts.includeProvider
              ? {
                  provider: selection.provider,
                  model: selection.model,
                  ...(sameProviderVerification ? { sameProviderVerification: true } : {}),
                  value,
                }
              : value,
            prefix,
            log,
          );
        let child: { id: string } | undefined;
        let archiveTask: Promise<unknown> | undefined;
        const archive = () => {
          if (!child) return;
          const handle = child;
          archiveTask ??= Promise.resolve()
            .then(() => host.archive(handle.id))
            .catch((error) => {
              log(`${prefix}: lỗi archive agent. ${String(error)}`);
            });
          return archiveTask;
        };
        let wakeWait: (() => void) | undefined;
        const onAbort = () => {
          wakeWait?.();
          void archive();
        };
        try {
          const request: ChildRequest = {
            parentId: callerId,
            workspaceId,
            title: label,
            prompt: schemaInstruction ? `${prompt}\n\n${schemaInstruction}` : prompt,
            systemPrompt,
            providerModel: `${selection.provider}/${selection.model}`,
            thinkingOptionId: selection.thinkingOptionId,
            modeId: selection.modeId,
            providerOptions: roleProviderOptions(selection.provider, role),
            labels: {
              [UTRACODE_LABEL]: "worker",
              [UTRACODE_DEPTH_LABEL]: String(MAX_WORKER_DEPTH),
              [UTRACODE_RUN_LABEL]: runId,
            },
          };
          child = await host.createChild(request);
          ++created;
          if (notice) log(`${prefix}: ${notice}`);
          if (sameProviderVerification) {
            log(
              `sameProviderVerification: ${prefix} chạy cùng provider ${selection.provider}, model ${selection.model}${opts.excludedModel ? ` (bên tạo kết quả dùng ${opts.excludedModel})` : ""}. Độ độc lập thấp hơn.`,
            );
          }
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) return null;

          let notifiedPermissions: string | undefined;
          const notifiedRecipients = new Set<string>();
          let retries = 0;
          while (!signal.aborted && Date.now() < expiresAt) {
            const aborted = new Promise<undefined>((resolve) => {
              wakeWait = () => resolve(undefined);
            });
            const turn = await Promise.race([
              host.awaitTurn(child.id, { timeoutMs: Math.max(1, expiresAt - Date.now()), signal }),
              aborted,
            ]);
            wakeWait = undefined;
            if (!turn || signal.aborted) return null;
            const snapshot = await host.childState(child.id);
            if (signal.aborted) return null;
            if (!snapshot || snapshot.archived || snapshot.closed) {
              log(`${prefix}: phiên agent đã đóng.`);
              return null;
            }
            if (turn.status === "permission") {
              const pending = snapshot.pendingPermissions
                .map(({ id, name }) => `${name} (${id})`)
                .join(", ");
              if (pending !== notifiedPermissions) {
                notifiedRecipients.clear();
                notifiedPermissions = pending;
              }
              if (pending) {
                const childId = child.id;
                const text = `Workflow (run ${runId}), agent "${label}" (ID ${childId}) đang chờ duyệt quyền: ${pending}. Nêu đúng yêu cầu này cho người dùng.`;
                await Promise.all(
                  [...permissionRecipients].map(async (recipient) => {
                    if (notifiedRecipients.has(recipient)) return;
                    try {
                      await host.notify({
                        recipientId: recipient,
                        text,
                        sourceAgentId: childId,
                        event: "permission-required",
                      });
                      notifiedRecipients.add(recipient);
                    } catch (error) {
                      log(`${prefix}: lỗi gửi yêu cầu duyệt quyền. ${String(error)}`);
                    }
                  }),
                );
              }
              const remaining = expiresAt - Date.now();
              if (remaining > 0) await delay(Math.min(1_000, remaining), undefined, { signal });
              continue;
            }

            if (turn.status !== "timeout") {
              const usage = snapshot.usage;
              tokens.inputTokens += usage?.inputTokens ?? 0;
              tokens.outputTokens += usage?.outputTokens ?? 0;
              spent += (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
            }
            const text = turn.lastMessage;
            const value = validator ? (text ? parseAnswer(text, validator) : null) : text;
            if (turn.status === "idle" && value != null) return answerWithProvider(value);

            const error = [snapshot.lastError, turn.error].find(isModelLimitError);
            if (turn.status !== "timeout" && launch.usesDefaultModel && error) {
              limitError = error;
              return null;
            }
            if (turn.status !== "idle") {
              log(
                `${prefix}: ${turn.status === "timeout" ? "hết thời gian" : (turn.error ?? "agent gặp lỗi")}.`,
              );
              return null;
            }

            if (!validator) return answerWithProvider(text);
            if (retries === 2 || spent >= maxTokens || Date.now() >= expiresAt) {
              log(`${prefix}: không nhận được JSON đúng schema sau ${retries} lần yêu cầu sửa.`);
              return null;
            }
            ++retries;
            await host.sendFollowUp(
              child.id,
              `Kết quả trước không khớp schema. Hãy sửa lại.\n${schemaInstruction}`,
              signal,
            );
          }
          if (!signal.aborted) log(`${prefix}: hết thời gian.`);
          return null;
        } finally {
          signal.removeEventListener("abort", onAbort);
          await archive();
        }
      }

      const answer = await runAttempt(launch.config, launch.notice);
      if (!limitError || signal.aborted) return answer;

      const reason = limitError;
      if (spent < maxTokens && attempted < maxAgents && Date.now() < expiresAt) {
        const alternate = await resolveWorkerModel.suggestAlternative(
          host,
          launch.config,
          profile?.mode ?? "auto",
          opts.excludedProvider,
        );
        if (
          alternate &&
          !signal.aborted &&
          attempted < maxAgents &&
          spent < maxTokens &&
          Date.now() < expiresAt
        ) {
          ++attempted;
          limitError = undefined;
          const retried = await runAttempt(
            alternate,
            modelSwitchNotice(launch.config, alternate, reason),
          );
          if (limitError) log(`${prefix}: ${limitError}`);
          return retried;
        }
      }
      const constraint = opts.excludedProvider
        ? ` Verifier cần provider khác reviewer (${opts.excludedProvider}).`
        : "";
      if (!signal.aborted) log(`${prefix}: ${reason}. Không thể chạy model dự phòng.${constraint}`);
      return null;
    } catch (error) {
      if (!signal.aborted) log(`${prefix}: ${String(error)}`);
      return null;
    }
  }

  return {
    request,
    drain: () => Promise.all(pending),
    savings: () => ({ cached, saved }),
    stats: () => ({ spent, created }),
  };
}

function parseAnswer(text: string, validator: z.ZodType): Answer {
  try {
    const value: unknown = JSON.parse(text);
    if (
      (typeof value === "string" || (typeof value === "object" && value !== null)) &&
      validator.safeParse(value).success
    ) {
      return value;
    }
  } catch {
    // JSON không hợp lệ được xử lý bằng lượt yêu cầu sửa.
  }
  return null;
}

function fitAnswer(value: Answer, label: string, log: AgentPoolOptions["log"]): Answer {
  if (value !== null && Buffer.byteLength(JSON.stringify(value)) > maxAgentBodyBytes) {
    log(`${label}: kết quả agent vượt giới hạn IPC.`);
    return null;
  }
  return value;
}
