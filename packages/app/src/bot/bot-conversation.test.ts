import { describe, expect, it } from "vitest";
import { getBotCopy, resolveBotLocale } from "./bot-copy";
import { buildBotScreenLines, resolveBotSendTarget } from "./bot-conversation";

const en = getBotCopy("en");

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

describe("resolveBotSendTarget with a host that holds the Bot", () => {
  const hosts = [
    { serverId: "a", label: "Mac", connected: true },
    { serverId: "b", label: "Box", connected: true },
  ];

  it("sends to the host that holds the Bot even when another connected host comes first", () => {
    expect(resolveBotSendTarget(hosts, "b")).toEqual({ kind: "host", serverId: "b" });
  });

  it("says that host is offline rather than starting a Bot on another one", () => {
    expect(
      resolveBotSendTarget(
        [
          { ...hosts[0], connected: true },
          { ...hosts[1], connected: false },
        ],
        "b",
      ),
    ).toEqual({ kind: "offline", label: "Box" });
  });

  it("takes the first connected host only when no host holds the Bot", () => {
    expect(resolveBotSendTarget(hosts, null)).toEqual({ kind: "host", serverId: "a" });
    expect(resolveBotSendTarget(hosts, "removed")).toEqual({ kind: "host", serverId: "a" });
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
  const idle = { cleared: false };

  it("greets an unnamed Bot and only suggests a name, without asking for one", () => {
    const lines = buildBotScreenLines(en, { name: null }, idle);
    expect(lines.map((line) => line.id)).toEqual(["greeting", "introduction", "suggest-profile"]);
    expect(lines.every((line) => line.role === "assistant")).toBe(true);
    expect(lines[2].text).toBe(en.suggestProfile);
  });

  it("opens to an empty chat for a Bot the host already named", () => {
    expect(buildBotScreenLines(en, { name: "Cafe" }, idle)).toEqual([]);
  });

  it("confirms a cleared conversation with a single line", () => {
    expect(buildBotScreenLines(en, { name: "Cafe" }, { cleared: true })).toEqual([
      { id: "cleared", role: "assistant", text: en.cleared },
    ]);
  });
});
