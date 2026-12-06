/**
 * `/clear` in the Bot chat: archive the conversation, then let the screen show its empty state.
 * Nothing here touches the memory files, which is what lets the next conversation start with the
 * Bot still knowing its name and what it learned. A failed archive leaves the chat as it was.
 */
export async function clearBotConversation(input: {
  archive: () => Promise<void>;
  onCleared: () => void;
}): Promise<void> {
  await input.archive();
  input.onCleared();
}
