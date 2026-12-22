import { createContext, useContext } from "react";
import type { EmbeddedReply } from "@/agent-embed";

/**
 * The answer the Bot's chat is set to send, when the user picked a waiting task. The screen's
 * frame provides it and the chat reads it, so a Bot's content never wires the two by hand.
 */
const BotReplyContext = createContext<EmbeddedReply | null>(null);

export const BotReplyProvider = BotReplyContext.Provider;

export function useBotReply(): EmbeddedReply | null {
  return useContext(BotReplyContext);
}
