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

  it("takes the icon an unnamed Bot gave itself in the chat", async () => {
    const { client } = fakeHost("# Bot memory\n\n- Icon: 🐱\n");
    expect(await syncBotProfile({ client, directory: "/h", local: EMPTY })).toEqual({
      source: "host",
      profile: { name: null, icon: "🐱", iconDecided: true },
    });
  });

  it("stays unnamed when neither side has a name or an icon", async () => {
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

/** A host with a real tree of files, so the project layout's folders can be checked. */
function fakeTree(files: Record<string, string>) {
  const tree = new Map<string, { text: string; version: number }>(
    Object.entries(files).map(([path, text]) => [path, { text, version: 1 }]),
  );
  const directories = new Set<string>(["."]);
  for (const path of tree.keys()) {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      directories.add(parts.slice(0, index).join("/"));
    }
  }
  const created: string[] = [];
  const client: BotMemoryClient = {
    listDirectory: async (_cwd, parent) => {
      if (!directories.has(parent)) throw new Error(`No such directory: ${parent}`);
      const prefix = parent === "." ? "" : `${parent}/`;
      const names = new Set<string>();
      for (const path of [...tree.keys(), ...directories]) {
        if (
          path !== parent &&
          path.startsWith(prefix) &&
          !path.slice(prefix.length).includes("/")
        ) {
          names.add(path.slice(prefix.length));
        }
      }
      return { entries: [...names].map((name) => ({ name })) };
    },
    readFile: async (_cwd, path) => {
      const file = tree.get(path);
      if (!file) throw new Error(`No such file: ${path}`);
      return { bytes: new TextEncoder().encode(file.text), modifiedAt: `v${file.version}` };
    },
    createFileEntry: async ({ parentPath, name, kind }) => {
      const path = parentPath === "." ? name : `${parentPath}/${name}`;
      if (tree.has(path) || directories.has(path)) {
        return { success: false, error: `"${name}" already exists` };
      }
      created.push(path);
      if (kind === "directory") directories.add(path);
      else tree.set(path, { text: "", version: 1 });
      return { success: true, error: null };
    },
    writeFile: async ({ path, content, expectedModifiedAt }) => {
      const file = tree.get(path);
      if (!file || expectedModifiedAt !== `v${file.version}`) return { status: "conflict" };
      tree.set(path, { text: content, version: file.version + 1 });
      return { status: "written" };
    },
  };
  return { client, tree, created };
}

describe("project memory layout", () => {
  it("reads the identity from .alp/memory, or from the old root file before it moved", async () => {
    const moved = fakeTree({ ".alp/memory/MEMORY.md": "- Name: Cafe\n" });
    expect(await readBotProfile(moved.client, "/h/alp-bot", "project")).toMatchObject({
      name: "Cafe",
    });
    const old = fakeTree({ "MEMORY.md": "- Name: Mây\n" });
    expect(await readBotProfile(old.client, "/h/alp-bot", "project")).toMatchObject({
      name: "Mây",
    });
    expect(await readBotProfile(fakeTree({}).client, "/h/alp-bot", "project")).toBeNull();
  });

  it("creates .alp/memory/MEMORY.md, keeping what the old root file held", async () => {
    const { client, tree, created } = fakeTree({
      "MEMORY.md": "# Bot memory\n\n## About you\n- likes tea\n",
    });
    await writeBotProfile(
      client,
      "/h/alp-bot",
      { name: "Cafe", icon: null, iconDecided: true },
      "project",
    );
    expect(created).toEqual([".alp", ".alp/memory", ".alp/memory/MEMORY.md"]);
    const text = tree.get(".alp/memory/MEMORY.md")?.text ?? "";
    expect(text).toContain("- Name: Cafe");
    expect(text).toContain("- likes tea");
    expect(tree.get("MEMORY.md")?.text).not.toContain("Cafe");
  });

  it("starts a new Bot from the project template", async () => {
    const { client, tree } = fakeTree({});
    await writeBotProfile(
      client,
      "/h/alp-bot",
      { name: "Cafe", icon: "☕", iconDecided: true },
      "project",
    );
    const text = tree.get(".alp/memory/MEMORY.md")?.text ?? "";
    expect(text).toContain("- Name: Cafe\n- Icon: ☕");
    expect(text).toContain("## Topics");
    expect(text).not.toContain("projects/");
  });

  it("updates the identity in place when .alp/memory already exists", async () => {
    const { client, tree, created } = fakeTree({
      ".alp/memory/MEMORY.md":
        "# Bot memory\n\n- Name: Old\n\n## Topics\n- [User](about-user.md): tea\n",
    });
    await writeBotProfile(
      client,
      "/h/alp-bot",
      { name: "New", icon: null, iconDecided: false },
      "project",
    );
    expect(created).toEqual([]);
    expect(tree.get(".alp/memory/MEMORY.md")?.text).toBe(
      "# Bot memory\n\n- Name: New\n\n## Topics\n- [User](about-user.md): tea\n",
    );
  });
});
