import type { BotProfile } from "@alp/protocol/bots";
import { useBotListStore } from "@/stores/bot-list-store";
import { refreshBotList, type BotListClient } from "./bot-list";

/** What the sync needs of `client.observeBotProfiles()`: the observer callbacks and a release. */
export interface BotListObservation {
  subscribe(observer: {
    snapshot(snapshot: unknown): void;
    update(message: { type: string; payload?: unknown }): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

/** The slice of the daemon client the list sync needs. */
export interface BotListSyncClient extends BotListClient {
  observeBotProfiles(): BotListObservation;
}

interface ActiveSync {
  client: BotListSyncClient;
  references: number;
  stop: () => void;
}

const active = new Map<string, ActiveSync>();

/**
 * Subscribe first, then list: the subscription's `snapshot` runs the first time and after every
 * reconnect (changes made while the connection was down are not replayed), and reads the list; an
 * update replaces it. A failed subscription leaves the list to the reads `useBotList` makes.
 */
function startSync(serverId: string, client: BotListSyncClient, onDead: () => void): () => void {
  let observation: BotListObservation;
  try {
    observation = client.observeBotProfiles();
  } catch (error) {
    console.warn("[Bot] Could not follow the Bot list", error);
    onDead();
    return () => {};
  }
  const stop = observation.subscribe({
    snapshot: () => void refreshBotList(serverId, client),
    update: (message) => {
      if (message.type !== "bot.profiles.update") return;
      const { bots, botsDirectory } = message.payload as {
        bots: BotProfile[];
        botsDirectory?: string;
      };
      useBotListStore.getState().applyPushedBots(serverId, bots, botsDirectory ?? null);
    },
    error: (error) => {
      console.warn("[Bot] Following the Bot list stopped", error);
      onDead();
    },
  });
  return () => {
    stop();
    void observation.release().catch(() => undefined);
  };
}

/**
 * Keeps one host's Bot list following changes made elsewhere (the CLI, another device) for as
 * long as someone holds the returned release. Every `useBotList` shares one subscription; a new
 * client for the host (the connection was rebuilt) replaces the old one.
 */
export function acquireBotListSync(serverId: string, client: BotListSyncClient): () => void {
  let entry = active.get(serverId);
  if (entry && entry.client !== client) {
    entry.stop();
    entry = undefined;
  }
  if (!entry) {
    const created: ActiveSync = { client, references: 0, stop: () => {} };
    let dead = false;
    const onDead = () => {
      dead = true;
      if (active.get(serverId) === created) active.delete(serverId);
    };
    created.stop = startSync(serverId, client, onDead);
    if (!dead) active.set(serverId, created);
    entry = created;
  }
  entry.references += 1;
  const held = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.references -= 1;
    if (held.references > 0) return;
    held.stop();
    if (active.get(serverId) === held) active.delete(serverId);
  };
}
