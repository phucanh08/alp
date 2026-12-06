import { router } from "expo-router";
import { useCallback } from "react";
import {
  buildDraftStoreKey,
  buildNewWorkspaceDraftKey,
  generateDraftId,
} from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import {
  buildHostAgentDetailRoute,
  buildHostWorkspaceOpenRoute,
  buildNewWorkspaceRoute,
} from "@/utils/host-routes";
import { BOT_METADATA_KEY, buildBotMetadata, resolveBotTarget } from "./bot-agent";

// Draft ids handed out and not yet sent. Memory only, like the draft metadata they point at.
const pendingWorkspaceDrafts = new Map<string, string>();
let pendingNewWorkspaceDraft: string | null = null;

function isBotDraftUnsent(draftKey: string): boolean {
  return useDraftStore.getState().metadataByDraftKey[draftKey]?.[BOT_METADATA_KEY] !== undefined;
}

function workspaceDraftKey(serverId: string, draftId: string): string {
  return buildDraftStoreKey({ serverId, agentId: draftId, draftId });
}

function tagDraft(draftKey: string): void {
  useDraftStore.getState().patchDraftMetadata({ draftKey, patch: buildBotMetadata() });
}

/**
 * Opens the Bot. With a Bot already on the host it reopens that conversation. Without one it
 * opens a draft carrying the Bot metadata, in the active workspace, or on the New workspace
 * screen (host and project picker) from Home. Nothing is sent until the user writes it, and the
 * agent created from the draft becomes the Bot. Clicking again reuses the pending draft.
 */
export function useOpenBot(): () => void {
  const selection = useActiveWorkspaceSelection();
  const serverId = selection?.serverId ?? null;
  const workspaceId = selection?.workspaceId ?? null;

  return useCallback(() => {
    const sessions = useSessionStore.getState().sessions;
    const agentsByServer = new Map(
      Object.entries(sessions).map(([id, session]) => [id, session.agents.values()] as const),
    );
    const target = resolveBotTarget({
      active: serverId && workspaceId ? { serverId, workspaceId } : null,
      agentsByServer,
      pendingWorkspaceDraftId: (id) => {
        const draftId = pendingWorkspaceDrafts.get(id);
        return draftId && isBotDraftUnsent(workspaceDraftKey(id, draftId)) ? draftId : null;
      },
      pendingNewWorkspaceDraftId: () =>
        pendingNewWorkspaceDraft &&
        isBotDraftUnsent(buildNewWorkspaceDraftKey(pendingNewWorkspaceDraft))
          ? pendingNewWorkspaceDraft
          : null,
      newDraftId: generateDraftId,
    });

    if (target.kind === "agent") {
      router.push(
        buildHostAgentDetailRoute(
          target.serverId,
          target.agentId,
          target.workspaceId ?? workspaceId ?? undefined,
        ),
      );
      return;
    }
    if (target.kind === "workspace-draft") {
      pendingWorkspaceDrafts.set(target.serverId, target.draftId);
      tagDraft(workspaceDraftKey(target.serverId, target.draftId));
      router.push(
        buildHostWorkspaceOpenRoute(target.serverId, target.workspaceId, `draft:${target.draftId}`),
      );
      return;
    }
    pendingNewWorkspaceDraft = target.draftId;
    tagDraft(buildNewWorkspaceDraftKey(target.draftId));
    router.push(buildNewWorkspaceRoute({ draftId: target.draftId }));
  }, [serverId, workspaceId]);
}
