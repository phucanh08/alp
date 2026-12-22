import type { BotProfile } from "@alp/protocol/bots";
import { create } from "zustand";

export type BotListStatus = "loading" | "ready" | "failed";

export interface BotListEntry {
  status: BotListStatus;
  /** The daemon's list in the Bots' order; the last good one while a refresh is out or failed. */
  bots: readonly BotProfile[];
}

interface BotListState {
  /**
   * Each host's Bot profiles as `bot.profiles.list` last returned them. The daemon owns them; this
   * is only a cache, never persisted, so a restart cannot show a Bot the host no longer has.
   */
  byHost: Record<string, BotListEntry>;
  /** Counts the edits applied from a daemon reply, so a read that began before one is not trusted. */
  edits: Record<string, number>;
  setLoading: (serverId: string) => void;
  setBots: (serverId: string, bots: readonly BotProfile[]) => void;
  setFailed: (serverId: string) => void;
  /** Applies a daemon reply for one Bot without waiting for the next list. */
  upsertBot: (serverId: string, bot: BotProfile) => void;
  removeBot: (serverId: string, botId: string) => void;
}

const EMPTY: readonly BotProfile[] = [];

export const useBotListStore = create<BotListState>()((set) => ({
  byHost: {},
  edits: {},
  setLoading: (serverId) =>
    set((state) => ({
      byHost: {
        ...state.byHost,
        [serverId]: { status: "loading", bots: state.byHost[serverId]?.bots ?? EMPTY },
      },
    })),
  setBots: (serverId, bots) =>
    set((state) => ({ byHost: { ...state.byHost, [serverId]: { status: "ready", bots } } })),
  setFailed: (serverId) =>
    set((state) => ({
      byHost: {
        ...state.byHost,
        [serverId]: { status: "failed", bots: state.byHost[serverId]?.bots ?? EMPTY },
      },
    })),
  upsertBot: (serverId, bot) =>
    set((state) => {
      const entry = state.byHost[serverId] ?? { status: "ready" as const, bots: EMPTY };
      const exists = entry.bots.some((candidate) => candidate.id === bot.id);
      const bots = exists
        ? entry.bots.map((candidate) => (candidate.id === bot.id ? bot : candidate))
        : [...entry.bots, bot];
      return {
        byHost: { ...state.byHost, [serverId]: { ...entry, bots } },
        edits: { ...state.edits, [serverId]: (state.edits[serverId] ?? 0) + 1 },
      };
    }),
  removeBot: (serverId, botId) =>
    set((state) => {
      const entry = state.byHost[serverId];
      if (!entry) return state;
      return {
        byHost: {
          ...state.byHost,
          [serverId]: { ...entry, bots: entry.bots.filter((bot) => bot.id !== botId) },
        },
        edits: { ...state.edits, [serverId]: (state.edits[serverId] ?? 0) + 1 },
      };
    }),
}));
