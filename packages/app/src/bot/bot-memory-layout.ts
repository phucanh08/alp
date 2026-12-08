import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import type { BotMemoryLayout } from "./bot-memory";

/**
 * Where the Bot on `serverId` keeps its memory: `.alp/memory` on a host that reports
 * `botProjectMemory`, the old root files otherwise. An unknown host counts as old.
 */
export function botMemoryLayoutForHost(serverId: string): BotMemoryLayout {
  const serverInfo = useSessionStore.getState().sessions[serverId]?.serverInfo;
  return hostSupportsFeature(serverInfo, "botProjectMemory") ? "project" : "root";
}
