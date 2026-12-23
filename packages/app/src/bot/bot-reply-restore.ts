/**
 * Whether a reply chip that was kept (on disk, or while the screen was away) is still the user's.
 * A chip is the user's while the message box holds words for it, or an answer was sent for it and
 * not confirmed. A box that is empty, or belongs to another agent of the Bot (after `/clear`),
 * means the user is no longer answering: the next message is a chat message, not an answer.
 */
export function keepRestoredPick(input: {
  pickAgentId: string | undefined;
  agentId: string;
  draftText: string;
  hasUnconfirmedAnswer: boolean;
}): boolean {
  if (input.hasUnconfirmedAnswer) return true;
  if (input.pickAgentId !== input.agentId) return false;
  return input.draftText.trim().length > 0;
}
