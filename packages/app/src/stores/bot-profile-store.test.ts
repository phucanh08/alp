import { beforeEach, describe, expect, it } from "vitest";
import { useBotProfileStore } from "./bot-profile-store";

describe("bot profile store", () => {
  beforeEach(() => {
    useBotProfileStore.setState({ name: null, directoryByHost: {} });
  });

  it("keeps a validated, normalized name", () => {
    expect(useBotProfileStore.getState().setName('  "Mia"  ')).toBe(true);
    expect(useBotProfileStore.getState().name).toBe("Mia");
  });

  it("refuses an invalid name and keeps the previous one", () => {
    useBotProfileStore.getState().setName("Mia");
    expect(useBotProfileStore.getState().setName("   ")).toBe(false);
    expect(useBotProfileStore.getState().setName("x".repeat(100))).toBe(false);
    expect(useBotProfileStore.getState().name).toBe("Mia");
  });

  it("remembers the Bot directory per host", () => {
    useBotProfileStore.getState().setDirectory("a", "/home/u/alp-bot");
    useBotProfileStore.getState().setDirectory("b", "/srv/alp-bot");
    expect(useBotProfileStore.getState().directoryByHost).toEqual({
      a: "/home/u/alp-bot",
      b: "/srv/alp-bot",
    });
  });
});
