import { describe, expect, it } from "vitest";
import {
  readBotProfile,
  syncBotProfile,
  writeBotProfile,
  type BotMemoryClient,
} from "./bot-host-memory";
import { BOT_MEMORY_FILE } from "./bot-memory";

function fakeHost(initial: string | null) {
  const state = { text: initial, version: 1, writes: 0 };
  const client: BotMemoryClient = {
    listDirectory: async () => ({
      entries: state.text === null ? [] : [{ name: BOT_MEMORY_FILE }],
    }),
    readFile: async () => ({
      bytes: new TextEncoder().encode(state.text ?? ""),
      modifiedAt: `v${state.version}`,
    }),
    createFileEntry: async () => {
      state.text = "";
      return { success: true, error: null };
    },
    writeFile: async (input) => {
      if (input.expectedModifiedAt !== `v${state.version}`) return { status: "conflict" };
      state.text = input.content;
      state.version += 1;
      state.writes += 1;
      return { status: "written" };
    },
  };
  return { client, state };
}

const EMPTY = { name: null, icon: null, iconDecided: false };

describe("syncBotProfile", () => {
  it("adopts the host's name even when this profile is empty, so no onboarding runs", async () => {
    const { client, state } = fakeHost("# Bot memory\n\n- Name: Cafe\n- Icon: ☕\n");
    const result = await syncBotProfile({ client, directory: "/h/alp-bot", local: EMPTY });
    expect(result).toEqual({
      source: "host",
      profile: { name: "Cafe", icon: "☕", iconDecided: true },
    });
    expect(state.writes).toBe(0);
  });

  it("lets the host win over a different local name", async () => {
    const { client } = fakeHost("- Name: Cafe\n- Icon: none\n");
    const result = await syncBotProfile({
      client,
      directory: "/h",
      local: { name: "Mây", icon: null, iconDecided: true },
    });
    expect(result).toMatchObject({ source: "host", profile: { name: "Cafe" } });
  });

  it("stays unnamed when neither side has a name, so onboarding runs", async () => {
    const { client, state } = fakeHost(null);
    expect(await syncBotProfile({ client, directory: "/h", local: EMPTY })).toEqual({
      source: "none",
    });
    expect(state.text).toBeNull();
  });

  it("pushes a local name to a host that has none", async () => {
    const { client, state } = fakeHost("# Bot memory\n\n## About you\n- a fact\n");
    const local = { name: "Mây", icon: null, iconDecided: true };
    expect(await syncBotProfile({ client, directory: "/h", local })).toEqual({
      source: "local",
      profile: local,
    });
    expect(state.text).toContain("- Name: Mây");
    expect(state.text).toContain("- a fact");
  });
});

describe("writeBotProfile", () => {
  it("creates the memory file when the host has none", async () => {
    const { client, state } = fakeHost(null);
    await writeBotProfile(client, "/h", { name: "Mia", icon: "🐱", iconDecided: true });
    expect(await readBotProfile(client, "/h")).toEqual({
      name: "Mia",
      icon: "🐱",
      iconDecided: true,
    });
    expect(state.text).toContain("## About you");
  });

  it("fails when the file changed underneath the write", async () => {
    const { client, state } = fakeHost("- Name: A\n");
    const racing: BotMemoryClient = {
      ...client,
      writeFile: async (input) => {
        state.version += 1;
        return client.writeFile(input);
      },
    };
    await expect(
      writeBotProfile(racing, "/h", { name: "B", icon: null, iconDecided: false }),
    ).rejects.toThrow(/changed/);
  });
});
