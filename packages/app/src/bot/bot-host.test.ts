import { describe, expect, it } from "vitest";
import { pickBotHost } from "./bot-host";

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
