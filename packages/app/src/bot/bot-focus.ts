/**
 * A request from the Việc column to put the cursor in the Bot's message box when the Bot has no
 * agent yet and its first message is the way to open it. The box listens while it is on screen.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function requestBotInputFocus(): void {
  for (const listener of listeners) listener();
}

export function subscribeBotInputFocus(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
