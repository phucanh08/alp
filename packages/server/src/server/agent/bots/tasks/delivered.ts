/**
 * A queued message reached its agent. The receipt is written first, so a restart that finds the
 * receipt also finds the task delivered. A receipt that cannot be written still must not leave a
 * task or a result looking undelivered: the message is out of the queue, and a restart would send
 * it again. So the marks run whatever happens to the receipt, and the first error is thrown after
 * all of them have had their turn. What is left is the case where both the receipt and the mark
 * fail and the daemon then restarts: the message is sent once more (docs/bot-tasks.md).
 */
export async function markBotMessageDelivered(input: {
  recipientId: string;
  messageId: string;
  completeReceipt: (() => Promise<unknown>) | null;
  dispatcher: { delivered(agentId: string, messageId: string): Promise<void> };
  results: { delivered(agentId: string, messageId: string): Promise<void> };
}): Promise<void> {
  let first: unknown = null;
  let failed = false;
  const note = (error: unknown) => {
    if (!failed) first = error;
    failed = true;
  };
  if (input.completeReceipt) await input.completeReceipt().catch(note);
  const marks = await Promise.allSettled([
    input.dispatcher.delivered(input.recipientId, input.messageId),
    input.results.delivered(input.recipientId, input.messageId),
  ]);
  for (const mark of marks) if (mark.status === "rejected") note(mark.reason);
  if (failed) throw first;
}
