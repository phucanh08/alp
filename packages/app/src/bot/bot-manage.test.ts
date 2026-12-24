import type { BotProfile } from "@alp/protocol/bots";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBotListStore } from "@/stores/bot-list-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { removeBotProfile, submitBotForm, type BotManageClient } from "./bot-manage";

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

function client(overrides: Partial<BotManageClient> = {}): BotManageClient {
  return {
    createBot: vi.fn(async (options) => bot("devops", { name: options.name })),
    updateBot: vi.fn(async (options) => bot(options.id, { name: options.name ?? options.id })),
    deleteBot: vi.fn(async () => undefined),
    ...overrides,
  };
}

afterEach(() => {
  useBotListStore.setState({ byHost: {}, edits: {} });
  useBotProfileStore.setState({ name: null, icon: null, iconDecided: false, botHostId: null });
});

describe("submitBotForm", () => {
  it("adds a created Bot to the host's list at once and remembers the host", async () => {
    useBotListStore.getState().setBots("s1", [bot("default")]);
    const fake = client();
    const created = await submitBotForm({
      client: fake,
      serverId: "s1",
      submission: { kind: "create", request: { name: "DevOps" } },
    });
    expect(created.id).toBe("devops");
    expect(fake.createBot).toHaveBeenCalledWith({ name: "DevOps" });
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.id)).toEqual([
      "default",
      "devops",
    ]);
    expect(useBotProfileStore.getState().botHostId).toBe("s1");
  });

  it("applies an update to the Bot it names and no other", async () => {
    useBotListStore.getState().setBots("s1", [bot("default"), bot("devops"), bot("cafe")]);
    await submitBotForm({
      client: client(),
      serverId: "s1",
      submission: { kind: "update", request: { id: "devops", name: "Ops" } },
    });
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.name)).toEqual([
      "default",
      "Ops",
      "cafe",
    ]);
  });

  it("keeps the first Bot's cached name and icon in step with an edit", async () => {
    useBotProfileStore.setState({ name: "Old", icon: null, iconDecided: false });
    useBotListStore.getState().setBots("s1", [bot("default", { name: "Old" })]);
    await submitBotForm({
      client: client({
        updateBot: vi.fn(async () => bot("default", { name: "Cafe", icon: "☕" })),
      }),
      serverId: "s1",
      submission: { kind: "update", request: { id: "default", name: "Cafe", icon: "☕" } },
    });
    expect(useBotProfileStore.getState()).toMatchObject({
      name: "Cafe",
      icon: "☕",
      iconDecided: true,
    });
  });

  it("leaves the first Bot's cache alone when another Bot is edited", async () => {
    useBotProfileStore.setState({ name: "Cafe", icon: "☕", iconDecided: true });
    await submitBotForm({
      client: client(),
      serverId: "s1",
      submission: { kind: "update", request: { id: "devops", name: "Ops" } },
    });
    expect(useBotProfileStore.getState()).toMatchObject({ name: "Cafe", icon: "☕" });
  });

  it("changes nothing when the host refuses", async () => {
    useBotListStore.getState().setBots("s1", [bot("default")]);
    await expect(
      submitBotForm({
        client: client({
          createBot: vi.fn(async () => {
            throw new Error("Project is not a directory");
          }),
        }),
        serverId: "s1",
        submission: { kind: "create", request: { name: "DevOps" } },
      }),
    ).rejects.toThrow("Project is not a directory");
    expect(useBotListStore.getState().byHost.s1.bots).toHaveLength(1);
    expect(useBotProfileStore.getState().botHostId).toBeNull();
  });
});

describe("removeBotProfile", () => {
  it("drops the Bot from the list once the host removed it", async () => {
    useBotListStore.getState().setBots("s1", [bot("default"), bot("devops")]);
    const fake = client();
    await removeBotProfile({ client: fake, serverId: "s1", botId: "devops" });
    expect(fake.deleteBot).toHaveBeenCalledWith("devops");
    expect(useBotListStore.getState().byHost.s1.bots.map((b) => b.id)).toEqual(["default"]);
  });

  it("keeps the Bot when the host refuses", async () => {
    useBotListStore.getState().setBots("s1", [bot("default"), bot("devops")]);
    await expect(
      removeBotProfile({
        client: client({
          deleteBot: vi.fn(async () => {
            throw new Error("The default Bot cannot be removed");
          }),
        }),
        serverId: "s1",
        botId: "devops",
      }),
    ).rejects.toThrow("cannot be removed");
    expect(useBotListStore.getState().byHost.s1.bots).toHaveLength(2);
  });
});
