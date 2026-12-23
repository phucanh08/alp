import type { BotTask, BotTaskQueue } from "@alp/protocol/bot-tasks";
import { create } from "zustand";

export type BotTaskListStatus = "loading" | "ready" | "failed";

export interface BotTaskHostEntry {
  status: BotTaskListStatus;
  /** Every Bot's tasks on the host; the last good list while a read is out or has failed. */
  tasks: readonly BotTask[];
  queues: readonly BotTaskQueue[];
  /** The reason of the last failed read; null once a read succeeds. */
  error: string | null;
}

interface BotTaskState {
  /**
   * What each host's `bot.tasks.list` and `bot.tasks.update` last said. The daemon owns the tasks;
   * this is a cache, never persisted.
   */
  byHost: Record<string, BotTaskHostEntry>;
  /** Counts the changes applied from a daemon message, so a read that began before one is not trusted. */
  changes: Record<string, number>;
  setLoading: (serverId: string) => void;
  /** Replaces everything held for the host with a full list. */
  setList: (serverId: string, tasks: readonly BotTask[], queues: readonly BotTaskQueue[]) => void;
  /** Replaces the tasks and queue entry of each Bot a `bot.tasks.update` names, and nothing else. */
  applyUpdate: (
    serverId: string,
    tasks: readonly BotTask[],
    queues: readonly BotTaskQueue[],
  ) => void;
  /** Puts one task a reply returned in place, so a tap shows at once; the next update confirms it. */
  upsertTask: (serverId: string, task: BotTask) => void;
  setFailed: (serverId: string, message: string) => void;
}

const EMPTY_TASKS: readonly BotTask[] = [];
const EMPTY_QUEUES: readonly BotTaskQueue[] = [];

function bump(changes: Record<string, number>, serverId: string): Record<string, number> {
  return { ...changes, [serverId]: (changes[serverId] ?? 0) + 1 };
}

export const useBotTaskStore = create<BotTaskState>()((set) => ({
  byHost: {},
  changes: {},
  setLoading: (serverId) =>
    set((state) => {
      // A host that already has a state (a list, or the reason a read failed) keeps showing it
      // while the next read is out, so a background read never flips the screen to "loading".
      if (state.byHost[serverId]) return state;
      return {
        byHost: {
          ...state.byHost,
          [serverId]: { status: "loading", tasks: EMPTY_TASKS, queues: EMPTY_QUEUES, error: null },
        },
      };
    }),
  setList: (serverId, tasks, queues) =>
    set((state) => ({
      byHost: { ...state.byHost, [serverId]: { status: "ready", tasks, queues, error: null } },
    })),
  applyUpdate: (serverId, tasks, queues) =>
    set((state) => {
      const entry = state.byHost[serverId];
      const changed = new Set(queues.map((queue) => queue.botId));
      for (const task of tasks) changed.add(task.botId);
      const keptTasks = (entry?.tasks ?? EMPTY_TASKS).filter((task) => !changed.has(task.botId));
      const keptQueues = (entry?.queues ?? EMPTY_QUEUES).filter(
        (queue) => !changed.has(queue.botId),
      );
      return {
        byHost: {
          ...state.byHost,
          [serverId]: {
            // An update is the daemon's own word on these Bots, so it ends an earlier read failure
            // (a host that was not ready) for the Bots it names; the next read fills in the rest.
            status: entry?.status === "loading" ? "loading" : "ready",
            tasks: [...keptTasks, ...tasks],
            queues: [...keptQueues, ...queues],
            error: null,
          },
        },
        changes: bump(state.changes, serverId),
      };
    }),
  upsertTask: (serverId, task) =>
    set((state) => {
      const entry = state.byHost[serverId];
      if (!entry) return state;
      const current = entry.tasks.find((candidate) => candidate.id === task.id);
      // A reply that arrives after a newer update must not put the older task back.
      if (current && current.updatedAt > task.updatedAt) return state;
      const tasks = current
        ? entry.tasks.map((candidate) => (candidate.id === task.id ? task : candidate))
        : [...entry.tasks, task];
      return {
        byHost: { ...state.byHost, [serverId]: { ...entry, tasks } },
        changes: bump(state.changes, serverId),
      };
    }),
  setFailed: (serverId, message) =>
    set((state) => {
      const entry = state.byHost[serverId];
      return {
        byHost: {
          ...state.byHost,
          [serverId]: {
            status: "failed",
            tasks: entry?.tasks ?? EMPTY_TASKS,
            queues: entry?.queues ?? EMPTY_QUEUES,
            error: message,
          },
        },
      };
    }),
}));
