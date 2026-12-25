import { useDraftStore } from "@/stores/draft-store";

/**
 * Moves what the user typed for a Bot that is gone into another box, after what that box already
 * holds, so a removal made elsewhere never drops it silently. Returns whether any text moved.
 * Attachments stay behind: they belong to the removed Bot's directory.
 */
export function carryRemovedBotDraft(input: { from: readonly string[]; to: string }): boolean {
  const store = useDraftStore.getState();
  const texts: string[] = [];
  for (const key of input.from) {
    // The input stages keystrokes before saving them; take the last ones too.
    store.flushDraftText(key);
    const text = store.getDraftInput(key)?.text.trim();
    if (text) texts.push(text);
  }
  if (texts.length === 0) return false;
  const existing = store.getDraftInput(input.to)?.text.trimEnd() ?? "";
  store.replaceDraftText({
    draftKey: input.to,
    text: [existing, ...texts].filter((part) => part.length > 0).join("\n\n"),
  });
  for (const key of input.from) store.clearDraftInput({ draftKey: key, lifecycle: "abandoned" });
  return true;
}
