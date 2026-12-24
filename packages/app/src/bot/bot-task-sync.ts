import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { useBotTaskStore } from "@/stores/bot-task-store";

/** What the sync needs of `client.observeBotTasks()`: the observer callbacks and a release. */
export interface BotTaskObservation {
  subscribe(observer: {
    snapshot(snapshot: unknown): void;
    update(message: { type: string; payload?: unknown }): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

/** The slice of the daemon client the task sync needs. */
export interface BotTaskSyncClient {
  listBotTasks(): Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }>;
  observeBotTasks(): BotTaskObservation;
}

const inFlight = new Map<string, Promise<void>>();
const refreshAgain = new Set<string>();
/** The client of the newest call, so a read asked for after a reconnect uses the new connection. */
const latestClient = new Map<string, BotTaskSyncClient>();

/**
 * Reads the host's tasks into the store. A call while one is out asks for one more read, made with
 * the newest client, when the first ends: a read that fails is not the end of the request that came
 * after it. A read that an update overtook is read again, since its answer may predate the update.
 * A failed read keeps the last good list and says why.
 */
export function refreshBotTasks(serverId: string, client: BotTaskSyncClient): Promise<void> {
  latestClient.set(serverId, client);
  const running = inFlight.get(serverId);
  if (running) {
    refreshAgain.add(serverId);
    return running;
  }
  useBotTaskStore.getState().setLoading(serverId);
  const run = (async () => {
    try {
      for (;;) {
        refreshAgain.delete(serverId);
        const changesBefore = useBotTaskStore.getState().changes[serverId] ?? 0;
        try {
          const { tasks, queues } = await latestClient.get(serverId)!.listBotTasks();
          if ((useBotTaskStore.getState().changes[serverId] ?? 0) !== changesBefore) continue;
          useBotTaskStore.getState().setList(serverId, tasks, queues);
        } catch (error) {
          // Someone asked again while this read was out: that read still has to happen.
          if (refreshAgain.has(serverId)) continue;
          console.warn("[Bot] Could not list the tasks", error);
          useBotTaskStore
            .getState()
            .setFailed(serverId, error instanceof Error ? error.message : String(error));
          return;
        }
        if (!refreshAgain.has(serverId)) return;
      }
    } finally {
      inFlight.delete(serverId);
      refreshAgain.delete(serverId);
      latestClient.delete(serverId);
    }
  })();
  inFlight.set(serverId, run);
  return run;
}

interface ActiveSync {
  client: BotTaskSyncClient;
  references: number;
  stop: () => void;
}

const active = new Map<string, ActiveSync>();

/**
 * The order that loses nothing: subscribe first, then list. The subscription's `snapshot` runs the
 * first time and after every reconnect (changes made while the connection was down are not
 * replayed), and each time the whole list is read; an update replaces the list of the Bots it names.
 */
function startSync(serverId: string, client: BotTaskSyncClient, onDead: () => void): () => void {
  let observation: BotTaskObservation;
  try {
    observation = client.observeBotTasks();
  } catch (error) {
    useBotTaskStore
      .getState()
      .setFailed(serverId, error instanceof Error ? error.message : String(error));
    onDead();
    return () => {};
  }
  const stop = observation.subscribe({
    snapshot: () => void refreshBotTasks(serverId, client),
    update: (message) => {
      if (message.type !== "bot.tasks.update") return;
      const { tasks, queues } = message.payload as { tasks: BotTask[]; queues: BotTaskQueue[] };
      const failedBefore = useBotTaskStore.getState().byHost[serverId]?.status === "failed";
      useBotTaskStore.getState().applyUpdate(serverId, tasks, queues);
      // An update names only the Bots that changed. After a failed read the rest of the list is
      // missing, so the failure stays on screen until a read has filled it in.
      if (failedBefore) void refreshBotTasks(serverId, client);
    },
    error: (error) => {
      useBotTaskStore
        .getState()
        .setFailed(serverId, error instanceof Error ? error.message : String(error));
      // A failed subscription is released by the client and does not come back by itself: forget
      // it, so the next holder (or the next connection) subscribes again.
      onDead();
    },
  });
  return () => {
    stop();
    void observation.release().catch(() => undefined);
  };
}

/**
 * Keeps one host's tasks in the store for as long as someone holds the returned release: the Bot
 * screen and the sidebar share one subscription. Several holders of the same client start nothing
 * more; a new client for the host (the connection was rebuilt) replaces the old one.
 */
export function acquireBotTaskSync(serverId: string, client: BotTaskSyncClient): () => void {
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
    // A client that cannot subscribe fails at once, before there is anything to keep.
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
