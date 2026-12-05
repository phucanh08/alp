import { PARENT_AGENT_ID_LABEL } from "@alp/protocol/agent-labels";
import type { AgentCallerPolicy } from "../../agent/agent-caller-policy.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentMessageDelivery } from "../../agent/agent-messages/index.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { createAgentCommand } from "../../agent/create-agent/create.js";
import { resolveRequiredProviderModel } from "../../agent/mcp-shared.js";
import type { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import type {
  ChildRequest,
  ChildState,
  TurnOutcome,
  WorkflowHost,
  WorkflowNotice,
} from "./host.js";
import { UTRACODE_RUN_LABEL } from "../opt-in.js";
import type { ListedModel, ModelCatalog } from "./model-resolver.js";

export interface DaemonWorkflowHostDependencies {
  serverId: string;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  providerSnapshotManager: Pick<ProviderSnapshotManager, "getSnapshot" | "listModels">;
  agentMessages: () => AgentMessageDelivery;
  createAgent: (
    input: Parameters<typeof createAgentCommand>[1],
  ) => ReturnType<typeof createAgentCommand>;
  /** The permission policy of the agent that runs the workflow. */
  callerPolicy: (callerAgentId: string) => AgentCallerPolicy;
}

/** The daemon's provider catalog as the model resolver sees it. */
export function createDaemonModelCatalog(
  providerSnapshotManager: Pick<ProviderSnapshotManager, "getSnapshot" | "listModels">,
): ModelCatalog {
  return {
    async listModels(provider): Promise<ListedModel[]> {
      return await providerSnapshotManager.listModels({ provider, wait: true });
    },
    async availableProviders() {
      const { records } = providerSnapshotManager.getSnapshot();
      if (!records.length) return undefined;
      return new Set(
        records
          // A provider still loading is not a problem; listModels waits for it.
          .filter(
            ({ entry }) =>
              entry.enabled && entry.status !== "unavailable" && entry.status !== "error",
          )
          .map(({ entry }) => entry.provider),
      );
    },
  };
}

/** Runs workflow agents on the daemon itself, with no plugin runtime involved. */
export function createDaemonWorkflowHost(deps: DaemonWorkflowHostDependencies): WorkflowHost {
  const { agentManager, agentStorage } = deps;

  async function createChild(request: ChildRequest): Promise<{ id: string }> {
    const provider = resolveRequiredProviderModel(request.providerModel).provider;
    // The same ceiling `create_agent` enforces: a workflow agent is never more permissive than its creator.
    await deps.callerPolicy(request.parentId).assertWithinCeiling({
      provider,
      cwd: undefined,
      modeId: request.modeId,
      inheritedProviderOptions: undefined,
      providerOptions: undefined,
      inheritFromSameProvider: true,
    });
    const caller = agentManager.getAgent(request.parentId);
    const inheritedOptions =
      caller?.provider === provider ? (caller.config?.providerOptions ?? {}) : {};
    const providerOptions = { ...inheritedOptions, ...request.providerOptions };
    const inherited = Object.keys(providerOptions).length ? { providerOptions } : {};
    const { snapshot } = await deps.createAgent({
      kind: "mcp",
      provider: request.providerModel,
      title: request.title,
      initialPrompt: request.prompt,
      config: { ...inherited, systemPrompt: request.systemPrompt },
      workspaceId: request.workspaceId,
      thinking: request.thinkingOptionId,
      labels: { ...request.labels, "paseo.parent-server-id": deps.serverId },
      mode: request.modeId,
      promptFailure: "throw",
      // The runner watches its own children and reports one result for the whole run.
      notifyOnFinish: false,
      background: true,
      detached: false,
      callerAgentId: request.parentId,
      callerContext: null,
    });
    return { id: snapshot.id };
  }

  async function awaitTurn(
    id: string,
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<TurnOutcome> {
    const stop = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop.abort();
    }, options.timeoutMs);
    const onAbort = () => stop.abort();
    options.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await agentManager.waitForAgentEvent(id, { signal: stop.signal });
      if (result.permission) return { status: "permission", lastMessage: result.lastMessage };
      const error = agentManager.getAgent(id)?.lastError;
      return result.status === "error" || result.status === "closed"
        ? { status: "error", lastMessage: result.lastMessage, error }
        : { status: "idle", lastMessage: result.lastMessage, error };
    } catch (error) {
      if (timedOut) return { status: "timeout", lastMessage: null };
      if (options.signal.aborted) return { status: "error", lastMessage: null, error: "aborted" };
      return { status: "error", lastMessage: null, error: String(error) };
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
    }
  }

  async function childState(id: string): Promise<ChildState | undefined> {
    const live = agentManager.getAgent(id);
    if (live) {
      return {
        archived: false,
        closed: live.lifecycle === "closed",
        lastError: live.lastError,
        usage: live.lastUsage,
        pendingPermissions: [...live.pendingPermissions.values()].map((request) => ({
          id: request.id,
          name: request.name,
        })),
      };
    }
    const stored = await agentStorage.get(id);
    return stored
      ? { archived: Boolean(stored.archivedAt), closed: true, pendingPermissions: [] }
      : undefined;
  }

  async function sendFollowUp(id: string, text: string, signal: AbortSignal): Promise<void> {
    const receipt = await deps.agentMessages().enqueue({
      recipientId: id,
      text,
      unarchive: false,
    });
    await Promise.race([
      receipt.dispatched,
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    ]);
  }

  async function notify(notice: WorkflowNotice): Promise<void> {
    const sourceAgentId = notice.sourceAgentId ?? notice.recipientId;
    await deps.agentMessages().enqueue({
      recipientId: notice.recipientId,
      ...(notice.messageId ? { messageId: notice.messageId } : {}),
      text: notice.text,
      source:
        notice.event === "permission-required"
          ? { kind: "agent-notification", agentId: sourceAgentId, event: notice.event }
          : { kind: "agent-message", agentId: sourceAgentId, title: "UtraCode" },
      unarchive: false,
    });
  }

  return {
    createChild,
    awaitTurn,
    childState,
    sendFollowUp,
    notify,
    async archive(id) {
      await agentManager.archiveAgentForClient(id);
    },
    agentsOfRun(runId) {
      return agentManager
        .listAgents()
        .filter((agent) => agent.labels?.[UTRACODE_RUN_LABEL] === runId)
        .map((agent) => agent.id);
    },
    async lineage(agentId) {
      const live = agentManager.getAgent(agentId);
      const stored = live ? undefined : await agentStorage.get(agentId);
      const labels = live?.labels ?? stored?.labels;
      const workspaceId = live?.workspaceId ?? stored?.workspaceId ?? undefined;
      if (!live && !stored) return undefined;
      return { workspaceId, parentId: labels?.[PARENT_AGENT_ID_LABEL] };
    },
    ...createDaemonModelCatalog(deps.providerSnapshotManager),
  };
}
