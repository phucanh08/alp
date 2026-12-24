import type { BotTask } from "@alp/protocol/bot-tasks";
import type { BotTasksCopy } from "./bot-tasks-copy";

export interface CancelTaskInput {
  task: BotTask;
  copy: BotTasksCopy["cancelRunning"];
  confirm: (input: {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    destructive: boolean;
  }) => Promise<boolean>;
  cancel: (id: string) => Promise<void>;
}

/**
 * Cancels a task. One the Bot is working on stops its turn and its workers, so the user is asked
 * first; a task that has not started is cancelled at once. Returns whether it was cancelled.
 */
export async function cancelTaskWithConfirm(input: CancelTaskInput): Promise<boolean> {
  const { task, copy } = input;
  if (task.status === "running") {
    const confirmed = await input.confirm({
      title: copy.title(task.number),
      message: copy.body,
      confirmLabel: copy.confirm,
      cancelLabel: copy.keep,
      destructive: true,
    });
    if (!confirmed) return false;
  }
  await input.cancel(task.id);
  return true;
}
