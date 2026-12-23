import type { BotProfile } from "@alp/protocol/bots";
import type { AgentLifecycleStatus } from "@alp/protocol/agent-lifecycle";
import { useBotListStore } from "@/stores/bot-list-store";
import { DEFAULT_BOT_ID } from "./bot-agent";
import { shouldRefreshBotMemory } from "./bot-memory-refresh";

/** The slice of the daemon client the Bot list needs. */
export interface BotListClient {
  listBotProfiles(): Promise<{ bots: BotProfile[]; botsDirectory: string | null }>;
}

const inFlight = new Map<string, Promise<void>>();
const refreshAgain = new Set<string>();

/**
 * Reads the host's Bot profiles into the cache. A call while one is out does not start a second
 * request; it asks for one more read when the first lands, so a change made meanwhile is seen.
 * A failed read keeps the last good list and marks the host failed.
 */
export function refreshBotList(serverId: string, client: BotListClient): Promise<void> {
  const running = inFlight.get(serverId);
  if (running) {
    refreshAgain.add(serverId);
    return running;
  }
  const store = useBotListStore.getState();
  if (store.byHost[serverId]?.status !== "ready") store.setLoading(serverId);
  const run = (async () => {
    try {
      for (;;) {
        refreshAgain.delete(serverId);
        const editsBefore = useBotListStore.getState().edits[serverId] ?? 0;
        const { bots, botsDirectory } = await client.listBotProfiles();
        // An edit applied while this read was out (a Bot just made or removed) is newer than the
        // answer, which may predate it: read again instead of putting the old list back.
        if ((useBotListStore.getState().edits[serverId] ?? 0) !== editsBefore) continue;
        useBotListStore.getState().setBots(serverId, bots, botsDirectory);
        if (!refreshAgain.has(serverId)) return;
      }
    } catch (error) {
      console.warn("[Bot] Could not list the Bots", error);
      useBotListStore.getState().setFailed(serverId);
    } finally {
      inFlight.delete(serverId);
      refreshAgain.delete(serverId);
    }
  })();
  inFlight.set(serverId, run);
  return run;
}

/** The Bot with `botId` in a host's list, or null. */
export function findBotProfile(
  bots: readonly BotProfile[] | undefined,
  botId: string,
): BotProfile | null {
  return bots?.find((bot) => bot.id === botId) ?? null;
}

/**
 * The profile rows of a list in the Bots' order, with the default Bot first when the daemon left it
 * out (it never does, but the sidebar must not lose the Bot it always had).
 */
export function orderedBotIds(bots: readonly BotProfile[] | undefined): string[] {
  const ids = (bots ?? []).map((bot) => bot.id);
  return ids.includes(DEFAULT_BOT_ID) ? ids : [DEFAULT_BOT_ID, ...ids];
}

/**
 * True when any Bot's turn ended between two reads of `id:status` lines, so a Bot that renamed
 * itself in the chat shows its new name in the list.
 */
export function anyBotTurnEnded(
  previous: ReadonlyMap<string, AgentLifecycleStatus>,
  next: ReadonlyMap<string, AgentLifecycleStatus>,
): boolean {
  for (const [id, status] of next) {
    if (shouldRefreshBotMemory(previous.get(id) ?? null, status)) return true;
  }
  return false;
}

/**
 * What Settings > Sidebar > Bot shows. "single" is the name and icon fields the Bot always had: an
 * older host, no connected host, or a host whose list could not be read. "several" is the list
 * with Edit and Add. "loading" waits for the first answer so neither flashes in place of the other.
 */
export function botSettingsMode(list: {
  supported: boolean;
  serverId: string | null;
  status: "idle" | "loading" | "ready" | "failed";
  bots: readonly BotProfile[];
}): "single" | "several" | "loading" {
  if (!list.supported || list.serverId === null) return "single";
  if (list.status === "failed") return list.bots.length === 0 ? "single" : "several";
  return list.status === "ready" ? "several" : "loading";
}
