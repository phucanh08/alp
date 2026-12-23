import { useCallback } from "react";

import type { HostRuntimeAgentDirectoryStatus } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { getDictationSetup } from "@/dictation/dictation-setup";
import { getVoiceReadinessState } from "@/utils/server-info-capabilities";

function isLegacyDictationReady(agentDirectoryStatus: HostRuntimeAgentDirectoryStatus): boolean {
  return (
    agentDirectoryStatus === "ready" ||
    agentDirectoryStatus === "revalidating" ||
    agentDirectoryStatus === "error_after_ready"
  );
}

export function useIsDictationReady({
  serverId,
  isConnected,
  agentDirectoryStatus,
}: {
  serverId: string;
  isConnected: boolean;
  agentDirectoryStatus: HostRuntimeAgentDirectoryStatus;
}): boolean {
  const dictationCapabilityEnabled = useSessionStore(
    useCallback(
      (state) => {
        const serverInfo = state.sessions[serverId]?.serverInfo ?? null;
        const readiness = getVoiceReadinessState({ serverInfo, mode: "dictation" });
        if (!readiness) return null;
        // A press on a host where dictation awaits opt-in offers to turn it on.
        return readiness.enabled || getDictationSetup(serverInfo) !== null;
      },
      [serverId],
    ),
  );

  if (!isConnected) {
    return false;
  }

  return dictationCapabilityEnabled ?? isLegacyDictationReady(agentDirectoryStatus);
}
