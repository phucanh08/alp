import { describe, expect, it } from "vitest";
import { resolveBotPresentation } from "./bot-presentation";

describe("resolveBotPresentation", () => {
  it("keeps the generic label and stock icon before a name is set", () => {
    expect(resolveBotPresentation({ name: null, icon: null, defaultLabel: "Bot" })).toEqual({
      label: "Bot",
      visual: { kind: "default" },
    });
  });

  it("keeps the generic label with the emoji an unnamed Bot was given", () => {
    expect(resolveBotPresentation({ name: null, icon: "🐱", defaultLabel: "Bot" })).toEqual({
      label: "Bot",
      visual: { kind: "emoji", glyph: "🐱" },
    });
  });

  it("shows the configured name with the chosen emoji", () => {
    expect(resolveBotPresentation({ name: "Cafe", icon: "☕", defaultLabel: "Bot" })).toEqual({
      label: "Cafe",
      visual: { kind: "emoji", glyph: "☕" },
    });
  });

  it("falls back to the first letter of the name when there is no icon", () => {
    expect(resolveBotPresentation({ name: "cafe", icon: null, defaultLabel: "Bot" })).toEqual({
      label: "cafe",
      visual: { kind: "letter", letter: "C" },
    });
  });
});
