import { describe, expect, test } from "vitest";
import { shouldRefreshBotMemory } from "./bot-memory-refresh";

describe("shouldRefreshBotMemory", () => {
  test("refreshes when a Bot turn ends", () => {
    expect(shouldRefreshBotMemory("running", "idle")).toBe(true);
    expect(shouldRefreshBotMemory("running", "error")).toBe(true);
    expect(shouldRefreshBotMemory("running", "closed")).toBe(true);
  });

  test("does not refresh while the turn runs, before it starts, or without a Bot", () => {
    expect(shouldRefreshBotMemory("idle", "running")).toBe(false);
    expect(shouldRefreshBotMemory("running", "running")).toBe(false);
    expect(shouldRefreshBotMemory("idle", "idle")).toBe(false);
    expect(shouldRefreshBotMemory(null, "idle")).toBe(false);
    expect(shouldRefreshBotMemory("running", null)).toBe(false);
  });
});
