import type { AgentAddress } from "@alp/protocol/addresses";
import { getParentAddressFromLabels } from "@alp/protocol/agent-labels";
import type { ProviderOptions } from "@alp/protocol/agent-types";

import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import type { AgentMode, AgentOptionControl, AgentProvider } from "./agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "./agent-storage.js";
import { isBotAgentMetadata } from "./bot-tool-policy.js";
import {
  checkModeCeiling,
  formatModePrivilegeLabel,
  type AgentModePrivilege,
} from "./create-agent-mode.js";
import { applyProviderOptionsPatch } from "./option-controls.js";
import type { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import { AlpToolInputError } from "./tools/types.js";

// Wire label namespace shared with Paseo clients (paseo.parent-agent-id, paseo.schedule-id, ...); kept as-is.
const RESERVED_AGENT_LABEL_PREFIX = "paseo.";

export type AgentCallerLineage = "self" | "descendant" | "unrelated";

interface AgentRecordSummary {
  provider: AgentProvider;
  cwd: string;
  labels: Record<string, string>;
  metadata: Record<string, unknown> | undefined;
  modeId: string | null;
  providerOptions: ProviderOptions | undefined;
  controls: AgentOptionControl[] | undefined;
  availableModes: readonly AgentMode[] | undefined;
}

export interface LineageTarget {
  agentId: string;
  /** The target's host; omitted for this one. */
  serverId?: string;
  labels?: Record<string, string>;
  /** Labels of an ancestor on another host, which this daemon's storage does not have. */
  lookupLabels?: (address: AgentAddress) => Promise<Record<string, string> | undefined>;
}

/** An agent a caller creates, or a mode it gives an agent on another host. */
export interface ChildCeilingTarget {
  provider: AgentProvider;
  cwd?: string;
  /** Omitted on the caller's own provider, the child inherits the caller's mode. */
  modeId?: string;
  inheritedProviderOptions?: ProviderOptions;
  providerOptions?: ProviderOptions;
  availableModes?: readonly AgentMode[];
  /** The target runs on another host, so this host's catalog must not be loaded to rank it. */
  isRemote?: boolean;
}

export interface SelfModeChange {
  agentId: string;
  modeId?: string;
  featurePatch?: ProviderOptions;
}

export interface CreateAgentCallerPolicyInput {
  callerAgentId?: string;
  serverId?: string;
  agentManager: Pick<AgentManager, "getAgent" | "effectiveOptionsFor">;
  agentStorage: Pick<AgentStorage, "get">;
  providerSnapshotManager: Pick<ProviderSnapshotManager, "classifyMode" | "listModes">;
}

/**
 * The invariants the daemon owns for an agent calling Alp tools. Which providers, modes, and
 * other agents a caller may act on is the caller's harness decision, as it is for any shell tool.
 *
 * Two Alp callers keep a mode ceiling on what they create: UtraCode, whose Workers are never more
 * permissive than their creator, and the Bot, whose calls a user grant can answer with nobody
 * watching (docs/utracode.md, docs/bot.md).
 */
export interface AgentCallerPolicy {
  /** Rejects caller-supplied labels in the reserved `paseo.*` namespace. */
  assertMutableLabels(labels: Record<string, string> | undefined): void;

  /** Returns whether the target agent is a descendant of the caller (excluding self). */
  isDescendant(target: LineageTarget): Promise<boolean>;

  /** Rejects the action unless the target is a descendant of the caller (excluding self). */
  assertDescendant(target: LineageTarget, action: string): Promise<void>;

  /**
   * When the caller targets itself, rejects a mode or option change that is more permissive
   * than its current mode. Changes to other agents pass through, except the Bot's: it may only
   * change its own descendants, within its own mode.
   */
  assertSelfWithinCeiling(change: SelfModeChange): Promise<void>;

  /** Whether the caller is the Bot. */
  callerIsBot(): Promise<boolean>;

  /** Rejects a child more permissive than the caller. Enforced for whichever caller asks for it. */
  assertChildWithinCeiling(target: ChildCeilingTarget): Promise<void>;
}

function isReservedAgentLabel(label: string): boolean {
  return label.trim().toLowerCase().startsWith(RESERVED_AGENT_LABEL_PREFIX);
}

export async function resolveAgentLineage(input: {
  caller: AgentAddress;
  target: AgentAddress;
  targetLabels?: Record<string, string>;
  lookupLabels: (address: AgentAddress) => Promise<Record<string, string> | undefined>;
}): Promise<AgentCallerLineage> {
  if (
    input.target.serverId === input.caller.serverId &&
    input.target.agentId === input.caller.agentId
  ) {
    return "self";
  }
  const visited = new Set<string>([`${input.target.serverId}:${input.target.agentId}`]);
  let current = input.target;
  let labels = input.targetLabels ?? (await input.lookupLabels(current));
  while (labels) {
    const parent = getParentAddressFromLabels(labels, current.serverId);
    if (!parent) return "unrelated";
    if (parent.serverId === input.caller.serverId && parent.agentId === input.caller.agentId) {
      return "descendant";
    }
    const key = `${parent.serverId}:${parent.agentId}`;
    if (visited.has(key)) return "unrelated";
    visited.add(key);
    current = parent;
    labels = await input.lookupLabels(current);
  }
  return "unrelated";
}

function summarizeLiveAgent(agent: ManagedAgent): AgentRecordSummary {
  return {
    provider: agent.provider,
    cwd: agent.cwd,
    labels: agent.labels ?? {},
    metadata: agent.metadata,
    modeId: agent.currentModeId ?? agent.config?.modeId ?? null,
    providerOptions: agent.effectiveOptions ?? agent.config?.providerOptions,
    controls: agent.controls,
    availableModes: agent.availableModes,
  };
}

function summarizeStoredAgent(
  record: StoredAgentRecord,
  providerOptions: ProviderOptions | undefined,
): AgentRecordSummary {
  return {
    provider: record.provider,
    cwd: record.cwd,
    labels: record.labels,
    metadata: record.metadata,
    modeId: record.lastModeId ?? record.config?.modeId ?? null,
    providerOptions,
    controls: record.controls,
    availableModes: undefined,
  };
}

const OWNER_POLICY: AgentCallerPolicy = {
  assertMutableLabels() {},
  async isDescendant() {
    return true;
  },
  async assertDescendant() {},
  async assertSelfWithinCeiling() {},
  async callerIsBot() {
    return false;
  },
  async assertChildWithinCeiling() {},
};

export function createAgentCallerPolicy(input: CreateAgentCallerPolicyInput): AgentCallerPolicy {
  const { callerAgentId, agentManager, agentStorage, providerSnapshotManager } = input;
  if (!callerAgentId) return OWNER_POLICY;

  const localServerId = input.serverId ?? "self";
  const callerAddress: AgentAddress = { serverId: localServerId, agentId: callerAgentId };

  function effectiveOptions(
    provider: AgentProvider,
    own: ProviderOptions | undefined,
  ): ProviderOptions | undefined {
    const resolved = agentManager.effectiveOptionsFor(provider, own);
    return Object.keys(resolved).length > 0 ? resolved : undefined;
  }

  function applyEffectiveOptionPatch(
    provider: AgentProvider,
    currentEffective: ProviderOptions | undefined,
    patch: ProviderOptions | undefined,
  ): ProviderOptions | undefined {
    if (!patch) return currentEffective;
    const nonNull = Object.fromEntries(Object.entries(patch).filter(([, value]) => value != null));
    const resolved = agentManager.effectiveOptionsFor(provider, nonNull);
    const sent = Object.fromEntries(Object.keys(patch).map((key) => [key, resolved[key] ?? null]));
    const next = applyProviderOptionsPatch({ options: currentEffective, patch: sent });
    return Object.keys(next).length > 0 ? next : undefined;
  }

  async function lookupLocalAgent(agentId: string): Promise<AgentRecordSummary | null> {
    const live = agentManager.getAgent(agentId);
    if (live) return summarizeLiveAgent(live);
    const stored = await agentStorage.get(agentId);
    if (!stored) return null;
    return summarizeStoredAgent(
      stored,
      effectiveOptions(stored.provider, stored.config?.providerOptions ?? undefined),
    );
  }

  function classifyAgent(
    agent: AgentRecordSummary,
    overrides: {
      modeId?: string | null;
      providerOptions?: ProviderOptions;
      useDefaultModeFallback?: boolean;
    } = {},
  ): AgentModePrivilege {
    return providerSnapshotManager.classifyMode({
      provider: agent.provider,
      cwd: agent.cwd,
      modeId: overrides.modeId !== undefined ? overrides.modeId : agent.modeId,
      providerOptions:
        overrides.providerOptions !== undefined ? overrides.providerOptions : agent.providerOptions,
      controls: agent.controls,
      availableModes: agent.availableModes,
      useDefaultModeFallback: overrides.useDefaultModeFallback,
    });
  }

  function assertMutableLabels(labels: Record<string, string> | undefined): void {
    if (!labels) return;
    const reserved = Object.keys(labels).filter(isReservedAgentLabel);
    if (reserved.length > 0) {
      throw new AlpToolInputError(
        `Agent callers cannot write reserved Alp labels: ${reserved.join(", ")}`,
      );
    }
  }

  async function lineageOf(target: LineageTarget): Promise<AgentCallerLineage> {
    return resolveAgentLineage({
      caller: callerAddress,
      target: { serverId: target.serverId ?? localServerId, agentId: target.agentId },
      targetLabels: target.labels,
      lookupLabels: async (address) =>
        address.serverId === localServerId
          ? (await lookupLocalAgent(address.agentId))?.labels
          : target.lookupLabels?.(address),
    });
  }

  async function isDescendant(target: LineageTarget): Promise<boolean> {
    return (await lineageOf(target)) === "descendant";
  }

  async function assertDescendant(target: LineageTarget, action: string): Promise<void> {
    const lineage = await lineageOf(target);
    if (lineage === "self") {
      throw new AlpToolInputError(`Agent ${callerAgentId} cannot ${action} itself`);
    }
    if (lineage !== "descendant") {
      throw new AlpToolInputError(
        `Agent ${callerAgentId} is not allowed to ${action} agent ${target.agentId}: target must be a descendant agent`,
      );
    }
  }

  async function requireCaller(): Promise<{
    agent: AgentRecordSummary;
    privilege: AgentModePrivilege;
  }> {
    const agent = await lookupLocalAgent(callerAgentId!);
    if (!agent) throw new AlpToolInputError(`Agent ${callerAgentId} not found`);
    return { agent, privilege: classifyAgent(agent, { useDefaultModeFallback: true }) };
  }

  async function callerIsBot(): Promise<boolean> {
    return isBotAgentMetadata((await lookupLocalAgent(callerAgentId!))?.metadata);
  }

  async function assertTargetWithinCeiling(
    caller: AgentModePrivilege,
    target: Parameters<ProviderSnapshotManager["classifyMode"]>[0],
    options: { isRemote?: boolean } = {},
  ): Promise<void> {
    let privilege = providerSnapshotManager.classifyMode(target);
    // classifyMode reads only catalogs already loaded for this cwd, and plugin providers define no
    // static modes, so load the catalog before refusing a mode as unclassified.
    if (
      !options.isRemote &&
      privilege.rank === null &&
      !checkModeCeiling(caller, privilege).allowed
    ) {
      privilege = providerSnapshotManager.classifyMode({
        ...target,
        availableModes: await providerSnapshotManager.listModes({
          provider: target.provider,
          cwd: target.cwd,
          wait: true,
        }),
      });
    }
    const check = checkModeCeiling(caller, privilege);
    if (!check.allowed) throw new AlpToolInputError(check.reason);
  }

  async function assertSelfWithinCeiling(change: SelfModeChange): Promise<void> {
    if (change.agentId !== callerAgentId) {
      if (await callerIsBot()) await assertBotDescendantChange(change);
      return;
    }
    if (change.modeId === undefined && change.featurePatch === undefined) return;
    const { agent: caller, privilege: current } = await requireCaller();
    if (current.isUnattended) return;

    const providerOptions = applyEffectiveOptionPatch(
      caller.provider,
      caller.providerOptions,
      change.featurePatch,
    );
    if (change.modeId !== undefined) {
      const check = checkModeCeiling(
        current,
        classifyAgent(caller, { modeId: change.modeId, providerOptions }),
      );
      if (!check.allowed) throw new AlpToolInputError(check.reason);
      return;
    }
    if (classifyAgent(caller, { providerOptions }).isUnattended) {
      throw new AlpToolInputError(
        `Agent caller in mode '${formatModePrivilegeLabel(current)}' (${caller.provider}) cannot enable unattended options on itself`,
      );
    }
  }

  async function assertBotDescendantChange(change: SelfModeChange): Promise<void> {
    await assertDescendant({ agentId: change.agentId }, "change");
    if (change.modeId === undefined && change.featurePatch === undefined) return;
    const { agent: caller, privilege: current } = await requireCaller();
    if (current.isUnattended) return;
    const target = await lookupLocalAgent(change.agentId);
    if (!target) throw new AlpToolInputError(`Agent ${change.agentId} not found`);

    const providerOptions = applyEffectiveOptionPatch(
      target.provider,
      target.providerOptions,
      change.featurePatch,
    );
    if (change.modeId !== undefined) {
      await assertTargetWithinCeiling(current, {
        provider: target.provider,
        cwd: target.cwd,
        modeId: change.modeId,
        providerOptions,
        controls: target.controls,
        availableModes: target.availableModes,
      });
      return;
    }
    if (
      !classifyAgent(target).isUnattended &&
      classifyAgent(target, { providerOptions }).isUnattended
    ) {
      throw new AlpToolInputError(
        `Agent caller in mode '${formatModePrivilegeLabel(current)}' (${caller.provider}) cannot enable unattended options on '${target.provider}'`,
      );
    }
  }

  async function assertChildWithinCeiling(target: ChildCeilingTarget): Promise<void> {
    const { agent: caller, privilege: current } = await requireCaller();
    if (current.isUnattended) return;

    if (target.modeId === undefined && target.provider !== caller.provider) {
      throw new AlpToolInputError(
        `Pass an explicit mode in settings.modeId within the caller's mode ceiling when creating an agent on provider '${target.provider}' (caller is in '${formatModePrivilegeLabel(current)}' on '${caller.provider}'; providers without modes require the user or an unattended caller)`,
      );
    }
    const requested =
      target.inheritedProviderOptions || target.providerOptions
        ? applyProviderOptionsPatch({
            options: target.inheritedProviderOptions,
            patch: target.providerOptions ?? {},
          })
        : undefined;
    await assertTargetWithinCeiling(
      current,
      {
        provider: target.provider,
        cwd: target.cwd ?? caller.cwd,
        modeId: target.modeId ?? caller.modeId,
        providerOptions: effectiveOptions(target.provider, requested),
        availableModes: target.availableModes,
      },
      { isRemote: target.isRemote },
    );
  }

  return {
    assertMutableLabels,
    isDescendant,
    assertDescendant,
    assertSelfWithinCeiling,
    callerIsBot,
    assertChildWithinCeiling,
  };
}
