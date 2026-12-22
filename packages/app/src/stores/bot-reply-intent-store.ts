import { create } from "zustand";

/** How long a request to answer a task waits for the Bot's chat to be on screen. */
export const BOT_REPLY_INTENT_TTL_MS = 15_000;

export interface BotReplyIntent {
  serverId: string;
  botId: string;
  taskId: string;
  at: number;
}

interface BotReplyIntentState {
  intent: BotReplyIntent | null;
  /** Asks the Bot screen that opens next to have this waiting task picked for an answer. */
  request: (intent: Omit<BotReplyIntent, "at">, now?: number) => void;
  /** Returns the request for this Bot if it is still fresh, and forgets it either way. */
  take: (serverId: string, botId: string, now?: number) => BotReplyIntent | null;
}

/**
 * Not persisted. A tap on a waiting task outside the Bot screen (the line above a Main's message
 * box) opens the Bot and leaves this behind, so the chip appears with no second tap.
 */
export const useBotReplyIntentStore = create<BotReplyIntentState>()((set, get) => ({
  intent: null,
  request: (intent, now = Date.now()) => set({ intent: { ...intent, at: now } }),
  take: (serverId, botId, now = Date.now()) => {
    const { intent } = get();
    if (!intent || intent.serverId !== serverId || intent.botId !== botId) return null;
    set({ intent: null });
    return now - intent.at <= BOT_REPLY_INTENT_TTL_MS ? intent : null;
  },
}));
