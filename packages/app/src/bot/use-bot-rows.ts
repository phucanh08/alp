import { useMemo } from "react";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { BotCopy } from "./bot-copy";
import { selectNeedsYouRows, type NeedsYouRow } from "./bot-needs-you";
import { selectWorkingRows, type WorkingRow } from "./bot-working";

type SessionsSnapshot = Parameters<typeof selectNeedsYouRows>[0]["sessions"];

// Select the store's own `sessions` record and derive in `useMemo`. A selector that builds new
// per-host objects never compares equal (even under useShallow) and loops the render (React #185).
function useSessions(): SessionsSnapshot {
  return useSessionStore((state) => state.sessions);
}

function useHostLabels(): ReadonlyMap<string, string> {
  const hosts = useHosts();
  return useMemo(() => new Map(hosts.map((host) => [host.serverId, host.label])), [hosts]);
}

/** The agents on every host that wait for the user, from the data the session store already holds. */
export function useNeedsYouRows(copy: BotCopy): NeedsYouRow[] {
  const sessions = useSessions();
  const hostLabels = useHostLabels();
  const untitled = copy.needsYou.untitled;
  return useMemo(
    () => selectNeedsYouRows({ sessions, hostLabels, untitled }),
    [sessions, hostLabels, untitled],
  );
}

/** The workers of one Bot on every host. */
export function useWorkingRows(copy: BotCopy, botId: string, botServerId?: string): WorkingRow[] {
  const sessions = useSessions();
  const hostLabels = useHostLabels();
  const untitled = copy.working.untitled;
  return useMemo(
    () => selectWorkingRows({ sessions, hostLabels, untitled, botId, botServerId }),
    [sessions, hostLabels, untitled, botId, botServerId],
  );
}
