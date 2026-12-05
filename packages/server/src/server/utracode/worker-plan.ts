import {
  MODE_IDS,
  type AgentDefinition,
  type TeamMember,
  type UtracodeProvider,
} from "./definitions.js";
import type { AttachedWorkflow, UtracodeLibrary } from "./library.js";
import {
  UTRACODE_DEPTH_LABEL,
  UTRACODE_LABEL,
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
}

const HANDOFF_HEADING = "\n## Bàn giao cho Main\n";

function isUtracodeProvider(value: string): value is UtracodeProvider {
  return value === "codex" || value === "claude";
}

/** Splits "claude/claude-opus-5-5" into its parts; a bare model keeps the given provider. */
function selectModel(provider: string | undefined, model: string | undefined) {
  const qualified = model?.match(/^([^/]+)\/(.+)$/);
  if (qualified && isUtracodeProvider(qualified[1] ?? "")) {
    return { provider: qualified[1] as string, model: qualified[2] };
  }
  return { provider, model };
}

function resolveSelection(request: WorkerRequest, profile: AgentDefinition | undefined) {
  const explicit = selectModel(request.provider, request.model);
  if (explicit.provider && request.provider && explicit.provider !== request.provider) {
    throw new WorkerPlanError(
      `Provider "${request.provider}" conflicts with the prefix of model "${request.model}".`,
    );
  }
  const provider = explicit.provider ?? profile?.provider;
  // Profile defaults only apply to the provider they were written for.
  const useDefaults =
    profile !== undefined && provider !== undefined && provider === profile.provider;
  const model = explicit.model ?? (useDefaults ? profile.model : undefined);
  if (!provider || !model) {
    throw new WorkerPlanError(
      profile
        ? `Agent "${profile.id}" has no default model for ${provider ?? "any provider"}. Pass provider and model; call list_models to see valid choices.`
        : "A dynamic Worker needs provider and model. Call list_models to see valid choices.",
    );
  }
  const effort = request.effort ?? (useDefaults && !explicit.model ? profile.effort : undefined);
  return { provider, model: model.replace(/^(codex|claude)\//, ""), effort };
}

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
}): Promise<string> {
  const { library, cwd, profile, depth, childCanDelegate } = input;
  const generic = (await library.resolveAgent("worker", cwd))?.definition;
  const role = profile ?? generic;
  if (!role) throw new WorkerPlanError("The bundled worker role is missing.");
  // Specialists get the shared handoff contract the generic Worker already carries.
  const handoff = profile ? generic?.systemPrompt.split(HANDOFF_HEADING)[1]?.trim() : undefined;
  const referenceFiles = profile ? ((await library.references(profile.id, cwd))?.files ?? []) : [];
  return [
    role.systemPrompt,
    handoff ?? "",
    DECISION_INSTRUCTIONS,
    toolRestrictionNote(role.tools, role.disallowedTools),
    profile ? referenceListNote(profile.id, referenceFiles) : "",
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

export async function planWorker(input: {
  library: UtracodeLibrary;
  cwd: string;
  caller: UtracodeTier;
  request: WorkerRequest;
}): Promise<WorkerPlan> {
  const { library, cwd, caller, request } = input;
  assertCanDelegate(caller);
  let attached: AttachedWorkflow | undefined;
  try {
    attached = request.workflow ? await library.attachWorkflow(request.workflow, cwd) : undefined;
  } catch (error) {
    throw new WorkerPlanError(errorMessage(error));
  }
  const profile = await loadProfile({ library, cwd, request, attached });
  const selection = resolveSelection(request, profile);
  const modeId = profile?.mode
    ? MODE_IDS[selection.provider as UtracodeProvider]?.[profile.mode]
    : undefined;
  const depth = (caller.kind === "worker" ? caller.depth : 0) + 1;
  const childCanDelegate = depth < MAX_WORKER_DEPTH && request.allowSubWorkers !== false;
  return {
    title: profile
      ? request.title
      : `${request.title} · ${selection.model.replace(/^claude-/, "")}`,
    providerModel: `${selection.provider}/${selection.model}`,
    thinkingOptionId: selection.effort,
    modeId,
    systemPrompt: await buildSystemPrompt({ library, cwd, profile, depth, childCanDelegate }),
    prompt: buildPrompt({ request, attached, profile, childCanDelegate }),
    labels: {
      [UTRACODE_LABEL]: "worker",
      [UTRACODE_DEPTH_LABEL]: String(depth),
      ...(request.allowSubWorkers === false ? { [UTRACODE_NO_SUB_WORKERS_LABEL]: "true" } : {}),
    },
  };
}
