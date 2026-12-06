import { router } from "expo-router";
import { useCallback } from "react";
import { generateDraftId, buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import {
  buildHostAgentDetailRoute,
  buildHostWorkspaceOpenRoute,
  buildNewWorkspaceRoute,
} from "@/utils/host-routes";
import { buildBotMetadata, findBotAgent } from "./bot-agent";

/**
 * Opens the Bot of the host the user is working on. The host is the active workspace's host.
 * With a Bot already on that host it reopens the same conversation; without one it opens a
 * draft in the active workspace, so provider and model are picked in the normal composer and
 * nothing is sent until the user writes it. The draft carries the Bot metadata, and the agent
 * created from it becomes the Bot.
 */
export function useOpenBot(): () => void {
  const selection = useActiveWorkspaceSelection();
  const serverId = selection?.serverId ?? null;
  const workspaceId = selection?.workspaceId ?? null;

  return useCallback(() => {
    if (!serverId || !workspaceId) {
      router.push(buildNewWorkspaceRoute());
      return;
    }

    const agents = useSessionStore.getState().sessions[serverId]?.agents;
    const bot = agents ? findBotAgent(agents.values()) : null;
    if (bot) {
      router.push(buildHostAgentDetailRoute(serverId, bot.id, bot.workspaceId ?? workspaceId));
      return;
    }

    const draftId = generateDraftId();
    useDraftStore.getState().patchDraftMetadata({
      draftKey: buildDraftStoreKey({ serverId, agentId: draftId, draftId }),
      patch: buildBotMetadata(),
    });
    router.push(buildHostWorkspaceOpenRoute(serverId, workspaceId, `draft:${draftId}`));
  }, [serverId, workspaceId]);
}
