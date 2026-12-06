import { describe, expect, it } from "vitest";
import { getBotCopy, resolveBotLocale } from "./bot-copy";
import {
  buildBotLines,
  buildBotScreenLines,
  resolveBotSendTarget,
  resolveBotSubmit,
} from "./bot-conversation";

const en = getBotCopy("en");

describe("buildBotLines", () => {
  it("greets, introduces and asks for a name before one exists", () => {
    const lines = buildBotLines(en, { name: null, icon: null, iconDecided: false });
    expect(lines.map((line) => line.role)).toEqual(["assistant", "assistant", "assistant"]);
    expect(lines[0].text).toBe(en.greeting);
    expect(lines[lines.length - 1].text).toBe(en.askName);
  });

  it("asks for an icon once named, before acknowledging", () => {
    const lines = buildBotLines(en, { name: "Cafe", icon: null, iconDecided: false });
    expect(lines.slice(-2)).toEqual([
      { id: "name", role: "user", text: "Cafe" },
      { id: "ask-icon", role: "assistant", text: en.askIcon() },
    ]);
  });

  it("shows the picked icon and an acknowledgement once settled", () => {
    const lines = buildBotLines(en, { name: "Cafe", icon: "☕", iconDecided: true });
    expect(lines.slice(-2)).toEqual([
      { id: "icon", role: "user", text: "☕" },
      { id: "acknowledge", role: "assistant", text: en.acknowledgeName("Cafe") },
    ]);
    expect(en.acknowledgeName("Cafe")).toContain("Cafe");
  });

  it("shows the skip label as the answer when the icon was skipped", () => {
    const lines = buildBotLines(en, { name: "Cafe", icon: null, iconDecided: true });
    expect(lines.find((line) => line.id === "icon")?.text).toBe(en.skippedIcon);
  });
});

describe("resolveBotSubmit", () => {
  const unnamed = { name: null, iconDecided: false };
  const askingIcon = { name: "Cafe", iconDecided: false };
  const chatting = { name: "Cafe", iconDecided: true };

  it("takes a valid name and explains an invalid one", () => {
    expect(resolveBotSubmit(en, unnamed, " Mia ")).toEqual({ kind: "name", name: "Mia" });
    expect(resolveBotSubmit(en, unnamed, "  ")).toEqual({ kind: "error", message: en.nameEmpty });
    expect(resolveBotSubmit(en, unnamed, "x".repeat(99))).toEqual({
      kind: "error",
      message: en.nameTooLong,
    });
  });

  it("takes an emoji while the icon is pending and rejects anything else", () => {
    expect(resolveBotSubmit(en, askingIcon, " ☕ ")).toEqual({ kind: "icon", icon: "☕" });
    expect(resolveBotSubmit(en, askingIcon, "abc")).toEqual({
      kind: "error",
      message: en.iconInvalid,
    });
    expect(resolveBotSubmit(en, askingIcon, "  ")).toEqual({
      kind: "error",
      message: en.iconPlaceholder,
    });
  });

  it("treats input as a message once settled, ignoring blanks", () => {
    expect(resolveBotSubmit(en, chatting, " hi ")).toEqual({ kind: "message", text: "hi" });
    expect(resolveBotSubmit(en, chatting, "   ")).toEqual({ kind: "ignore" });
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

describe("buildBotScreenLines", () => {
  const named = { name: "Cafe", icon: "☕", iconDecided: true };
  const idle = { onboardedHere: false, cleared: false };

  it("opens to an empty chat for a Bot the host already named", () => {
    expect(buildBotScreenLines(en, named, idle)).toEqual([]);
  });

  it("runs onboarding when the host has no name", () => {
    const lines = buildBotScreenLines(en, { name: null, icon: null, iconDecided: false }, idle);
    expect(lines[lines.length - 1].text).toBe(en.askName);
  });

  it("replays the transcript on the visit that onboarded", () => {
    const lines = buildBotScreenLines(en, named, { ...idle, onboardedHere: true });
    expect(lines[lines.length - 1].id).toBe("acknowledge");
  });

  it("confirms a cleared conversation with a single line", () => {
    expect(buildBotScreenLines(en, named, { ...idle, cleared: true })).toEqual([
      { id: "cleared", role: "assistant", text: en.cleared },
    ]);
  });
});
