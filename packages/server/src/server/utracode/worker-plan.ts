import { roleProviderOptions, type AgentDefinition, type TeamMember } from "./definitions.js";
import { roleSkillsSection } from "./skills.js";
import type { AttachedWorkflow, UtracodeLibrary } from "./library.js";
import type {
  AgentModelDefaults,
  ModelCatalog,
  createWorkerModelResolver,
} from "./workflow/model-resolver.js";
import {
  UTRACODE_DEPTH_LABEL,
  UTRACODE_LABEL,
  UTRACODE_MAKER_LABEL,
  UTRACODE_NO_SUB_WORKERS_LABEL,
  MAX_WORKER_DEPTH,
  type UtracodeTier,
} from "./opt-in.js";
import {
  DECISION_INSTRUCTIONS,
  referenceListNote,
  teamSection,
  tierInstructions,
  toolRestrictionNote,
} from "./prompts.js";

export class WorkerPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerPlanError";
  }
}

export interface WorkerRequest {
  title: string;
  task: string;
  workflow?: string;
  agent?: string;
  allowSubWorkers?: boolean;
  provider?: string;
  model?: string;
  effort?: string;
  fork?: boolean;
}

export type WorkerModelResolver = ReturnType<typeof createWorkerModelResolver>;

/** Everything `fork: true` needs from the calling agent. */
export interface ForkSource {
  defaults: AgentModelDefaults | undefined;
  context: string;
}

export interface WorkerPlan {
  title: string;
  /** `provider/model` as the daemon's create path expects it. */
  providerModel: string;
  thinkingOptionId: string | undefined;
  modeId: string | undefined;
  systemPrompt: string;
  prompt: string;
  labels: Record<string, string>;
  /** Hard tool limits for the provider (Claude `disallowedTools`). */
  providerOptions: { disallowedTools: string[] } | undefined;
  /** Tells Main which model was used instead of the default, and why. */
  notice: string | undefined;
}

const HANDOFF_HEADING = "\n## Bàn giao cho Main\n";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertCanDelegate(caller: UtracodeTier): void {
  if (caller.kind !== "worker" || caller.canDelegate) return;
  throw new WorkerPlanError(
    caller.depth >= MAX_WORKER_DEPTH
      ? `A tier ${MAX_WORKER_DEPTH} Worker does the work itself and creates no child Workers.`
      : "Main turned off child Workers for this Worker. Do the assigned work yourself.",
  );
}

async function loadProfile(input: {
  library: UtracodeLibrary;
  cwd: string;
  request: WorkerRequest;
  attached: AttachedWorkflow | undefined;
}): Promise<AgentDefinition | undefined> {
  const { library, cwd, request, attached } = input;
  const agentId = request.agent ?? attached?.agentId;
  if (agentId === undefined) return undefined;
  let profile: AgentDefinition | undefined;
  try {
    profile = (await library.resolveAgent(agentId, cwd))?.definition;
  } catch (error) {
    throw new WorkerPlanError(errorMessage(error));
  }
  if (!profile && agentId !== "worker") {
    throw new WorkerPlanError(
      attached?.fromLibrary && !request.agent
        ? `Workflow ${request.workflow} needs agent "${agentId}" but it no longer exists on this host.`
        : `There is no agent "${agentId}".`,
    );
  }
  return profile;
}

async function buildSystemPrompt(input: {
  library: UtracodeLibrary;
  cwd: string;
  profile: AgentDefinition | undefined;
  depth: number;
  childCanDelegate: boolean;
  /** Skills the workflow names, on top of the role's own. */
  workflowSkills?: readonly string[];
}): Promise<string> {
  const { library, cwd, profile, depth, childCanDelegate } = input;
  const generic = (await library.resolveAgent("worker", cwd))?.definition;
  const role = profile ?? generic;
  if (!role) throw new WorkerPlanError("The bundled worker role is missing.");
  // Specialists get the shared handoff contract the generic Worker already carries.
  const handoff = profile ? generic?.systemPrompt.split(HANDOFF_HEADING)[1]?.trim() : undefined;
  const referenceFiles = profile ? ((await library.references(profile.id, cwd))?.files ?? []) : [];
  const skillNames = [...new Set([...role.skills, ...(input.workflowSkills ?? [])])];
  let skills: string;
  try {
    skills = roleSkillsSection(await library.loadSkills(skillNames, cwd));
  } catch (error) {
    throw new WorkerPlanError(errorMessage(error));
  }
  return [
    role.systemPrompt,
    handoff ?? "",
    DECISION_INSTRUCTIONS,
    toolRestrictionNote(role.tools, role.disallowedTools),
    profile ? referenceListNote(profile.id, referenceFiles) : "",
    skills,
    tierInstructions(depth, childCanDelegate),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

function buildPrompt(input: {
  request: WorkerRequest;
  attached: AttachedWorkflow | undefined;
  profile: AgentDefinition | undefined;
  childCanDelegate: boolean;
}): string {
  const { request, attached, profile, childCanDelegate } = input;
  const prompt = request.task + (attached?.prompt ?? "");
  const team: readonly TeamMember[] = attached?.team ?? [];
  if (!team.length) return prompt;
  if (profile && profile.id === attached?.agentId) {
    return childCanDelegate
      ? `${prompt}\n\n${teamSection(team)}`
      : `${prompt}\n\nWorker này không có công cụ tạo Worker con: tự thực hiện các bước workflow, không điều phối member.`;
  }
  return request.agent
    ? `${prompt}\n\nÁp dụng các bước workflow liên quan trực tiếp đến phần việc trong handoff. Việc điều phối team do lead phụ trách.`
    : prompt;
}

interface ModelDeps {
  catalog: ModelCatalog;
  resolve: WorkerModelResolver;
}

async function chooseModel(input: {
  models: ModelDeps;
  request: Pick<WorkerRequest, "provider" | "model" | "effort">;
  profile: AgentDefinition | undefined;
  forkDefaults: AgentModelDefaults | undefined;
}) {
  const { models, request, profile, forkDefaults } = input;
  const launch = await models.resolve(
    models.catalog,
    request.provider,
    request.model,
    request.effort,
    {
      mode: profile?.mode,
      requireEffort: Boolean(profile),
      defaults: profile ?? forkDefaults,
    },
  );
  if (!launch.config) throw new WorkerPlanError(launch.error ?? "Could not choose a model.");
  return launch;
}

export async function planWorker(input: {
  library: UtracodeLibrary;
  cwd: string;
  caller: UtracodeTier;
  request: WorkerRequest;
  models: ModelDeps;
  /** Present when the request has `fork: true`. */
  fork?: ForkSource;
}): Promise<WorkerPlan> {
  const { library, cwd, caller, request, models, fork } = input;
  assertCanDelegate(caller);
  if (request.fork && (request.agent !== undefined || request.workflow !== undefined)) {
    throw new WorkerPlanError(
      "fork dùng vai trò Worker động, không nhận agent hoặc workflow. Bỏ fork hoặc bỏ agent/workflow.",
    );
  }
  let attached: AttachedWorkflow | undefined;
  try {
    attached = request.workflow ? await library.attachWorkflow(request.workflow, cwd) : undefined;
  } catch (error) {
    throw new WorkerPlanError(errorMessage(error));
  }
  const profile = await loadProfile({ library, cwd, request, attached });
  const launch = await chooseModel({ models, request, profile, forkDefaults: fork?.defaults });
  const { config } = launch;
  const depth = (caller.kind === "worker" ? caller.depth : 0) + 1;
  const childCanDelegate = depth < MAX_WORKER_DEPTH && request.allowSubWorkers !== false;
  const role = profile ?? (await library.resolveAgent("worker", cwd))?.definition;
  const task = fork ? `${request.task}\n\n${fork.context}` : request.task;
  return {
    title: profile ? request.title : `${request.title} · ${config.model.replace(/^claude-/, "")}`,
    providerModel: `${config.provider}/${config.model}`,
    thinkingOptionId: config.thinkingOptionId,
    modeId: config.modeId,
    systemPrompt: await buildSystemPrompt({
      library,
      cwd,
      profile,
      depth,
      childCanDelegate,
      workflowSkills: attached?.skills,
    }),
    prompt: buildPrompt({ request: { ...request, task }, attached, profile, childCanDelegate }),
    labels: {
      [UTRACODE_LABEL]: "worker",
      [UTRACODE_DEPTH_LABEL]: String(depth),
      ...(request.allowSubWorkers === false ? { [UTRACODE_NO_SUB_WORKERS_LABEL]: "true" } : {}),
    },
    providerOptions: role ? roleProviderOptions(config.provider, role) : undefined,
    notice: launch.notice,
  };
}

/** The WorkFlow Maker: finds or writes a workflow for Main. It reads, never delegates. */
export async function planWorkflowMaker(input: {
  library: UtracodeLibrary;
  cwd: string;
  task: string;
  allowCreation: boolean;
  request: Pick<WorkerRequest, "provider" | "model" | "effort">;
  models: ModelDeps;
}): Promise<WorkerPlan> {
  const { library, cwd, models } = input;
  const maker = (await library.resolveAgent("workflow-maker", cwd))?.definition;
  if (!maker) throw new WorkerPlanError("The bundled workflow-maker role is missing.");
  const launch = await chooseModel({
    models,
    request: input.request,
    profile: maker,
    forkDefaults: undefined,
  });
  const { config } = launch;
  const template = await library.readReference("workflow-maker", "workflow-template.md", cwd);
  const referenceFiles = (await library.references(maker.id, cwd))?.files ?? [];
  const systemPrompt = [
    maker.systemPrompt,
    template
      ? `Nội dung mẫu dự phòng để lưu tệp workflow mới vào kho mã:\n\n${template.trim()}`
      : "",
    toolRestrictionNote(maker.tools, maker.disallowedTools),
    referenceListNote(maker.id, referenceFiles),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
  const guides = await library.listGuides(cwd);
  const entries = await Promise.all(
    guides.flatMap((guide) =>
      guide.error ? [] : [library.resolveGuide(guide.id, cwd, ["host", "bundled"])],
    ),
  );
  const catalog = [
    "## Workflow mặc định của UtraCode",
    "Dùng tham chiếu `utracode:<id>` khi chọn một workflow dưới đây.",
    ...entries.flatMap((found) =>
      found ? [`### utracode:${found.guide.id}\n\n${found.guide.content.trim()}`] : [],
    ),
  ].join("\n\n");
  return {
    title: maker.name,
    providerModel: `${config.provider}/${config.model}`,
    thinkingOptionId: config.thinkingOptionId,
    modeId: config.modeId,
    systemPrompt,
    prompt: [
      input.allowCreation
        ? "Tìm workflow phù hợp. Có thể lưu workflow mới nếu chưa có lựa chọn phù hợp."
        : "Tìm workflow phù hợp. Chỉ đọc các nguồn hiện có.",
      input.task,
      catalog,
    ].join("\n\n"),
    // Tier 3 reads workflows but starts neither Workers nor runs.
    labels: {
      [UTRACODE_LABEL]: "worker",
      [UTRACODE_DEPTH_LABEL]: String(MAX_WORKER_DEPTH),
      [UTRACODE_MAKER_LABEL]: "true",
    },
    providerOptions: roleProviderOptions(config.provider, maker),
    notice: launch.notice,
  };
}
