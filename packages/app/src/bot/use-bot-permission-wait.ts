import { useMemo } from "react";
import { useSessionStore } from "@/stores/session-store";
import { botsAwaitingPermission } from "./bot-permission-wait";

const NONE: ReadonlySet<string> = new Set();

/** The Bots of one host that wait for the user to allow something, from the live agents. */
export function useBotsAwaitingPermission(serverId: string | null): ReadonlySet<string> {
  const agents = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.agents : undefined,
  );
  const pending = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.pendingPermissions : undefined,
  );
  return useMemo(
    () => (agents ? botsAwaitingPermission(agents.values(), pending?.values() ?? []) : NONE),
    [agents, pending],
  );
}
