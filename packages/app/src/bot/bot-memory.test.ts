import { describe, expect, it } from "vitest";
import { applyBotProfileToMemory, buildBotMemoryTemplate, parseBotMemory } from "./bot-memory";

describe("parseBotMemory", () => {
  it("reads the name and icon from the identity list", () => {
    expect(
      parseBotMemory("# Bot memory\n\n- Name: Cafe\n- Icon: ☕\n\n## About you\n- likes tea"),
    ).toEqual({
      name: "Cafe",
      icon: "☕",
      iconDecided: true,
    });
  });

  it("treats a skipped icon as decided without an icon", () => {
    expect(parseBotMemory("- Name: Mây\n- Icon: none\n")).toEqual({
      name: "Mây",
      icon: null,
      iconDecided: true,
    });
  });

  it("reports an empty file or missing lines as not set", () => {
    const unset = { name: null, icon: null, iconDecided: false };
    expect(parseBotMemory("")).toEqual(unset);
    expect(parseBotMemory("# Bot memory\n\n## About you\n- Name: not the bot's")).toEqual(unset);
  });

  it("ignores an invalid name or icon instead of failing", () => {
    expect(parseBotMemory("- Name: <b>\n- Icon: abc")).toEqual({
      name: null,
      icon: null,
      iconDecided: false,
    });
  });

  it("round-trips through the template", () => {
    const profile = { name: "Cafe", icon: "☕", iconDecided: true };
    expect(parseBotMemory(buildBotMemoryTemplate(profile))).toEqual(profile);
  });
});

describe("applyBotProfileToMemory", () => {
  it("starts from the template when there is no file", () => {
    const text = applyBotProfileToMemory(null, { name: "Mia", icon: null, iconDecided: true });
    expect(text).toContain("- Name: Mia");
    expect(text).toContain("- Icon: none");
    expect(text).toContain("## About you");
  });

  it("changes only the identity lines and keeps what the Bot wrote", () => {
    const existing = [
      "# Bot memory",
      "",
      "- Name: Old",
      "- Icon: ☕",
      "",
      "## About you",
      "- prefers short answers",
      "",
    ].join("\n");
    const next = applyBotProfileToMemory(existing, { name: "New", icon: "🌧️", iconDecided: true });
    expect(next).toBe(existing.replace("Old", "New").replace("☕", "🌧️"));
    expect(next).toContain("- prefers short answers");
  });

  it("adds missing identity lines below the title", () => {
    const next = applyBotProfileToMemory("# Bot memory\n\n## About you\n- a fact\n", {
      name: "Mia",
      icon: null,
      iconDecided: false,
    });
    expect(parseBotMemory(next)).toEqual({ name: "Mia", icon: null, iconDecided: false });
    expect(next).toContain("- a fact");
    expect(next.indexOf("- Name: Mia")).toBeLessThan(next.indexOf("## About you"));
  });

  it("never rewrites a line under a later heading", () => {
    const existing = "# Bot memory\n\n- Name: A\n\n## About you\n- Name: the user is Sam\n";
    const next = applyBotProfileToMemory(existing, { name: "B", icon: null, iconDecided: false });
    expect(next).toContain("- Name: the user is Sam");
    expect(parseBotMemory(next).name).toBe("B");
  });
});
