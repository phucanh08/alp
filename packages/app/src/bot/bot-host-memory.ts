import {
  applyBotProfileToMemory,
  botMemoryPath,
  parseBotMemory,
  type BotMemoryLayout,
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

function splitPath(relative: string): { parent: string; name: string } {
  const at = relative.lastIndexOf("/");
  return at === -1
    ? { parent: ".", name: relative }
    : { parent: relative.slice(0, at), name: relative.slice(at + 1) };
}

/** A file under the Bot's directory as it is on the host, or null when it (or its folder) is missing. */
async function readStoredFile(
  client: BotMemoryClient,
  directory: string,
  relative: string,
): Promise<StoredMemory | null> {
  const { parent, name } = splitPath(relative);
  // A missing `.alp/memory` is "no file yet"; a Bot directory that cannot be listed is an error.
  const listing =
    parent === "."
      ? await client.listDirectory(directory, parent)
      : await client.listDirectory(directory, parent).catch(() => null);
  if (!listing?.entries.some((entry) => entry.name === name)) return null;
  const file = await client.readFile(directory, relative);
  return { text: new TextDecoder().decode(file.bytes), modifiedAt: file.modifiedAt };
}

/** The memory index for `layout`, falling back to the old root file before the daemon moved it. */
async function readMemoryFile(
  client: BotMemoryClient,
  directory: string,
  layout: BotMemoryLayout,
): Promise<StoredMemory | null> {
  const stored = await readStoredFile(client, directory, botMemoryPath(layout));
  if (stored || layout === "root") return stored;
  // COMPAT(botProjectMemory): the daemon moves the old file on the Bot's next launch.
  return readStoredFile(client, directory, botMemoryPath("root"));
}

/** Creates each missing folder of `relative`, then the empty file. An existing entry is fine. */
async function createMemoryFile(
  client: BotMemoryClient,
  directory: string,
  relative: string,
): Promise<void> {
  const parts = relative.split("/");
  let parent = ".";
  for (const [index, name] of parts.entries()) {
    const kind = index === parts.length - 1 ? "file" : "directory";
    const created = await client.createFileEntry({
      cwd: directory,
      parentPath: parent,
      name,
      kind,
    });
    if (!created.success && !created.error?.includes("already exists")) {
      throw new Error(created.error ?? "Could not create the Bot's memory");
    }
    parent = parent === "." ? name : `${parent}/${name}`;
  }
}

/** The Bot's identity from the host, or null when the host has no memory file yet. */
export async function readBotProfile(
  client: BotMemoryClient,
  directory: string,
  layout: BotMemoryLayout = "root",
): Promise<BotMemoryProfile | null> {
  const stored = await readMemoryFile(client, directory, layout);
  return stored ? parseBotMemory(stored.text) : null;
}

/**
 * Writes the identity into `MEMORY.md`, creating the file and keeping everything else in it. In the
 * project layout a Bot whose old root file was not moved yet starts from that file, so the move
 * keeps everything it held.
 */
export async function writeBotProfile(
  client: BotMemoryClient,
  directory: string,
  profile: BotMemoryProfile,
  layout: BotMemoryLayout = "root",
): Promise<void> {
  const relative = botMemoryPath(layout);
  let stored = await readStoredFile(client, directory, relative);
  let base = stored?.text ?? null;
  if (!stored) {
    if (layout === "project") {
      base = (await readStoredFile(client, directory, botMemoryPath("root")))?.text ?? null;
    }
    await createMemoryFile(client, directory, relative);
    stored = await readStoredFile(client, directory, relative);
    if (!stored) throw new Error("Could not create the Bot's memory");
  }
  const result = await client.writeFile({
    cwd: directory,
    path: relative,
    content: applyBotProfileToMemory(base === "" ? null : base, profile, layout),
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
 * profile if there is one (a profile from before the memory existed); otherwise it keeps only an
 * icon the Bot was given in the chat, and the screen keeps suggesting a name.
 */
export async function syncBotProfile(input: {
  client: BotMemoryClient;
  directory: string;
  local: BotMemoryProfile;
  layout?: BotMemoryLayout;
}): Promise<BotProfileSyncResult> {
  const layout = input.layout ?? "root";
  const host = await readBotProfile(input.client, input.directory, layout);
  if (host?.name) return { source: "host", profile: host };
  if (input.local.name !== null) {
    await writeBotProfile(input.client, input.directory, input.local, layout);
    return { source: "local", profile: input.local };
  }
  // An unnamed Bot can still pick its own icon when the user asks for one in the chat.
  if (host?.iconDecided) return { source: "host", profile: host };
  return { source: "none" };
}
