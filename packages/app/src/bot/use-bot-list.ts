import type { AgentLifecycleStatus } from "@alp/protocol/agent-lifecycle";
import type { BotProfile } from "@alp/protocol/bots";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useBotListStore, type BotListStatus } from "@/stores/bot-list-store";
import { useSessionStore } from "@/stores/session-store";
import { botIdOfAgent, DEFAULT_BOT_ID, hasBotMetadata } from "./bot-agent";
import { anyBotTurnEnded, refreshBotList, type BotListClient } from "./bot-list";
import { acquireBotListSync, type BotListSyncClient } from "./bot-list-sync";
import { useBotHost } from "./use-bot-host-sync";

export { useHostsWithBotsFeature, useBotHost } from "./use-bot-host-sync";

/** The host the Bot list belongs to; see `resolveBotHost`. */
export function useBotListHostId(): string | null {
  return useBotHost().serverId;
}

const SEPARATOR = "\u0000";
const EMPTY_BOTS: readonly BotProfile[] = [];

/** Each live Bot agent's status on one host, as one string so the selector stays stable. */
function useBotAgentStatuses(serverId: string | null): ReadonlyMap<string, AgentLifecycleStatus> {
  const key = useSessionStore((state) => {
    if (!serverId) return "";
    const agents = state.sessions[serverId]?.agents;
    if (!agents) return "";
    const found: string[] = [];
    for (const agent of agents.values()) {
      if (hasBotMetadata(agent) && !agent.archivedAt)
        found.push(`${agent.id}${SEPARATOR}${agent.status}`);
    }
    return found.join(SEPARATOR + SEPARATOR);
  });
  return useMemo(() => {
    const statuses = new Map<string, AgentLifecycleStatus>();
    for (const entry of key ? key.split(SEPARATOR + SEPARATOR) : []) {
      const [id, status] = entry.split(SEPARATOR);
      if (id && status) statuses.set(id, status as AgentLifecycleStatus);
    }
    return statuses;
  }, [key]);
}

export interface BotListController {
  /** The host the list belongs to, even while it is offline; null when no host holds a Bot. */
  serverId: string | null;
  /** The Bot host is connected now. */
  connected: boolean;
  /** False on a host without `server_info.features.bots`, which has just the one Bot. */
  supported: boolean;
  status: BotListStatus | "idle";
  /**
   * True once a read that started after this was mounted has finished for the current host. A list
   * cached from earlier may lack a Bot another device just made, so "this Bot is gone" waits for it.
   */
  settled: boolean;
  bots: readonly BotProfile[];
  refresh: () => Promise<void>;
}

/**
 * The Bots on the Bot host, read from the daemon and kept fresh: when the host connects, when this
 * is mounted, and after any Bot turn ends (a Bot renames itself in its own memory). Mount it
 * wherever the list shows; reads from several places share one request.
 */
export function useBotList(): BotListController {
  const { serverId, connected } = useBotHost();
  const supported = useHostFeature(serverId, "bots");
  const entry = useBotListStore((state) => (serverId ? state.byHost[serverId] : undefined));
  const statuses = useBotAgentStatuses(serverId);
  const previousStatuses = useRef(statuses);

  const refresh = useCallback(async () => {
    if (!serverId) return;
    const client = getHostRuntimeStore().getClient(serverId);
    if (client) await refreshBotList(serverId, client as BotListClient);
  }, [serverId]);

  const [settledFor, setSettledFor] = useState<string | null>(null);
  useEffect(() => {
    if (!serverId || !supported || !connected) return undefined;
    let live = true;
    void (async () => {
      await refresh();
      if (live) setSettledFor(serverId);
    })();
    return () => {
      live = false;
    };
  }, [connected, refresh, serverId, supported]);

  // A Bot added, edited or removed elsewhere (the CLI, another device) reaches the list at once.
  const followsChanges = useHostFeature(serverId, "botProfilesUpdate");
  useEffect(() => {
    if (!serverId || !supported || !connected || !followsChanges) return undefined;
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) return undefined;
    return acquireBotListSync(serverId, client as unknown as BotListSyncClient);
  }, [connected, followsChanges, serverId, supported]);

  useEffect(() => {
    const previous = previousStatuses.current;
    previousStatuses.current = statuses;
    if (serverId && supported && anyBotTurnEnded(previous, statuses)) void refresh();
  }, [refresh, serverId, statuses, supported]);

  return {
    serverId,
    connected,
    supported,
    status: supported && connected ? (entry?.status ?? "idle") : "idle",
    settled: serverId !== null && connected && settledFor === serverId,
    bots: supported && connected ? (entry?.bots ?? EMPTY_BOTS) : EMPTY_BOTS,
    refresh,
  };
}

/**
 * The directories of the Bots other than the first, per host: the daemon's list plus the working
 * directory of any live agent that carries a Bot tag, which covers a Bot created a moment ago on
 * a device that has not read the list yet. The sidebar hides them like the first Bot's directory.
 */
export function useOtherBotDirectoriesByHost(): Record<string, string[]> {
  const byHost = useBotListStore((state) => state.byHost);
  const agentKey = useSessionStore((state) => {
    const found: string[] = [];
    for (const [serverId, session] of Object.entries(state.sessions)) {
      for (const agent of session.agents.values()) {
        if (hasBotMetadata(agent) && botIdOfAgent(agent) !== DEFAULT_BOT_ID && agent.cwd) {
          found.push(`${serverId}${SEPARATOR}${agent.cwd}`);
        }
      }
    }
    return found.join(SEPARATOR + SEPARATOR);
  });
  return useMemo(() => {
    const result: Record<string, string[]> = {};
    const add = (serverId: string, directory: string) => {
      const list = (result[serverId] ??= []);
      if (!list.includes(directory)) list.push(directory);
    };
    for (const [serverId, entry] of Object.entries(byHost)) {
      for (const bot of entry.bots) {
        if (bot.id !== DEFAULT_BOT_ID) add(serverId, bot.directory);
      }
    }
    for (const entry of agentKey ? agentKey.split(SEPARATOR + SEPARATOR) : []) {
      const [serverId, cwd] = entry.split(SEPARATOR);
      if (serverId && cwd) add(serverId, cwd);
    }
    return result;
  }, [agentKey, byHost]);
}

/** Where each host says it keeps its Bots, once its list has been read. */
export function useBotsDirectoryByHost(): Record<string, string | null> {
  const byHost = useBotListStore((state) => state.byHost);
  return useMemo(() => {
    const result: Record<string, string | null> = {};
    for (const [serverId, entry] of Object.entries(byHost)) result[serverId] = entry.botsDirectory;
    return result;
  }, [byHost]);
}

/** One Bot's profile as the host last listed it; null before the first list or on a host that has none. */
export function useBotProfileOnHost(serverId: string | null, botId: string): BotProfile | null {
  return useBotListStore((state) =>
    serverId ? (state.byHost[serverId]?.bots.find((bot) => bot.id === botId) ?? null) : null,
  );
}
