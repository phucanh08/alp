/**
 * Sends one user answer to one task, once. The answer carries the client's own `replyId`, which
 * the daemon uses to save it a single time, so what this guards is the client side of it:
 *
 * - A second send of the same text for the same task while the first is out is the first: both
 *   callers get its result, and the daemon is asked once.
 * - A send that fails (or whose answer was lost) is tried again with the same `replyId` when the
 *   text and task are unchanged, so an answer the daemon did save is not saved twice.
 * - A different text, or another task, is a different answer and gets its own id.
 */
export interface ReplySender {
  send: (taskId: string, text: string) => Promise<void>;
  /** The `replyId` of an answer that was sent and not confirmed, or null. */
  pendingId: (taskId: string, text: string) => string | null;
  /** Forgets an unconfirmed answer whose id the daemon already holds, so the same words can be said again. */
  discard: (taskId: string, text: string) => void;
}

export function createReplySender(input: {
  reply: (request: { id: string; replyId: string; text: string }) => Promise<void>;
  newId: () => string;
}): ReplySender {
  let attempt: { taskId: string; text: string; replyId: string } | null = null;
  let inFlight: { taskId: string; text: string; promise: Promise<void> } | null = null;

  return {
    pendingId(taskId, text) {
      return attempt && attempt.taskId === taskId && attempt.text === text ? attempt.replyId : null;
    },
    discard(taskId, text) {
      if (attempt && attempt.taskId === taskId && attempt.text === text) attempt = null;
    },
    send(taskId, text) {
      if (inFlight && inFlight.taskId === taskId && inFlight.text === text) {
        return inFlight.promise;
      }
      if (!attempt || attempt.taskId !== taskId || attempt.text !== text) {
        attempt = { taskId, text, replyId: input.newId() };
      }
      const current = attempt;
      const promise = input
        .reply({ id: taskId, replyId: current.replyId, text })
        .then(() => {
          // Saved: the same words for the same task now are a new answer.
          if (attempt === current) attempt = null;
          return undefined;
        })
        .finally(() => {
          if (inFlight?.promise === promise) inFlight = null;
        });
      inFlight = { taskId, text, promise };
      return promise;
    },
  };
}
