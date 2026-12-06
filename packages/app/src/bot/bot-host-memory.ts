import {
  BOT_MEMORY_FILE,
  applyBotProfileToMemory,
  parseBotMemory,
  type BotMemoryProfile,
} from "./bot-memory";

/** The slice of the daemon client the Bot's memory needs; every call is an existing file RPC. */
export interface BotMemoryClient {
  listDirectory(cwd: string, path: string): Promise<{ entries: readonly { name: string }[] }>;
  readFile(cwd: string, path: string): Promise<{ bytes: Uint8Array; modifiedAt: string }>;
  createFileEntry(input: {
    cwd: string;
    parentPath: string;
    name: string;
    kind: "file" | "directory";
  }): Promise<{ success: boolean; error: string | null }>;
  writeFile(input: {
    cwd: string;
    path: string;
    content: string;
    expectedModifiedAt: string;
  }): Promise<{ status: "written" | "conflict" | "error"; error?: string }>;
}

interface StoredMemory {
  text: string;
  modifiedAt: string;
}

/** The memory file as it is on the host, or null when it does not exist yet. */
async function readMemoryFile(
  client: BotMemoryClient,
  directory: string,
): Promise<StoredMemory | null> {
  const listing = await client.listDirectory(directory, ".");
  if (!listing.entries.some((entry) => entry.name === BOT_MEMORY_FILE)) return null;
  const file = await client.readFile(directory, BOT_MEMORY_FILE);
  return { text: new TextDecoder().decode(file.bytes), modifiedAt: file.modifiedAt };
}

/** The Bot's identity from the host, or null when the host has no memory file yet. */
export async function readBotProfile(
  client: BotMemoryClient,
  directory: string,
): Promise<BotMemoryProfile | null> {
  const stored = await readMemoryFile(client, directory);
  return stored ? parseBotMemory(stored.text) : null;
}

/** Writes the identity into `MEMORY.md`, creating the file and keeping everything else in it. */
export async function writeBotProfile(
  client: BotMemoryClient,
  directory: string,
  profile: BotMemoryProfile,
): Promise<void> {
  let stored = await readMemoryFile(client, directory);
  if (!stored) {
    const created = await client.createFileEntry({
      cwd: directory,
      parentPath: ".",
      name: BOT_MEMORY_FILE,
      kind: "file",
    });
    if (!created.success) throw new Error(created.error ?? "Could not create the Bot's memory");
    stored = await readMemoryFile(client, directory);
    if (!stored) throw new Error("Could not create the Bot's memory");
  }
  const result = await client.writeFile({
    cwd: directory,
    path: BOT_MEMORY_FILE,
    content: applyBotProfileToMemory(stored.text === "" ? null : stored.text, profile),
    expectedModifiedAt: stored.modifiedAt,
  });
  if (result.status !== "written") {
    throw new Error(
      result.status === "conflict"
        ? "The Bot's memory changed while saving; try again"
        : (result.error ?? "Could not save the Bot's memory"),
    );
  }
}

export type BotProfileSyncResult =
  | { source: "host"; profile: BotMemoryProfile }
  | { source: "local"; profile: BotMemoryProfile }
  | { source: "none" };

/**
 * Reconciles this app profile with the host. The host wins when it already names the Bot, so a
 * new device shows the configured name and never asks again. A host with no name takes the local
 * profile if there is one (a profile from before the memory existed), and otherwise stays
 * unnamed so onboarding runs.
 */
export async function syncBotProfile(input: {
  client: BotMemoryClient;
  directory: string;
  local: BotMemoryProfile;
}): Promise<BotProfileSyncResult> {
  const host = await readBotProfile(input.client, input.directory);
  if (host?.name) return { source: "host", profile: host };
  if (input.local.name !== null) {
    await writeBotProfile(input.client, input.directory, input.local);
    return { source: "local", profile: input.local };
  }
  return { source: "none" };
}
