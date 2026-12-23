import type { BotProfile } from "@alp/protocol/bots";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotListStore } from "@/stores/bot-list-store";
import {
  anyBotTurnEnded,
  botSettingsMode,
  findBotProfile,
  orderedBotIds,
  refreshBotList,
} from "./bot-list";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(), removeItem: vi.fn() },
}));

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  useBotListStore.setState({ byHost: {}, edits: {} });
  vi.restoreAllMocks();
});

interface Listing {
  bots: BotProfile[];
  botsDirectory: string | null;
}
const listing = (bots: BotProfile[], botsDirectory: string | null = null): Listing => ({
  bots,
  botsDirectory,
});

describe("refreshBotList", () => {
  it("caches what the daemon lists, in its order", async () => {
    const client = {
      listBotProfiles: vi.fn(async () => ({
        bots: [bot("default"), bot("devops")],
        botsDirectory: "/home/u/alp-bots",
      })),
    };
    await refreshBotList("s1", client);
    const entry = useBotListStore.getState().byHost.s1;
    expect(entry.status).toBe("ready");
    expect(entry.bots.map((candidate) => candidate.id)).toEqual(["default", "devops"]);
    expect(entry.botsDirectory).toBe("/home/u/alp-bots");
  });

  it("shares one request between callers and reads once more for a change made meanwhile", async () => {
    const first = deferred<Listing>();
    const listBots = vi
      .fn<() => Promise<Listing>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(listing([bot("default"), bot("cafe")]));
    const one = refreshBotList("s1", { listBotProfiles: listBots });
    const two = refreshBotList("s1", { listBotProfiles: listBots });
    expect(listBots).toHaveBeenCalledTimes(1);
    first.resolve(listing([bot("default")]));
    await Promise.all([one, two]);
    expect(listBots).toHaveBeenCalledTimes(2);
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.id)).toEqual(["default", "cafe"]);
  });

  it("does not put back a list that predates an edit made while it was out", async () => {
    const stale = deferred<Listing>();
    const listBots = vi
      .fn<() => Promise<Listing>>()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(listing([bot("default"), bot("ops")]));
    useBotListStore.getState().setBots("s1", [bot("default")]);
    const reading = refreshBotList("s1", { listBotProfiles: listBots });
    useBotListStore.getState().upsertBot("s1", bot("ops"));
    stale.resolve(listing([bot("default")]));
    await reading;
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.id)).toEqual(["default", "ops"]);
    expect(listBots).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good list when a read fails and says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await refreshBotList("s1", {
      listBotProfiles: async () => listing([bot("default"), bot("devops")]),
    });
    await refreshBotList("s1", {
      listBotProfiles: async () => {
        throw new Error("boom");
      },
    });
    const entry = useBotListStore.getState().byHost.s1;
    expect(entry.status).toBe("failed");
    expect(entry.bots.map((candidate) => candidate.id)).toEqual(["default", "devops"]);
  });

  it("does not mix hosts", async () => {
    await refreshBotList("s1", {
      listBotProfiles: async () => listing([bot("default"), bot("devops")]),
    });
    await refreshBotList("s2", { listBotProfiles: async () => listing([bot("default")]) });
    const { byHost } = useBotListStore.getState();
    expect(byHost.s1.bots).toHaveLength(2);
    expect(byHost.s2.bots).toHaveLength(1);
  });
});

describe("store edits", () => {
  it("adds, replaces and removes one Bot without a new read", () => {
    const store = useBotListStore.getState();
    store.setBots("s1", [bot("default")]);
    store.upsertBot("s1", bot("devops"));
    store.upsertBot("s1", bot("devops", { name: "Ops" }));
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.name)).toEqual([
      "default",
      "Ops",
    ]);
    store.removeBot("s1", "devops");
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.id)).toEqual(["default"]);
  });
});

describe("list helpers", () => {
  it("finds a profile by id", () => {
    expect(findBotProfile([bot("default"), bot("devops")], "devops")?.id).toBe("devops");
    expect(findBotProfile([bot("default")], "nope")).toBeNull();
    expect(findBotProfile(undefined, "default")).toBeNull();
  });

  it("always shows the first Bot, first when the daemon left it out", () => {
    expect(orderedBotIds(undefined)).toEqual(["default"]);
    expect(orderedBotIds([bot("devops")])).toEqual(["default", "devops"]);
    expect(orderedBotIds([bot("cafe"), bot("default"), bot("devops")])).toEqual([
      "cafe",
      "default",
      "devops",
    ]);
  });

  it("notices a Bot turn that ended, not one that started or stays idle", () => {
    expect(anyBotTurnEnded(new Map([["a", "running"]]), new Map([["a", "idle"]]))).toBe(true);
    expect(anyBotTurnEnded(new Map([["a", "idle"]]), new Map([["a", "running"]]))).toBe(false);
    expect(anyBotTurnEnded(new Map([["a", "idle"]]), new Map([["a", "idle"]]))).toBe(false);
    expect(anyBotTurnEnded(new Map(), new Map([["a", "idle"]]))).toBe(false);
  });
});

describe("botSettingsMode", () => {
  const ready = {
    supported: true,
    serverId: "s1",
    status: "ready" as const,
    bots: [bot("default")],
  };

  it("keeps the single name and icon fields for an older host, no host, or a failed first read", () => {
    expect(botSettingsMode({ ...ready, supported: false })).toBe("single");
    expect(botSettingsMode({ ...ready, serverId: null })).toBe("single");
    expect(botSettingsMode({ ...ready, status: "failed", bots: [] })).toBe("single");
  });

  it("waits for the first answer, then shows the list", () => {
    expect(botSettingsMode({ ...ready, status: "idle", bots: [] })).toBe("loading");
    expect(botSettingsMode({ ...ready, status: "loading", bots: [] })).toBe("loading");
    expect(botSettingsMode(ready)).toBe("several");
  });

  it("keeps the list when a later read fails", () => {
    expect(botSettingsMode({ ...ready, status: "failed" })).toBe("several");
  });
});
