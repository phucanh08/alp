import { useEffect, useMemo, useRef } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { findBotAgent } from "./bot-agent";
import { resolveBotDirectoryByHost } from "./bot-workspace-filter";
import { pickBotHost } from "./bot-host";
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

/** Hosts holding a live Bot agent or a workspace in a directory named like the Bot's. */
export function useHostsWithBot(): string[] {
  const key = useSessionStore((state) => {
    const found: string[] = [];
    for (const [serverId, session] of Object.entries(state.sessions)) {
      const hasAgent = findBotAgent(session.agents.values()) !== null;
      const hasDirectory =
        !hasAgent &&
        [...session.workspaces.values()].some(
          (workspace) => basename(workspace.workspaceDirectory) === BOT_DIRECTORY_NAME,
        );
      if (hasAgent || hasDirectory) found.push(serverId);
    }
    return found.join(SEPARATOR);
  });
  return useMemo(() => (key ? key.split(SEPARATOR) : []), [key]);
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
  const withBot = useHostsWithBot();
  const remembered = useBotProfileStore((state) => state.directoryByHost);
  const botHostId = useBotProfileStore((state) => state.botHostId);
  const hostSync = useBotProfileStore((state) => state.hostSync);
  const attempted = useRef(new Set<string>());
  const connection = hosts
    .map((host) => `${host.serverId}:${isHostRuntimeConnected(runtime.getSnapshot(host.serverId))}`)
    .join(SEPARATOR);

  const target = useMemo(
    () =>
      pickBotHost({
        hosts: hosts.map((host) => ({
          serverId: host.serverId,
          connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
        })),
        knownServerIds: [...withBot, ...Object.keys(remembered)],
        explicit: options.explicit,
      }),
    // `connection` stands for the hosts' live state, which the runtime snapshot hides from deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [connection, hosts, options.explicit, remembered, runtime, withBot],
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
    // A host this profile remembered as the Bot's outranks one that merely has a similar directory.
    ownerServerId: botHostId ?? Object.keys(remembered)[0] ?? withBot[0] ?? target,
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
