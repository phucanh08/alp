import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { useCallback, useEffect, useMemo } from "react";
import { useHostFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { useBotTaskStore, type BotTaskListStatus } from "@/stores/bot-task-store";
import { acquireBotTaskSync, refreshBotTasks, type BotTaskSyncClient } from "./bot-task-sync";
import { countTasksNeedingUser } from "./bot-task-view";
import { useBotsAwaitingPermission } from "./use-bot-permission-wait";

const EMPTY_TASKS: readonly BotTask[] = [];
const EMPTY_QUEUES: readonly BotTaskQueue[] = [];

/**
 * Keeps the host's tasks in the store while the caller is mounted. Mount it wherever the tasks
 * show: the Bot screen and the sidebar share one subscription. Returns whether the host has tasks
 * at all (`server_info.features.botTasks`); an older host gets nothing and nothing changes.
 */
export function useBotTaskSync(serverId: string | null): boolean {
  const supported = useHostFeature(serverId, "botTasks");
  const client = useHostRuntimeClient(serverId ?? "");
  // The client cannot subscribe while the socket is down (it forgets the host's features), so the
  // sync is held only while connected and started afresh each time the connection returns.
  const connected = useHostRuntimeIsConnected(serverId ?? "");
  useEffect(() => {
    if (!serverId || !supported || !client || !connected) return undefined;
    return acquireBotTaskSync(serverId, client as unknown as BotTaskSyncClient);
  }, [client, connected, serverId, supported]);
  return supported;
}

export interface BotTasksController {
  supported: boolean;
  status: BotTaskListStatus | "idle";
  error: string | null;
  /** Every task on the host, so a row can name the Main that gave it; group by Bot with `groupBotTasks`. */
  tasks: readonly BotTask[];
  /** Why the Bot's queue cannot move, or null. */
  blocked: string | null;
  refresh: () => Promise<void>;
}

/** One Bot's view of the host's tasks. */
export function useBotTasks(serverId: string | null, botId: string): BotTasksController {
  const supported = useBotTaskSync(serverId);
  const entry = useBotTaskStore((state) => (serverId ? state.byHost[serverId] : undefined));
  const queues = entry?.queues ?? EMPTY_QUEUES;
  const blocked = useMemo(
    () => queues.find((queue) => queue.botId === botId)?.blocked ?? null,
    [botId, queues],
  );
  const refresh = useCallback(async () => {
    if (!serverId) return;
    const client = getHostRuntimeStore().getClient(serverId);
    if (client) await refreshBotTasks(serverId, client as unknown as BotTaskSyncClient);
  }, [serverId]);
  return {
    supported,
    status: supported ? (entry?.status ?? "idle") : "idle",
    error: supported ? (entry?.error ?? null) : null,
    tasks: supported ? (entry?.tasks ?? EMPTY_TASKS) : EMPTY_TASKS,
    blocked: supported ? blocked : null,
    refresh,
  };
}

/** How many things of each Bot wait for the user, for the sidebar. Syncs the host while mounted. */
export function useBotTaskNeedsUserCounts(serverId: string | null): ReadonlyMap<string, number> {
  const supported = useBotTaskSync(serverId);
  const tasks = useBotTaskStore((state) => (serverId ? state.byHost[serverId]?.tasks : undefined));
  const awaiting = useBotsAwaitingPermission(serverId);
  return useMemo(() => {
    // A Bot waiting at a permission box counts on a host with no task list too.
    return countTasksNeedingUser(supported ? (tasks ?? EMPTY_TASKS) : EMPTY_TASKS, awaiting);
  }, [supported, tasks, awaiting]);
}

/**
 * An add was retried with other words, but its first try had been saved and has moved on (the Bot
 * took it, it ended or waits on a question), so the new words cannot go into it. Nothing is changed; the caller drops its key,
 * and the next add makes a new task.
 */
export class BotTaskAddedEarlierError extends Error {
  constructor() {
    super("The earlier try was saved and is already under way");
    this.name = "BotTaskAddedEarlierError";
  }
}

export interface BotTaskActions {
  /**
   * Adds a task. `clientTaskId` is the user's key for this add: after a lost answer the same key
   * is sent again and the daemon returns the task it already made, so nothing is created twice. If
   * the user changed the words between tries, that task is edited to the new words.
   */
  add: (input: {
    botId: string;
    title: string;
    description: string;
    clientTaskId: string;
  }) => Promise<void>;
  edit: (input: { id: string; title: string; description: string }) => Promise<void>;
  moveFirst: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  reply: (input: {
    id: string;
    replyId: string;
    questionId?: string;
    text: string;
  }) => Promise<void>;
}

interface ActionClient {
  createBotTask: (options: {
    botId: string;
    title: string;
    description?: string;
    clientTaskId?: string;
  }) => Promise<BotTask>;
  updateBotTask: (options: {
    id: string;
    title?: string;
    description?: string;
  }) => Promise<BotTask>;
  moveBotTaskFirst: (id: string) => Promise<BotTask>;
  cancelBotTask: (id: string) => Promise<BotTask>;
  requeueBotTask: (id: string) => Promise<BotTask>;
  replyBotTask: (options: {
    id: string;
    replyId: string;
    questionId?: string;
    text: string;
  }) => Promise<BotTask>;
}

/**
 * The user's actions on tasks, each against the host's current client. An error reaches the caller,
 * who keeps whatever the user had typed; a reply that succeeded is shown at once, and the daemon's
 * next update confirms it.
 */
export function useBotTaskActions(serverId: string | null): BotTaskActions {
  return useMemo<BotTaskActions>(() => {
    const client = (): ActionClient => {
      const current = serverId ? getHostRuntimeStore().getClient(serverId) : null;
      if (!current) throw new Error("Host offline");
      return current as unknown as ActionClient;
    };
    const apply = (task: BotTask) => {
      if (!serverId) return;
      useBotTaskStore.getState().upsertTask(serverId, task);
      // A task that moved (first, run again, answered) changed the order of its queue: read it.
      const current = getHostRuntimeStore().getClient(serverId);
      if (current) void refreshBotTasks(serverId, current as unknown as BotTaskSyncClient);
    };
    return {
      add: async ({ botId, title, description, clientTaskId }) => {
        const made = await client().createBotTask({ botId, title, description, clientTaskId });
        // The key was used before (a lost answer): the task has the first words.
        if (made.title !== title || made.description !== description) {
          if (made.status !== "queued") {
            apply(made);
            throw new BotTaskAddedEarlierError();
          }
          apply(await client().updateBotTask({ id: made.id, title, description }));
          return;
        }
        apply(made);
      },
      edit: async ({ id, title, description }) =>
        apply(await client().updateBotTask({ id, title, description })),
      moveFirst: async (id) => apply(await client().moveBotTaskFirst(id)),
      cancel: async (id) => apply(await client().cancelBotTask(id)),
      retry: async (id) => apply(await client().requeueBotTask(id)),
      reply: async ({ id, replyId, questionId, text }) =>
        apply(await client().replyBotTask({ id, replyId, questionId, text })),
    };
  }, [serverId]);
}
