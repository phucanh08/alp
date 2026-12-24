import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import {
  createReplySender,
  type ReplyAttempt,
  type ReplyRequest,
  type ReplySender,
} from "@/bot/bot-reply";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

/**
 * The answer the user is giving to one waiting task. Kept outside the Bot screen, which is built
 * again when the theme or the width changes or when the user leaves and comes back, and kept on
 * disk like the message draft it belongs to: a reload that brings the draft back brings the task,
 * the question the user read and an answer sent and not confirmed back with it. Words typed for a
 * task never become a chat message by themselves.
 */
export interface BotReplyPick {
  taskId: string;
  /** What the chip shows when the task is no longer in the list: its number and question. */
  number: number;
  shown: string;
  full: string;
  /** The question the user has read; a send says which one it answers. */
  questionId: string | undefined;
  /** The Bot agent whose message box holds the words; another agent (after `/clear`) drops it. */
  agentId?: string;
  /** Which page load made it, and in what order: a screen coming up tells a pick from before
   * from one made since. */
  load?: string;
  order?: number;
}

interface BotReplyPickState {
  /** By `serverId:botId`. */
  picks: Record<string, BotReplyPick>;
  /** An answer sent and not confirmed, by the same key. */
  attempts: Record<string, ReplyAttempt>;
  set: (key: string, pick: BotReplyPick | null) => void;
  patch: (key: string, change: Partial<BotReplyPick>) => void;
  setAttempt: (key: string, attempt: ReplyAttempt | null) => void;
  reset: () => void;
}

const THIS_LOAD = crypto.randomUUID();
let ticks = 0;
/** The next place in this page load's order of picks and screens coming up. */
export const nextReplyTick = (): number => ++ticks;
/** True when the pick was made at or before `tick` in this page load, or by an earlier one. */
export function pickIsOlderThan(pick: BotReplyPick, tick: number): boolean {
  return pick.load !== THIS_LOAD || (pick.order ?? 0) < tick;
}
export const currentReplyLoad = (): string => THIS_LOAD;

export const botReplyKey = (serverId: string | null, botId: string): string =>
  `${serverId ?? ""}:${botId}`;

const PickSchema = z.object({
  taskId: z.string(),
  number: z.number(),
  shown: z.string(),
  full: z.string(),
  questionId: z.string().optional(),
  agentId: z.string().optional(),
  load: z.string().optional(),
  order: z.number().optional(),
});
const AttemptSchema = z.object({
  taskId: z.string(),
  text: z.string(),
  replyId: z.string(),
  questionId: z.string().optional(),
});
const PersistedSchema = z.object({
  picks: z.record(z.string(), PickSchema),
  attempts: z.record(z.string(), AttemptSchema),
});

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

export const useBotReplyPickStore = create<BotReplyPickState>()(
  persist(
    (set) => ({
      picks: {},
      attempts: {},
      set: (key, pick) =>
        set((state) => ({
          picks: pick ? { ...state.picks, [key]: pick } : without(state.picks, key),
          // Another task, or none: an answer sent for the old one is not this one's.
          attempts:
            state.attempts[key] && state.attempts[key]?.taskId !== pick?.taskId
              ? without(state.attempts, key)
              : state.attempts,
        })),
      patch: (key, change) =>
        set((state) => {
          const current = state.picks[key];
          if (!current) return state;
          return { picks: { ...state.picks, [key]: { ...current, ...change } } };
        }),
      setAttempt: (key, attempt) =>
        set((state) => ({
          attempts: attempt ? { ...state.attempts, [key]: attempt } : without(state.attempts, key),
        })),
      reset: () => {
        set({ picks: {}, attempts: {} });
        senders.clear();
        sending.clear();
      },
    }),
    {
      name: "bot-reply-pick",
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: (state) => ({ picks: state.picks, attempts: state.attempts }),
    },
  ),
);

const senders = new Map<string, { sender: ReplySender; reach: { current: ReplyRequestSender } }>();
type ReplyRequestSender = (request: ReplyRequest) => Promise<void>;
const sending = new Set<string>();

/**
 * The sender of one Bot's answers. It keeps its unconfirmed answer in the store, so a retry after
 * the screen was rebuilt or the app reloaded still carries the first `replyId`. `reach` is the
 * latest way to the host.
 */
export function replySenderFor(key: string, reach: ReplyRequestSender): ReplySender {
  const held = senders.get(key);
  if (held) {
    held.reach.current = reach;
    return held.sender;
  }
  const holder = { current: reach };
  const sender = createReplySender({
    reply: (request) => holder.current(request),
    newId: () => crypto.randomUUID(),
    keep: {
      get: () => useBotReplyPickStore.getState().attempts[key] ?? null,
      set: (attempt) => useBotReplyPickStore.getState().setAttempt(key, attempt),
    },
  });
  senders.set(key, { sender, reach: holder });
  return sender;
}

/** True while an answer for this Bot is out. */
export const replyInFlight = {
  has: (key: string) => sending.has(key),
  set: (key: string, value: boolean) => {
    if (value) sending.add(key);
    else sending.delete(key);
  },
};
