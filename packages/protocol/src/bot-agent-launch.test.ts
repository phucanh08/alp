import { describe, expect, it } from "vitest";

import type { ProviderSnapshotEntry } from "./agent-types.js";
import {
  BOT_ID_METADATA_KEY,
  BOT_MEMORY_LAYOUT_KEY,
  BOT_METADATA_KEY,
  buildBotMetadata,
  buildBotSystemPrompt,
  buildSpecialistMetadata,
  pickBotModeId,
  pickReadyProvider,
} from "./bot-agent-launch.js";

function entry(provider: string, overrides: Partial<ProviderSnapshotEntry> = {}) {
  return { provider, status: "ready", enabled: true, ...overrides } as ProviderSnapshotEntry;
}

describe("buildBotSystemPrompt", () => {
  it("names the Bot, or tells an unnamed one not to ask for a name", () => {
    expect(buildBotSystemPrompt("Pam", "/home/u/alp-bot", "project")).toContain(
      "You are Pam, the user's personal assistant inside Alp.",
    );
    const unnamed = buildBotSystemPrompt(null, "/home/u/alp-bot", "project");
    expect(unnamed).toContain("You have no name yet");
    expect(unnamed).toContain("Do not ask the user for a name");
  });

  it("puts a specialist in charge of its specialty", () => {
    const prompt = buildBotSystemPrompt("Dee", "/home/u/alp-bots/dee", "project", {
      specialty: " deploys and CI ",
    });
    expect(prompt).toContain(
      "You are Dee, one of the user's specialist assistants inside Alp. The user put you in charge of: deploys and CI.",
    );
    expect(prompt).not.toContain("personal assistant");
  });

  it("drops the focus sentence when the specialty is empty", () => {
    const prompt = buildBotSystemPrompt(null, "/d", "project", { specialty: "  " });
    expect(prompt).toContain("You are one of the user's specialist assistants inside Alp. ");
    expect(prompt).not.toContain("in charge of");
  });

  it("keeps the memory under .alp/memory for the project layout and in the root for the old one", () => {
    expect(buildBotSystemPrompt("Pam", "/b", "project")).toContain("/b/.alp/memory");
    const root = buildBotSystemPrompt("Pam", "/b", "root");
    expect(root).toContain("your working directory");
    expect(root).not.toContain(".alp/memory");
  });
});

describe("Bot metadata", () => {
  it("tags the default Bot, with the layout only when it is the project one", () => {
    expect(buildBotMetadata("project")).toEqual({
      [BOT_METADATA_KEY]: "personal-assistant",
      [BOT_MEMORY_LAYOUT_KEY]: "project",
    });
    expect(buildBotMetadata("root")).toEqual({ [BOT_METADATA_KEY]: "personal-assistant" });
  });

  it("tags every other Bot with its id", () => {
    expect(buildSpecialistMetadata("devops")).toEqual({
      [BOT_METADATA_KEY]: "specialist",
      [BOT_ID_METADATA_KEY]: "devops",
    });
  });
});

describe("what a Bot starts with", () => {
  it("picks the first provider that is enabled and ready", () => {
    expect(
      pickReadyProvider([
        entry("a", { enabled: false }),
        entry("b", { status: "error" }),
        entry("c"),
      ]),
    ).toBe("c");
    expect(pickReadyProvider([entry("a", { status: "unavailable" })])).toBeNull();
  });

  it("lets only Claude edit its own memory without a prompt", () => {
    expect(pickBotModeId("claude")).toBe("acceptEdits");
    expect(pickBotModeId("codex")).toBeUndefined();
  });
});
