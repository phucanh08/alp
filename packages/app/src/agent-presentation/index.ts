import { useShallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { useProviderIcon } from "@/components/provider-icons";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { useSessionStore, selectAgentTurnPresentation, type Agent } from "@/stores/session-store";
import { countedBackgroundWork } from "@alp/protocol/agent-state-bucket";
import { deriveSidebarStateBucket, type SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { formatUpcomingTime } from "@/utils/upcoming-time";

export { resolveAgentLabel };

function formatProviderLabel(provider: Agent["provider"]): string {
  if (!provider) {
    return "Agent";
  }
  return provider
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type SessionAgents = ReturnType<typeof useSessionStore.getState>["sessions"][string];

function findAgent(session: SessionAgents | undefined, agentId: string): Agent | null {
  return session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId) ?? null;
}

type AgentDescriptorState = Omit<Parameters<typeof buildAgentDescriptor>[0], "icon">;

function selectAgentDescriptorState(
  session: SessionAgents | undefined,
  agentId: string,
): AgentDescriptorState {
  const agent = findAgent(session, agentId);
  return {
    provider: agent?.provider ?? "codex",
    title: agent?.title ?? null,
    status: agent?.status ?? null,
    backgroundWork: agent?.backgroundWork,
    waitingOn: agent?.waitingOn,
    pendingPermissionCount: agent?.pendingPermissions.length ?? 0,
    requiresAttention: agent?.requiresAttention ?? false,
    attentionReason: agent?.attentionReason ?? null,
    isTurnActive: selectAgentTurnPresentation(session, agentId).isActive,
  };
}

export function useAgentDescriptor(
  target: { kind: "agent"; agentId: string },
  context: { serverId: string },
): PanelDescriptor {
  useTranslation();
  const descriptorState = useSessionStore(
    useShallow((state) =>
      selectAgentDescriptorState(state.sessions[context.serverId], target.agentId),
    ),
  );
  const icon = useProviderIcon(descriptorState.provider, context.serverId);
  return buildAgentDescriptor({ ...descriptorState, icon });
}

/**
 * The running, waiting, needs-input or error state an agent's tab shows on its icon, for a tab
 * that stands for an agent without being its tab, such as a Bot's.
 */
export function selectAgentStatusBucket(
  session: SessionAgents | undefined,
  agentId: string,
): SidebarStateBucket | null {
  if (!findAgent(session, agentId)) return null;
  return resolveAgentStatusBucket(selectAgentDescriptorState(session, agentId));
}

function resolveAgentStatusBucket(input: AgentDescriptorState): SidebarStateBucket | null {
  if (!input.status) return null;
  return deriveSidebarStateBucket({
    status: input.isTurnActive ? "running" : input.status,
    backgroundWork: input.backgroundWork,
    waitingOn: input.waitingOn,
    pendingPermissionCount: input.pendingPermissionCount,
    requiresAttention: input.requiresAttention,
    attentionReason: input.attentionReason,
  });
}

/**
 * What a waiting agent waits on. It counts its own running background work plus the agents it
 * awaits, so with none of the first running, it is waiting on agents. A usage limit comes first:
 * until it resets, the rest cannot move the agent on.
 */
function describeWaiting(backgroundWork: Agent["backgroundWork"]): string {
  if (backgroundWork?.usageLimitResumesAt) {
    return i18n.t("message.backgroundWork.usageLimitPill", {
      time: formatUpcomingTime(new Date(backgroundWork.usageLimitResumesAt)),
    });
  }
  return countedBackgroundWork(backgroundWork) > 0
    ? i18n.t("message.backgroundWork.running")
    : i18n.t("message.waitingOnAgents");
}

export function buildAgentDescriptor(input: {
  provider: Agent["provider"];
  title: string | null;
  status: Agent["status"] | null;
  backgroundWork?: Agent["backgroundWork"];
  waitingOn?: Agent["waitingOn"];
  pendingPermissionCount: number;
  requiresAttention: boolean;
  attentionReason: Agent["attentionReason"];
  isTurnActive: boolean;
  icon: PanelDescriptor["icon"];
}): PanelDescriptor {
  const provider = input.provider;
  const label = resolveAgentLabel(input.title);
  const statusBucket = resolveAgentStatusBucket(input);

  return {
    label: label ?? "",
    subtitle:
      statusBucket === "waiting"
        ? describeWaiting(input.backgroundWork)
        : `${formatProviderLabel(provider)} agent`,
    tooltip: label ?? `${formatProviderLabel(provider)} agent`,
    titleState: label ? "ready" : "loading",
    icon: input.icon,
    statusBucket,
  };
}
