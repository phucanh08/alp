import { BOT_TASK_TEXT_MAX_LENGTH, BOT_TASK_TITLE_MAX_LENGTH } from "@alp/protocol/bot-tasks";
import { describe, expect, it } from "vitest";
import {
  botTaskDraftChanged,
  botTaskDraftIsValid,
  editVoidsQuestion,
  normalizeBotTaskDraft,
  validateBotTaskDraft,
} from "./bot-task-form";

describe("validateBotTaskDraft", () => {
  it("needs a title that is not only blanks", () => {
    expect(validateBotTaskDraft({ title: "  ", description: "" }).title).toBe("empty");
    expect(validateBotTaskDraft({ title: "Deploy", description: "" }).title).toBeNull();
  });

  it("refuses what the daemon would: a title or description over the limit", () => {
    const longTitle = "a".repeat(BOT_TASK_TITLE_MAX_LENGTH + 1);
    const longText = "a".repeat(BOT_TASK_TEXT_MAX_LENGTH + 1);
    const errors = validateBotTaskDraft({ title: longTitle, description: longText });
    expect(errors).toEqual({ title: "too_long", description: "too_long" });
    expect(botTaskDraftIsValid(errors)).toBe(false);
    const edge = validateBotTaskDraft({
      title: "a".repeat(BOT_TASK_TITLE_MAX_LENGTH),
      description: "a".repeat(BOT_TASK_TEXT_MAX_LENGTH),
    });
    expect(botTaskDraftIsValid(edge)).toBe(true);
  });
});

describe("normalizeBotTaskDraft and botTaskDraftChanged", () => {
  it("trims both fields and sees an edit only when the trimmed text differs", () => {
    expect(normalizeBotTaskDraft({ title: " A ", description: " b\n" })).toEqual({
      title: "A",
      description: "b",
    });
    const original = { title: "A", description: "b" };
    expect(botTaskDraftChanged({ title: " A", description: "b " }, original)).toBe(false);
    expect(botTaskDraftChanged({ title: "A", description: "c" }, original)).toBe(true);
  });
});

describe("editVoidsQuestion", () => {
  it("is true only for a task that waits on a question: the daemon sends an edited one back to the queue", () => {
    expect(editVoidsQuestion({ status: "waiting_user" })).toBe(true);
    for (const status of ["queued", "failed", "cancelled"]) {
      expect(editVoidsQuestion({ status })).toBe(false);
    }
  });
});
