import { describe, expect, it } from "vitest";
import { BOT_NAME_MAX_LENGTH, validateBotName } from "./bot-name";

describe("validateBotName", () => {
  it("accepts a plain name and trims it", () => {
    expect(validateBotName("  Mia ")).toEqual({ ok: true, name: "Mia" });
  });

  it("keeps Vietnamese letters and collapses inner whitespace", () => {
    expect(validateBotName("Bé   Tí Nị")).toEqual({ ok: true, name: "Bé Tí Nị" });
  });

  it("strips wrapping quotes", () => {
    expect(validateBotName('"Mia"')).toEqual({ ok: true, name: "Mia" });
    expect(validateBotName('  "Mia"  ')).toEqual({ ok: true, name: "Mia" });
  });

  it("rejects an empty or blank name", () => {
    expect(validateBotName("")).toEqual({ ok: false, reason: "empty" });
    expect(validateBotName("   ")).toEqual({ ok: false, reason: "empty" });
    expect(validateBotName('""')).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects a name over the limit and accepts exactly the limit", () => {
    expect(validateBotName("a".repeat(BOT_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      reason: "too-long",
    });
    expect(validateBotName("a".repeat(BOT_NAME_MAX_LENGTH)).ok).toBe(true);
  });

  it("counts an emoji as one character", () => {
    expect(validateBotName("🤖".repeat(BOT_NAME_MAX_LENGTH)).ok).toBe(true);
  });

  it("rejects markup and control characters", () => {
    expect(validateBotName("<b>Mia</b>")).toEqual({ ok: false, reason: "invalid" });
    expect(validateBotName("Mia\u0007")).toEqual({ ok: false, reason: "invalid" });
  });
});
