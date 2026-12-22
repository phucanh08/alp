import { BOT_TASK_TEXT_MAX_LENGTH, BOT_TASK_TITLE_MAX_LENGTH } from "@alp/protocol/bot-tasks";

export interface BotTaskDraft {
  title: string;
  description: string;
}

export interface BotTaskDraftErrors {
  title: "empty" | "too_long" | null;
  description: "too_long" | null;
}

/** What the daemon would refuse, found before the request, so the form can say why in place. */
export function validateBotTaskDraft(draft: BotTaskDraft): BotTaskDraftErrors {
  const length = draft.title.trim().length;
  let title: BotTaskDraftErrors["title"] = null;
  if (length === 0) title = "empty";
  else if (length > BOT_TASK_TITLE_MAX_LENGTH) title = "too_long";
  return {
    title,
    description: draft.description.trim().length > BOT_TASK_TEXT_MAX_LENGTH ? "too_long" : null,
  };
}

export function botTaskDraftIsValid(errors: BotTaskDraftErrors): boolean {
  return errors.title === null && errors.description === null;
}

/** The request fields: both trimmed. */
export function normalizeBotTaskDraft(draft: BotTaskDraft): BotTaskDraft {
  return { title: draft.title.trim(), description: draft.description.trim() };
}

/** Whether saving an edit would change anything. */
export function botTaskDraftChanged(
  draft: BotTaskDraft,
  original: { title: string; description: string },
): boolean {
  const next = normalizeBotTaskDraft(draft);
  return next.title !== original.title.trim() || next.description !== original.description.trim();
}
