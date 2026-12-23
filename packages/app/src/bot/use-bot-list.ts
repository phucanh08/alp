import type { AgentLifecycleStatus } from "@alp/protocol/agent-lifecycle";
import type { BotProfile } from "@alp/protocol/bots";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hostSupportsFeature, useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { useBotListStore, type BotListStatus } from "@/stores/bot-list-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore } from "@/stores/session-store";
import { botIdOfAgent, DEFAULT_BOT_ID, hasBotMetadata } from "./bot-agent";
import { anyBotTurnEnded, refreshBotList, type BotListClient } from "./bot-list";
import { useHostsWithBot } from "./use-bot-host-sync";

const SEPARATOR = "\u0000";
const EMPTY_BOTS: readonly BotProfile[] = [];

/** Hosts that hold the agent of any Bot, so a Bot that is not the default one still marks its host. */
function useHostsWithAnyBotAgent(): string[] {
  const key = useSessionStore((state) => {
    const found: string[] = [];
    for (const [serverId, session] of Object.entries(state.sessions)) {
      for (const agent of session.agents.values()) {
        if (hasBotMetadata(agent)) {
          found.push(serverId);
          break;
        }
      }
    }
    return found.join(SEPARATOR);
  });
  return useMemo(() => (key ? key.split(SEPARATOR) : []), [key]);
}

/** Connected-or-not hosts that report `server_info.features.bots`, as one stable string. */
export function useHostsWithBotsFeature(): string[] {
  const key = useSessionStore((state) => {
    const found: string[] = [];
    for (const [serverId, session] of Object.entries(state.sessions)) {
      if (hostSupportsFeature(session.serverInfo, "bots")) found.push(serverId);
    }
    return found.join(SEPARATOR);
  });
  return useMemo(() => (key ? key.split(SEPARATOR) : []), [key]);
}

/**
 * The host whose Bots the app lists: the one that already holds the Bot (a remembered host, or a
 * host with a Bot agent or directory), else the first connected host that keeps several Bots, so a
 * device that never opened the Bot still shows the Bots made elsewhere. Reading the list creates
 * nothing. A host that holds the Bots is never swapped for another while it is offline.
 */
export function useBotListHostId(): string | null {
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const withBot = useHostsWithBot();
  const withAnyBotAgent = useHostsWithAnyBotAgent();
  const withBotsFeature = useHostsWithBotsFeature();
  const remembered = useBotProfileStore((state) => state.directoryByHost);
  const botHostId = useBotProfileStore((state) => state.botHostId);
  const connection = hosts
    .map((host) => `${host.serverId}:${isHostRuntimeConnected(runtime.getSnapshot(host.serverId))}`)
    .join(SEPARATOR);
  return useMemo(() => {
    const known = [
      ...(botHostId ? [botHostId] : []),
      ...Object.keys(remembered),
      ...withBot,
      ...withAnyBotAgent,
    ];
    const connected = (serverId: string) => isHostRuntimeConnected(runtime.getSnapshot(serverId));
    const candidates = known.length > 0 ? known : withBotsFeature;
    return candidates.find((serverId) => connected(serverId)) ?? null;
    // `connection` stands for the hosts' live state, which the runtime snapshot hides from deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    botHostId,
    connection,
    hosts,
    remembered,
    runtime,
    withAnyBotAgent,
    withBot,
    withBotsFeature,
  ]);
}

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
  /** The host the list belongs to; null with no connected Bot host. */
  serverId: string | null;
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
  const serverId = useBotListHostId();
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
    if (!serverId || !supported) return undefined;
    let live = true;
    void (async () => {
      await refresh();
      if (live) setSettledFor(serverId);
    })();
    return () => {
      live = false;
    };
  }, [refresh, serverId, supported]);

  useEffect(() => {
    const previous = previousStatuses.current;
    previousStatuses.current = statuses;
    if (serverId && supported && anyBotTurnEnded(previous, statuses)) void refresh();
  }, [refresh, serverId, statuses, supported]);

  return {
    serverId,
    supported,
    status: supported ? (entry?.status ?? "idle") : "idle",
    settled: serverId !== null && settledFor === serverId,
    bots: supported ? (entry?.bots ?? EMPTY_BOTS) : EMPTY_BOTS,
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
