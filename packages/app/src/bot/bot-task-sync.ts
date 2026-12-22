import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { useBotTaskStore } from "@/stores/bot-task-store";

/** The slice of the daemon client the task sync needs. */
export interface BotTaskSyncClient {
  listBotTasks(): Promise<{ tasks: BotTask[]; queues: BotTaskQueue[] }>;
  on(
    type: "bot.tasks.update",
    handler: (message: {
      type: "bot.tasks.update";
      payload: { tasks: BotTask[]; queues: BotTaskQueue[] };
    }) => void,
  ): () => void;
  subscribeConnectionStatus(listener: (state: { status: string }) => void): () => void;
}

/** How often the list is read again while the push is not delivered. */
export const BOT_TASK_POLL_MS = 3000;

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

function startSync(serverId: string, client: BotTaskSyncClient): () => void {
  const stopUpdates = client.on("bot.tasks.update", (message) => {
    useBotTaskStore.getState().applyUpdate(serverId, message.payload.tasks, message.payload.queues);
  });
  // A session that ends stops its updates, so every time the connection comes back the list is read
  // again, and updates then flow until the next break. The first call is the current state.
  let wasConnected = false;
  const stopStatus = client.subscribeConnectionStatus((state) => {
    const connected = state.status === "connected";
    if (connected && !wasConnected) void refreshBotTasks(serverId, client);
    wasConnected = connected;
  });
  // COMPAT(botTasksPush): the daemon sends `bot.tasks.update` as an unsolicited message, which a
  // modern session does not deliver (`delivery.permits`), so the push never arrives. Until the
  // daemon sends it as a subscribed event, read the list again on a short interval. Remove with
  // the interval once `bot.tasks.update` reaches the client.
  const timer = setInterval(() => {
    // A read still out is not asked again: a slow one would otherwise never end.
    if (wasConnected && !inFlight.has(serverId)) void refreshBotTasks(serverId, client);
  }, BOT_TASK_POLL_MS);
  return () => {
    clearInterval(timer);
    stopUpdates();
    stopStatus();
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
    entry = { client, references: 0, stop: startSync(serverId, client) };
    active.set(serverId, entry);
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
