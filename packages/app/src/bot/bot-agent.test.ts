import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { BOT_METADATA_KEY, buildBotMetadata, findBotAgent, hasBotMetadata } from "./bot-agent";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return { id, createdAt: new Date(2026, 0, 1), ...overrides } as Agent;
}

describe("findBotAgent", () => {
  it("returns null when no agent carries the bot metadata", () => {
    expect(findBotAgent([agent("a"), agent("b", { metadata: { other: "x" } })])).toBeNull();
  });

  it("finds the agent created with the bot metadata", () => {
    const bot = agent("bot", { metadata: buildBotMetadata() });
    expect(findBotAgent([agent("a"), bot])?.id).toBe("bot");
    expect(Object.keys(buildBotMetadata())).toEqual([BOT_METADATA_KEY]);
  });

  it("ignores an archived bot so first use starts again", () => {
    const archived = agent("old", { metadata: buildBotMetadata(), archivedAt: new Date() });
    expect(findBotAgent([archived])).toBeNull();
  });

  it("does not take a specialist Bot of a newer daemon for its own Bot", () => {
    const specialist = agent("specialist", {
      metadata: { [BOT_METADATA_KEY]: "specialist", "alp.bot-id": "devops" },
    });
    expect(findBotAgent([specialist])).toBeNull();
    expect(hasBotMetadata(specialist)).toBe(false);
  });

  it("keeps the oldest live bot when there are several", () => {
    const older = agent("older", { metadata: buildBotMetadata(), createdAt: new Date(2026, 0, 1) });
    const newer = agent("newer", { metadata: buildBotMetadata(), createdAt: new Date(2026, 5, 1) });
    expect(findBotAgent([newer, older])?.id).toBe("older");
  });
});
