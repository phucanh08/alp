import { useEffect, useMemo, useRef } from "react";
import { useSessionStore } from "@/stores/session-store";
import { whenBotProfileHydrated, useBotProfileStore } from "@/stores/bot-profile-store";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { hostSupportsFeature } from "@/runtime/host-features";
import { findBotAgent, hasBotMetadata } from "./bot-agent";
import { resolveBotDirectoryByHost } from "./bot-workspace-filter";
import { botSyncTarget, resolveBotHost, type BotHostChoice } from "./bot-host";
import { syncBotProfile, type BotMemoryClient } from "./bot-host-memory";
import { botMemoryLayoutForHost } from "./bot-memory-layout";
import { shouldRefreshBotMemory } from "./bot-memory-refresh";
import { BOT_DIRECTORY_NAME, ensureBotDirectory, type BotAgentClient } from "./start-bot-agent";

const SEPARATOR = "\u0000";

/** Hosts whose memory is being read right now, shared by every mounted sync hook. */
const inFlight = new Set<string>();

type HostClient = NonNullable<ReturnType<ReturnType<typeof getHostRuntimeStore>["getClient"]>>;

/** Reads the Bot's memory on one host into this profile; local identity fills an unnamed host. */
async function loadBotProfile(target: string, client: HostClient): Promise<void> {
  // The directory this device remembers comes from storage: ask the host only when it is not there.
  await whenBotProfileHydrated();
  const directory = await ensureBotDirectory({
    client: client as Pick<BotAgentClient, "createProjectDirectory">,
    remembered: useBotProfileStore.getState().directoryByHost[target] ?? null,
    remember: (path) => useBotProfileStore.getState().setDirectory(target, path),
  });
  const local = useBotProfileStore.getState();
  const result = await syncBotProfile({
    client: client as BotMemoryClient,
    directory,
    local: { name: local.name, icon: local.icon, iconDecided: local.iconDecided },
    layout: botMemoryLayoutForHost(target),
  });
  if (result.source === "host") useBotProfileStore.getState().applyHostProfile(result.profile);
}

function basename(path: string): string {
  return (
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() ?? ""
  );
}

type Sessions = ReturnType<typeof useSessionStore.getState>["sessions"];

function hostsWithBotIn(sessions: Sessions): string[] {
  const found: string[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    const hasAgent = findBotAgent(session.agents.values()) !== null;
    const hasDirectory =
      !hasAgent &&
      [...session.workspaces.values()].some(
        (workspace) => basename(workspace.workspaceDirectory) === BOT_DIRECTORY_NAME,
      );
    if (hasAgent || hasDirectory) found.push(serverId);
  }
  return found;
}

function hostsWithAnyBotAgentIn(sessions: Sessions): string[] {
  const found: string[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const agent of session.agents.values()) {
      if (hasBotMetadata(agent)) {
        found.push(serverId);
        break;
      }
    }
  }
  return found;
}

function hostsWithBotsFeatureIn(sessions: Sessions): string[] {
  return Object.entries(sessions)
    .filter(([, session]) => hostSupportsFeature(session.serverInfo, "bots"))
    .map(([serverId]) => serverId);
}

function useStableIds(select: (state: { sessions: Sessions }) => string[]): string[] {
  const key = useSessionStore((state) => select(state).join(SEPARATOR));
  return useMemo(() => (key ? key.split(SEPARATOR) : []), [key]);
}

/** Hosts holding a live Bot agent or a workspace in a directory named like the Bot's. */
export function useHostsWithBot(): string[] {
  return useStableIds((state) => hostsWithBotIn(state.sessions));
}

/** Hosts that hold the agent of any Bot, so a Bot that is not the default one still marks its host. */
function useHostsWithAnyBotAgent(): string[] {
  return useStableIds((state) => hostsWithAnyBotAgentIn(state.sessions));
}

/** Connected-or-not hosts that report `server_info.features.bots`, as one stable string. */
export function useHostsWithBotsFeature(): string[] {
  return useStableIds((state) => hostsWithBotsFeatureIn(state.sessions));
}

function inHostOrder(hosts: readonly { serverId: string }[], ids: readonly string[]): string[] {
  return hosts.map((host) => host.serverId).filter((id) => ids.includes(id));
}

/**
 * Which host the Bot lives on: the one answer for every place that shows a Bot (see
 * `resolveBotHost`). A host the app no longer has drops the pin, so the Bot can move to another.
 */
export function useBotHost(): BotHostChoice {
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const withBot = useHostsWithBot();
  const withAnyBotAgent = useHostsWithAnyBotAgent();
  const withBotsFeature = useHostsWithBotsFeature();
  const remembered = useBotProfileStore((state) => state.directoryByHost);
  const pinned = useBotProfileStore((state) => state.botHostId);
  const connection = hosts
    .map((host) => `${host.serverId}:${isHostRuntimeConnected(runtime.getSnapshot(host.serverId))}`)
    .join(SEPARATOR);
  const resolved = useMemo(
    () =>
      resolveBotHost({
        hosts: hosts.map((host) => ({
          serverId: host.serverId,
          connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
        })),
        pinned,
        // Preference order: a directory this profile remembered, a host with a Bot agent or
        // directory, any Bot agent. Each tier in the app's host order, never the store's.
        known: [
          ...inHostOrder(hosts, Object.keys(remembered)),
          ...inHostOrder(hosts, withBot),
          ...inHostOrder(hosts, withAnyBotAgent),
        ],
        featured: withBotsFeature,
      }),
    // `connection` stands for the hosts' live state, which the runtime snapshot hides from deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connection, hosts, pinned, remembered, runtime, withAnyBotAgent, withBot, withBotsFeature],
  );
  return resolved;
}

/**
 * The Bot's host read once, at the moment of a tap. Places that need it only then (a task row of a
 * Main's list) use this and so do not scan every session on every render; the answer is the same
 * as `useBotHost`.
 */
export function getBotHostNow(): BotHostChoice {
  const runtime = getHostRuntimeStore();
  const hosts = runtime.getHosts().map((host) => ({
    serverId: host.serverId,
    connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
  }));
  const { sessions } = useSessionStore.getState();
  const profile = useBotProfileStore.getState();
  return resolveBotHost({
    hosts,
    pinned: profile.botHostId,
    known: [
      ...inHostOrder(hosts, Object.keys(profile.directoryByHost)),
      ...inHostOrder(hosts, hostsWithBotIn(sessions)),
      ...inHostOrder(hosts, hostsWithAnyBotAgentIn(sessions)),
    ],
    featured: hostsWithBotsFeatureIn(sessions),
  });
}

/**
 * Keeps this app profile's name and icon in step with the Bot's memory on the host, so a new
 * device shows the configured Bot and does not run naming again. Mount it wherever the Bot's
 * identity shows. `explicit` is the Bot screen, which reads the memory even on a host that has no
 * Bot yet so onboarding can tell "unnamed" from "not loaded"; `pending` is true until it can.
 */
export function useBotHostSync(options: { explicit: boolean }): {
  pending: boolean;
  /** The host the Bot lives on, with or without a live Bot agent; null when none is connected. */
  serverId: string | null;
  /** The host that holds the Bot (and its grants) even while it is offline; never another host. */
  ownerServerId: string | null;
} {
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const choice = useBotHost();
  const hostSync = useBotProfileStore((state) => state.hostSync);
  const attempted = useRef(new Set<string>());

  const target = botSyncTarget(
    choice,
    hosts.map((host) => ({
      serverId: host.serverId,
      connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
    })),
    options.explicit,
  );
  const status = target ? hostSync[target] : undefined;

  useEffect(() => {
    if (!target || status === "loading" || status === "ready") return;
    if (status === "failed" && attempted.current.has(target)) return;
    const client = runtime.getClient(target);
    if (!client) return;
    if (inFlight.has(target)) return;
    if (useBotProfileStore.getState().hostSync[target] === "loading") return;
    attempted.current.add(target);
    inFlight.add(target);
    useBotProfileStore.getState().setHostSync(target, "loading");
    void loadBotProfile(target, client)
      .then(() => useBotProfileStore.getState().setHostSync(target, "ready"))
      .catch((error: unknown) => {
        console.warn("[Bot] Could not sync the Bot's memory", error);
        useBotProfileStore.getState().setHostSync(target, "failed");
      })
      .finally(() => inFlight.delete(target));
  }, [runtime, status, target]);

  // The Bot edits MEMORY.md itself (a rename, a new icon), so re-read it when a Bot turn ends.
  // The refresh keeps the "ready" status: the screen must not fall back to its loading state.
  const botStatus = useSessionStore((state) => {
    if (!target) return null;
    const agents = state.sessions[target]?.agents;
    return agents ? (findBotAgent(agents.values())?.status ?? null) : null;
  });
  const previousBotStatus = useRef(botStatus);
  useEffect(() => {
    const previous = previousBotStatus.current;
    previousBotStatus.current = botStatus;
    if (!target || status !== "ready" || !shouldRefreshBotMemory(previous, botStatus)) return;
    if (inFlight.has(target)) return;
    const client = runtime.getClient(target);
    if (!client) return;
    inFlight.add(target);
    void loadBotProfile(target, client)
      .catch((error: unknown) => console.warn("[Bot] Could not refresh the Bot's memory", error))
      .finally(() => inFlight.delete(target));
  }, [botStatus, runtime, status, target]);

  // Pending covers the beat before the effect starts, so a screen never flashes onboarding.
  return {
    pending: target !== null && status !== "ready" && status !== "failed",
    serverId: target,
    ownerServerId: choice.serverId ?? target,
  };
}

/**
 * Each host's Bot directory, from facts the host itself holds: the working directory of a live Bot
 * agent, else the directory this profile resolved from the host. The sidebar hides these
 * directories, so a device that never opened the Bot still hides it.
 */
export function useBotDirectoryByHost(): Record<string, string> {
  const remembered = useBotProfileStore((state) => state.directoryByHost);
  const agentKey = useSessionStore((state) => {
    const found: string[] = [];
    for (const [serverId, session] of Object.entries(state.sessions)) {
      const bot = findBotAgent(session.agents.values());
      if (bot) found.push(`${serverId}${SEPARATOR}${bot.cwd}`);
    }
    return found.join(SEPARATOR + SEPARATOR);
  });
  return useMemo(() => {
    const fromAgents: Record<string, string> = {};
    for (const entry of agentKey ? agentKey.split(SEPARATOR + SEPARATOR) : []) {
      const [serverId, cwd] = entry.split(SEPARATOR);
      if (serverId && cwd) fromAgents[serverId] = cwd;
    }
    return resolveBotDirectoryByHost(remembered, fromAgents);
  }, [agentKey, remembered]);
}

/** Once a Bot's chat is open on a host, the Bot stays there whatever else connects or drops. */
export function usePinBotHost(serverId: string | null): void {
  useEffect(() => {
    if (serverId) useBotProfileStore.getState().setBotHost(serverId);
  }, [serverId]);
}
