import { describe, expect, it } from "vitest";
import { botSyncTarget, pickBotHost, resolveBotHost } from "./bot-host";

const hosts = [
  { serverId: "a", connected: true },
  { serverId: "b", connected: true },
  { serverId: "c", connected: false },
];

describe("pickBotHost", () => {
  it("prefers a connected host known to hold the Bot", () => {
    expect(pickBotHost({ hosts, knownServerIds: ["c", "b"], explicit: false })).toBe("b");
  });

  it("does nothing on a host without a Bot unless the Bot screen asked", () => {
    expect(pickBotHost({ hosts, knownServerIds: [], explicit: false })).toBeNull();
    expect(pickBotHost({ hosts, knownServerIds: [], explicit: true })).toBe("a");
  });

  it("returns null with nothing connected", () => {
    expect(
      pickBotHost({
        hosts: [{ serverId: "c", connected: false }],
        knownServerIds: ["c"],
        explicit: true,
      }),
    ).toBeNull();
  });
});

describe("resolveBotHost", () => {
  const both = [
    { serverId: "a", connected: true },
    { serverId: "b", connected: true },
  ];

  it("keeps the pinned host when it drops, and never moves to another host holding the same Bot", () => {
    const offline = [
      { serverId: "a", connected: false },
      { serverId: "b", connected: true },
    ];
    expect(
      resolveBotHost({ hosts: offline, pinned: "a", known: ["b", "a"], featured: ["a", "b"] }),
    ).toEqual({ serverId: "a", connected: false });
  });

  it("takes the first known host in preference order, connected or not", () => {
    expect(resolveBotHost({ hosts: both, pinned: null, known: ["b", "a"], featured: [] })).toEqual({
      serverId: "b",
      connected: true,
    });
    const aDown = [
      { serverId: "a", connected: false },
      { serverId: "b", connected: true },
    ];
    expect(resolveBotHost({ hosts: aDown, pinned: null, known: ["a", "b"], featured: [] })).toEqual(
      { serverId: "a", connected: false },
    );
  });

  it("moves on only when the pinned host was removed from the app", () => {
    expect(
      resolveBotHost({
        hosts: [{ serverId: "b", connected: true }],
        pinned: "a",
        known: ["b"],
        featured: [],
      }),
    ).toEqual({ serverId: "b", connected: true });
  });

  it("stays on an unpinned known host that is offline, and finds a host by capability otherwise", () => {
    const aDown = [
      { serverId: "a", connected: false },
      { serverId: "b", connected: true },
    ];
    expect(resolveBotHost({ hosts: aDown, pinned: null, known: ["a"], featured: ["b"] })).toEqual({
      serverId: "a",
      connected: false,
    });
    expect(resolveBotHost({ hosts: aDown, pinned: null, known: [], featured: ["a", "b"] })).toEqual(
      {
        serverId: "b",
        connected: true,
        byFeature: true,
      },
    );
    expect(resolveBotHost({ hosts: aDown, pinned: null, known: [], featured: [] })).toEqual({
      serverId: null,
      connected: false,
    });
  });
});

describe("botSyncTarget", () => {
  const connected = [{ serverId: "a", connected: true }];

  it("leaves a host picked only for its bots capability alone until the Bot screen asks", () => {
    const choice = resolveBotHost({ hosts: connected, pinned: null, known: [], featured: ["a"] });
    // Reading the memory there would create ~/alp-bot and register it as a project.
    expect(botSyncTarget(choice, connected, false)).toBeNull();
    expect(botSyncTarget(choice, connected, true)).toBe("a");
  });

  it("follows a host known to hold the Bot from anywhere", () => {
    const known = resolveBotHost({ hosts: connected, pinned: null, known: ["a"], featured: ["a"] });
    expect(botSyncTarget(known, connected, false)).toBe("a");
    const pinned = resolveBotHost({ hosts: connected, pinned: "a", known: [], featured: [] });
    expect(botSyncTarget(pinned, connected, false)).toBe("a");
  });
});
