import { describe, expect, it } from "vitest";
import { getBotCopy, resolveBotLocale } from "./bot-copy";
import { buildBotLines, resolveBotSendTarget, resolveBotSubmit } from "./bot-conversation";

const en = getBotCopy("en");

describe("buildBotLines", () => {
  it("greets, introduces and asks for a name before one exists", () => {
    const lines = buildBotLines(en, null);
    expect(lines.map((line) => line.role)).toEqual(["assistant", "assistant", "assistant"]);
    expect(lines[0].text).toBe(en.greeting);
    expect(lines[lines.length - 1].text).toBe(en.askName);
  });

  it("shows the answer and an acknowledgement once named", () => {
    const lines = buildBotLines(en, "Mia");
    expect(lines.slice(-2)).toEqual([
      { id: "name", role: "user", text: "Mia" },
      { id: "acknowledge", role: "assistant", text: en.acknowledgeName("Mia") },
    ]);
    expect(en.acknowledgeName("Mia")).toContain("Mia");
  });
});

describe("resolveBotSubmit", () => {
  it("takes a valid name and explains an invalid one", () => {
    expect(resolveBotSubmit(en, null, " Mia ")).toEqual({ kind: "name", name: "Mia" });
    expect(resolveBotSubmit(en, null, "  ")).toEqual({ kind: "error", message: en.nameEmpty });
    expect(resolveBotSubmit(en, null, "x".repeat(99))).toEqual({
      kind: "error",
      message: en.nameTooLong,
    });
  });

  it("treats input as a message once named, ignoring blanks", () => {
    expect(resolveBotSubmit(en, "Mia", " hi ")).toEqual({ kind: "message", text: "hi" });
    expect(resolveBotSubmit(en, "Mia", "   ")).toEqual({ kind: "ignore" });
  });
});

describe("resolveBotSendTarget", () => {
  it("reports no host when none is configured", () => {
    expect(resolveBotSendTarget([])).toEqual({ kind: "no-host" });
  });

  it("names the host to reconnect when none is connected", () => {
    expect(resolveBotSendTarget([{ serverId: "a", label: "Mac", connected: false }])).toEqual({
      kind: "offline",
      label: "Mac",
    });
  });

  it("picks a connected host", () => {
    expect(
      resolveBotSendTarget([
        { serverId: "a", label: "Mac", connected: false },
        { serverId: "b", label: "Box", connected: true },
      ]),
    ).toEqual({ kind: "host", serverId: "b" });
  });
});

describe("resolveBotLocale", () => {
  it("greets a Vietnamese system in Vietnamese", () => {
    expect(resolveBotLocale("system", ["vi-VN", "en-US"])).toBe("vi");
    expect(getBotCopy("vi").greeting).toContain("Chào");
  });

  it("respects an explicit app language over the system", () => {
    expect(resolveBotLocale("fr", ["vi-VN"])).toBe("fr");
  });

  it("falls back to English for an unknown system language", () => {
    expect(resolveBotLocale("system", ["xx-XX"])).toBe("en");
  });

  it("uses a supported system locale", () => {
    expect(resolveBotLocale("system", ["ja-JP"])).toBe("ja");
  });
});
