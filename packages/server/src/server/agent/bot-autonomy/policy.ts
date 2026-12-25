import os from "node:os";
import { resolveAgentLineage } from "../agent-caller-policy.js";
import type { AgentAddress } from "@alp/protocol/addresses";
import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";

import { ALP_MCP_SERVER_NAME } from "../runtime-mcp-config.js";
import { isCandidateInGrant, isGrantTooBroad, resolveLocalPath } from "./scope.js";
import { classifyWorkerRequest, type WorkerPermissionRequest } from "./worker-request.js";

export interface AutonomyWorkspace {
  kind: string;
  projectRootPath: string;
  /** The workspace's own directory (its worktree). A worker's edits are judged inside it. */
  /** Null when the host did not report it; nothing is approved for such a workspace. */
  directory: string | null;
}

export interface AutonomyAgent {
  id: string;
  cwd: string;
  /** True only when this daemon launched the live session with its shell cwd pinned. */
  cwdPinned: boolean;
  workspaceId?: string;
  labels: Record<string, string>;
  pendingPermissions: Array<WorkerPermissionRequest & { id: string }>;
}

/** What the policy needs to know about the world; the daemon wires it to local and remote hosts. */
export interface AutonomyResolvers {
  localServerId: string;
  workspace(serverId: string, workspaceId: string): Promise<AutonomyWorkspace | null>;
  /** Exact-id lookup only; a prefix or title never resolves. */
  agent(serverId: string, agentId: string): Promise<AutonomyAgent | null>;
  labelsOf(address: AgentAddress): Promise<Record<string, string> | undefined>;
}

export type AutonomyDecision =
  | { allow: true; grant: BotAutonomyGrant; action: string; detail: Record<string, unknown> }
  | { allow: false; reason: string };

const TOOL_PREFIX = `mcp__${ALP_MCP_SERVER_NAME}__`;

function deny(reason: string): AutonomyDecision {
  return { allow: false, reason };
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** `mcp__paseo__create_workspace` → `create_workspace`; anything else is not an Alp tool call. */
export function alpToolName(permissionName: string): string | null {
  return permissionName.startsWith(TOOL_PREFIX) ? permissionName.slice(TOOL_PREFIX.length) : null;
}

export interface DecideInput {
  botAgentId: string;
  grants: BotAutonomyGrant[];
  permissionName: string;
  input: Record<string, unknown>;
  resolvers: AutonomyResolvers;
}

async function firstGrantContaining(
  input: DecideInput,
  serverId: string,
  candidate: string,
): Promise<BotAutonomyGrant | null> {
  for (const grant of input.grants) {
    if (grant.serverId !== serverId) continue;
    if (
      await isCandidateInGrant({
        local: serverId === input.resolvers.localServerId,
        grantDirectory: grant.directory,
        candidate,
      })
    ) {
      return grant;
    }
  }
  return null;
}

async function decideWorkspaceCreate(
  input: DecideInput,
  serverId: string,
): Promise<AutonomyDecision> {
  const args = input.input;
  if (args.isolation !== "worktree") return deny("only worktree workspaces are auto-approved");
  const mode = args.mode;
  if (mode !== undefined && mode !== "branch-off" && mode !== "checkout-branch") {
    return deny("workspace mode is not auto-approved");
  }
  const sourcePath = str(args.path);
  if (!sourcePath) return deny("create_workspace needs an explicit path");
  const grant = await firstGrantContaining(input, serverId, sourcePath);
  if (!grant) return deny("path is outside every grant on that host");
  return { allow: true, grant, action: "create_workspace", detail: { serverId, path: sourcePath } };
}

async function grantForWorkspace(
  input: DecideInput,
  serverId: string,
  workspaceId: string | undefined,
  requireWorktree: boolean,
): Promise<{ grant: BotAutonomyGrant; workspace: AutonomyWorkspace } | { reason: string }> {
  if (!workspaceId) return { reason: "no workspace to check" };
  const workspace = await input.resolvers.workspace(serverId, workspaceId);
  if (!workspace) return { reason: "workspace not found on that host" };
  if (requireWorktree && workspace.kind !== "worktree") {
    return { reason: "workers run only in worktree workspaces" };
  }
  const grant = await firstGrantContaining(input, serverId, workspace.projectRootPath);
  return grant
    ? { grant, workspace }
    : { reason: "workspace project is outside every grant on that host" };
}

async function decideAgentCreate(input: DecideInput, serverId: string): Promise<AutonomyDecision> {
  const args = input.input;
  if (args.cwd !== undefined || args.workspace !== undefined || args.relationship !== undefined) {
    return deny("legacy placement fields are not auto-approved");
  }
  const found = await grantForWorkspace(input, serverId, str(args.workspaceId), true);
  if ("reason" in found) return deny(found.reason);
  return {
    allow: true,
    grant: found.grant,
    action: "create_agent",
    detail: { serverId, workspaceId: args.workspaceId },
  };
}

async function decideOwnedAgent(
  input: DecideInput,
  serverId: string,
  action: "send_agent_prompt" | "respond_to_permission",
): Promise<AutonomyDecision> {
  const agentId = str(input.input.agentId);
  if (!agentId) return deny("agentId is required");
  const target = await input.resolvers.agent(serverId, agentId);
  if (!target) return deny("agent not found by exact id");
  const lineage = await resolveAgentLineage({
    caller: { serverId: input.resolvers.localServerId, agentId: input.botAgentId },
    target: { serverId, agentId: target.id },
    targetLabels: target.labels,
    lookupLabels: input.resolvers.labelsOf,
  });
  if (lineage !== "descendant") return deny("agent is not a descendant of the Bot");
  const found = await grantForWorkspace(input, serverId, target.workspaceId, false);
  if ("reason" in found) return deny(found.reason);
  // The agent may have been created with a cwd of its own (an existing workspace plus a cwd);
  // only the workspace directory is known to belong to the project.
  const local = serverId === input.resolvers.localServerId;
  const workspaceRoot = found.workspace.directory;
  if (workspaceRoot === null) return deny("the host did not report the workspace directory");
  if (
    !(await isCandidateInGrant({ local, grantDirectory: workspaceRoot, candidate: target.cwd }))
  ) {
    return deny("agent runs outside its workspace directory");
  }
  const base = { grant: found.grant, action, detail: { serverId, agentId: target.id } };
  if (action === "send_agent_prompt") return { allow: true, ...base };

  const requestId = str(input.input.requestId);
  const response = input.input.response as Record<string, unknown> | undefined;
  if (!requestId || !response) return deny("requestId and response are required");
  const pending = target.pendingPermissions.find((request) => request.id === requestId);
  if (!pending) return deny("no such pending permission request");
  if (response.behavior === "deny") {
    return { allow: true, ...base, detail: { ...base.detail, requestId, behavior: "deny" } };
  }
  if (
    response.updatedInput !== undefined ||
    response.updatedPermissions !== undefined ||
    response.selectedActionId !== undefined
  ) {
    // A selected action can be "always allow" (OpenCode, ACP), which outlives this one request.
    return deny("an approval that rewrites input or picks an action is not auto-approved");
  }
  // Relative operands are judged only for a worker this daemon launched with its shell cwd pinned.
  const pinned = local && target.cwdPinned;
  const verdict = classifyWorkerRequest(pending, workspaceRoot, target.cwd, pinned);
  if (!verdict.allow) return deny(`worker request: ${verdict.reason}`);
  // The classifier read paths as text. On the Bot's own host, resolve symlinks so a link inside
  // the worktree that points outside it cannot carry an edit or a read out.
  for (const candidate of verdict.paths) {
    if (!(await isCandidateInGrant({ local, grantDirectory: workspaceRoot, candidate }))) {
      return deny("worker request: a path leaves the worktree");
    }
  }
  return {
    allow: true,
    ...base,
    detail: {
      ...base.detail,
      requestId,
      behavior: "allow",
      request: pending.name,
      approved: summarizeRequest(pending),
    },
  };
}

function summarizeRequest(request: WorkerPermissionRequest): string {
  const value =
    request.detail?.command ??
    request.input?.command ??
    request.detail?.filePath ??
    request.input?.file_path;
  return typeof value === "string" ? value.slice(0, 300) : request.name;
}

/** The grants that may approve anything: a stored grant on a root or home directory approves nothing. */
async function usableGrants(
  grants: BotAutonomyGrant[],
  localServerId: string,
): Promise<BotAutonomyGrant[]> {
  const home = await resolveLocalPath(os.homedir()).catch(() => os.homedir());
  const usable: BotAutonomyGrant[] = [];
  for (const grant of grants) {
    const local = grant.serverId === localServerId;
    if (!(await isGrantTooBroad({ local, directory: grant.directory, home }))) usable.push(grant);
  }
  return usable;
}

/** Decides one permission request raised by the Bot agent. The caller has already proven it is the Bot. */
export async function decideBotCall(input: DecideInput): Promise<AutonomyDecision> {
  const tool = alpToolName(input.permissionName);
  if (!tool) return deny("not an Alp tool call");
  if (input.grants.length === 0) return deny("no active grant");
  const grants = await usableGrants(input.grants, input.resolvers.localServerId);
  if (grants.length === 0) return deny("no grant names a project directory");
  input = { ...input, grants };
  const serverId = str(input.input.serverId) ?? input.resolvers.localServerId;
  switch (tool) {
    case "create_workspace":
      return decideWorkspaceCreate(input, serverId);
    case "create_agent":
      return decideAgentCreate(input, serverId);
    case "send_agent_prompt":
    case "respond_to_permission":
      return decideOwnedAgent(input, serverId, tool);
    default:
      return deny(`${tool} is not in the grant`);
  }
}
