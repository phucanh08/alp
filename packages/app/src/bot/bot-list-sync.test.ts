import type { BotProfile } from "@alp/protocol/bots";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBotListStore } from "@/stores/bot-list-store";
import { refreshBotList } from "./bot-list";
import {
  acquireBotListSync,
  type BotListObservation,
  type BotListSyncClient,
} from "./bot-list-sync";

type Observer = Parameters<BotListObservation["subscribe"]>[0];

function bot(id: string, overrides: Partial<BotProfile> = {}): BotProfile {
  return {
    id,
    name: id,
    icon: null,
    specialty: "",
    provider: null,
    model: null,
    projects: [],
    directory: `/home/u/alp-bots/${id}`,
    ...overrides,
  };
}

/** A client whose `observeBotProfiles` behaves like the real one: snapshot on subscribe. */
class FakeClient implements BotListSyncClient {
  list = vi.fn<() => Promise<{ bots: BotProfile[]; botsDirectory: string | null }>>();
  observeCalls = 0;
  released = 0;
  private observers = new Set<Observer>();

  listBotProfiles() {
    return this.list();
  }
  observeBotProfiles(): BotListObservation {
    this.observeCalls += 1;
    return {
      subscribe: (observer) => {
        this.observers.add(observer);
        observer.snapshot({});
        return () => {
          this.observers.delete(observer);
        };
      },
      release: async () => {
        this.released += 1;
      },
    };
  }
  push(bots: BotProfile[]) {
    for (const observer of this.observers) {
      observer.update({
        type: "bot.profiles.update",
        payload: { bots, botsDirectory: "/home/u/alp-bots" },
      });
    }
  }
}

const ids = (serverId: string) =>
  useBotListStore.getState().byHost[serverId]?.bots.map((b) => b.id);

describe("acquireBotListSync", () => {
  beforeEach(() => useBotListStore.setState({ byHost: {}, edits: {} }));
  afterEach(() => useBotListStore.setState({ byHost: {}, edits: {} }));

  it("reads the list on subscribe, then takes each pushed list as it comes", async () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({ bots: [bot("default"), bot("ops")], botsDirectory: null });
    const release = acquireBotListSync("srv", client);
    await vi.waitFor(() => expect(ids("srv")).toEqual(["default", "ops"]));

    // `alp bot rm ops` on the CLI, then `alp bot add qa`.
    client.push([bot("default")]);
    expect(ids("srv")).toEqual(["default"]);
    client.push([bot("default"), bot("qa")]);
    expect(ids("srv")).toEqual(["default", "qa"]);
    expect(useBotListStore.getState().byHost.srv?.botsDirectory).toBe("/home/u/alp-bots");
    release();
  });

  it("never lets a read that was out before a push put the older list back", async () => {
    const client = new FakeClient();
    let answer: (value: { bots: BotProfile[]; botsDirectory: string | null }) => void = () => {};
    client.list
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ bots: [bot("default")], botsDirectory: null });
    const release = acquireBotListSync("srv", client);
    client.push([bot("default")]);
    answer({ bots: [bot("default"), bot("ops")], botsDirectory: null });
    await vi.waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));
    await refreshBotList("srv", client);
    expect(ids("srv")).toEqual(["default"]);
    release();
  });

  it("shares one subscription between holders and releases it with the last", () => {
    const client = new FakeClient();
    client.list.mockResolvedValue({ bots: [bot("default")], botsDirectory: null });
    const first = acquireBotListSync("srv", client);
    const second = acquireBotListSync("srv", client);
    expect(client.observeCalls).toBe(1);
    first();
    expect(client.released).toBe(0);
    second();
    expect(client.released).toBe(1);
  });
});
