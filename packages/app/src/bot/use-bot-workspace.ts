import { useMemo } from "react";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { isBotOwnedDirectory } from "./bot-workspace-filter";

type BotWorkspaceCandidate = Pick<
  WorkspaceDescriptor,
  "id" | "workspaceDirectory" | "createdAt" | "archivingAt"
>;

function createdTime(workspace: BotWorkspaceCandidate): number {
  return workspace.createdAt?.getTime() ?? Number.POSITIVE_INFINITY;
}

/**
 * The workspace that holds a Bot's tabs: the oldest one at the Bot's directory, the one the daemon
 * gives each new Bot agent too. A daemon from before that rule made one per agent, so a Bot can
 * have several there; picking the oldest keeps its tabs in one place across `/clear` anyway.
 */
export function pickBotWorkspaceId(
  workspaces: Iterable<BotWorkspaceCandidate>,
  directory: string,
): string | null {
  let found: BotWorkspaceCandidate | null = null;
  for (const workspace of workspaces) {
    if (workspace.archivingAt) continue;
    if (!isBotOwnedDirectory(workspace.workspaceDirectory, [directory])) continue;
    if (
      !found ||
      createdTime(workspace) < createdTime(found) ||
      (createdTime(workspace) === createdTime(found) && workspace.id < found.id)
    ) {
      found = workspace;
    }
  }
  return found?.id ?? null;
}

/**
 * The Bot's workspace on its host, once the host is connected and has it. Null before the Bot's
 * first agent registered its directory: nothing is created just because the screen opened.
 */
export function useBotWorkspace(
  serverId: string | null,
  directory: string | null,
): WorkspaceRef | null {
  useDirectoryDemand(serverId);
  const connected = useHostRuntimeIsConnected(serverId ?? "");
  const workspaceId = useSessionStore((state) => {
    if (!serverId || !directory) return null;
    const workspaces = state.sessions[serverId]?.workspaces;
    return workspaces ? pickBotWorkspaceId(workspaces.values(), directory) : null;
  });
  return useMemo(
    () => (serverId && workspaceId && connected ? workspaceRef(serverId, workspaceId) : null),
    [connected, serverId, workspaceId],
  );
}
