import { describe, expect, it } from "vitest";
import { botIconFallbackLetter, validateBotIcon } from "./bot-icon";

describe("validateBotIcon", () => {
  it.each(["☕", "🚀", "☕️", "👍🏽", "👩‍💻", "🇻🇳"])("accepts the single emoji %s", (icon) => {
    expect(validateBotIcon(` ${icon} `)).toEqual({ ok: true, icon });
  });

  it("rejects blank input as empty", () => {
    expect(validateBotIcon("   ")).toEqual({ ok: false, reason: "empty" });
  });

  it.each(["a", "Cafe", "☕☕", "☕a", "12", "<"])("rejects %s", (raw) => {
    expect(validateBotIcon(raw)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("botIconFallbackLetter", () => {
  it("uses the uppercased first letter of the name", () => {
    expect(botIconFallbackLetter("cafe")).toBe("C");
    expect(botIconFallbackLetter("  Mây")).toBe("M");
    expect(botIconFallbackLetter("ânh")).toBe("Â");
  });

  it("is empty for a blank name", () => {
    expect(botIconFallbackLetter("   ")).toBe("");
  });
});
