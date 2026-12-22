import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  selectAutonomyGrantRows,
  selectAutonomyProjects,
  type AutonomyGrantRow,
  type AutonomyProjectChoice,
} from "./bot-autonomy";

function useHostLabels(): ReadonlyMap<string, string> {
  const hosts = useHosts();
  return useMemo(() => new Map(hosts.map((host) => [host.serverId, host.label])), [hosts]);
}

/** The projects the user can grant. Selects the store's own `sessions` and derives in `useMemo`. */
export function useAutonomyProjects(): AutonomyProjectChoice[] {
  const sessions = useSessionStore((state) => state.sessions);
  const hostLabels = useHostLabels();
  return useMemo(() => selectAutonomyProjects({ sessions, hostLabels }), [sessions, hostLabels]);
}

export interface BotAutonomyController {
  supported: boolean;
  rows: AutonomyGrantRow[];
  error: string | null;
  grant: (input: {
    serverId: string;
    directory: string;
    expiresInMs: number | null;
  }) => Promise<boolean>;
  revoke: (grantId: string) => Promise<void>;
}

/**
 * Grants live on the daemon the Bot runs on, so every call goes to that host. Only the user's tap
 * reaches `grant`; the Bot has no tool for it.
 */
export function useBotAutonomy(botServerId: string | null, botId: string): BotAutonomyController {
  const supported = useHostFeature(botServerId, "botAutonomy");
  // A host with several Bots keeps a list of grants per Bot; an older one has no ids to send.
  const severalBots = useHostFeature(botServerId, "bots");
  const botIdRef = useRef(severalBots ? botId : undefined);
  botIdRef.current = severalBots ? botId : undefined;
  const hostLabels = useHostLabels();
  const [grants, setGrants] = useState<readonly BotAutonomyGrant[]>([]);
  const [error, setError] = useState<string | null>(null);
  const serverRef = useRef(botServerId);
  serverRef.current = botServerId;

  const clientFor = useCallback(() => {
    const serverId = serverRef.current;
    return serverId ? getHostRuntimeStore().getClient(serverId) : null;
  }, []);

  const refresh = useCallback(async () => {
    const client = clientFor();
    if (!client) return;
    try {
      setGrants(await client.listBotAutonomyGrants({ botId: botIdRef.current }));
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [clientFor]);

  useEffect(() => {
    if (!supported) {
      setGrants([]);
      return;
    }
    void refresh();
  }, [supported, botServerId, botId, severalBots, refresh]);

  const grant = useCallback<BotAutonomyController["grant"]>(
    async (input) => {
      const client = clientFor();
      if (!client) return false;
      try {
        await client.createBotAutonomyGrant({ ...input, botId: botIdRef.current });
        await refresh();
        return true;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
    },
    [clientFor, refresh],
  );

  const revoke = useCallback(
    async (grantId: string) => {
      const client = clientFor();
      if (!client) return;
      try {
        await client.revokeBotAutonomyGrant(grantId);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
      await refresh();
    },
    [clientFor, refresh],
  );

  const rows = useMemo(() => selectAutonomyGrantRows({ grants, hostLabels }), [grants, hostLabels]);
  return { supported, rows, error, grant, revoke };
}
