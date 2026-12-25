import { afterEach, describe, expect, it } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { carryRemovedBotDraft } from "./bot-removed-draft";
import { introDraftKey } from "./use-intro-choice";

const intro = introDraftKey("ops");
const chat = buildDraftStoreKey({ serverId: "srv", agentId: "agent-ops" });
const firstBot = buildDraftStoreKey({ serverId: "srv", agentId: "agent-default" });

const text = (key: string) => useDraftStore.getState().getDraftInput(key)?.text ?? "";

describe("carryRemovedBotDraft", () => {
  afterEach(() => {
    for (const key of [intro, chat, firstBot]) {
      useDraftStore.getState().clearDraftInput({ draftKey: key, lifecycle: "abandoned" });
    }
  });

  it("moves the removed Bot's chat text after what the first Bot's box holds", () => {
    useDraftStore.getState().editDraftText({ draftKey: chat, text: "deploy staging, then" });
    useDraftStore.getState().editDraftText({ draftKey: firstBot, text: "my own note  " });
    expect(carryRemovedBotDraft({ from: [intro, chat], to: firstBot })).toBe(true);
    expect(text(firstBot)).toBe("my own note\n\ndeploy staging, then");
    expect(text(chat)).toBe("");
  });

  it("takes keystrokes the input staged but had not saved yet", () => {
    useDraftStore.getState().stageDraftText({ draftKey: intro, text: "half typed" });
    expect(carryRemovedBotDraft({ from: [intro], to: firstBot })).toBe(true);
    expect(text(firstBot)).toBe("half typed");
  });

  it("moves nothing and says so when nothing was typed", () => {
    useDraftStore.getState().editDraftText({ draftKey: firstBot, text: "kept as is" });
    expect(carryRemovedBotDraft({ from: [intro, chat], to: firstBot })).toBe(false);
    expect(text(firstBot)).toBe("kept as is");
  });
});
