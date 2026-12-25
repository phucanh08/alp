export interface BotHostCandidate {
  serverId: string;
  connected: boolean;
}

/**
 * The host whose memory this app profile follows. A host that already holds the Bot (a live Bot
 * agent, a Bot directory the profile remembers, or a workspace on that directory) comes first, so
 * opening the sidebar never creates a Bot directory on a host that has no Bot. `explicit` is the
 * Bot screen, where the user asked for the Bot: with no such host the first connected one is used.
 */
export function pickBotHost(input: {
  hosts: readonly BotHostCandidate[];
  /** Hosts known to hold a Bot, in preference order. */
  knownServerIds: readonly string[];
  explicit: boolean;
}): string | null {
  const connected = input.hosts.filter((host) => host.connected);
  for (const serverId of input.knownServerIds) {
    if (connected.some((host) => host.serverId === serverId)) return serverId;
  }
  return input.explicit ? (connected[0]?.serverId ?? null) : null;
}

export interface BotHostChoice {
  /** The host that holds the Bot, connected or not; null when none is known. */
  serverId: string | null;
  connected: boolean;
  /**
   * Set when nothing ties the host to a Bot yet: it was picked only because it reports `bots`.
   * Lists may be read there, but only the Bot screen may make the Bot's directory on it.
   */
  byFeature?: true;
}

/**
 * The one rule for which host a Bot lives on, shared by the sidebar, the Bot screen, the list, the
 * Việc column, the Main's strip and the reply chip. Bot ids are unique per host only, so two hosts
 * can both hold a `devops`; this picks one and sticks to it.
 *
 * - The host this profile pinned wins while the app still has it, connected or not. A dropped
 *   host shows the Bot offline; it never hands the open chat to another host's Bot.
 * - Without a pin, the first host in `known` (preference order) that the app has. A connected one
 *   is not preferred over an offline one: the Bot does not hop when a host drops.
 * - A device that never opened a Bot finds a connected host by its `bots` capability.
 */
export function resolveBotHost(input: {
  hosts: readonly BotHostCandidate[];
  pinned: string | null;
  known: readonly string[];
  featured: readonly string[];
}): BotHostChoice {
  const byId = new Map(input.hosts.map((host) => [host.serverId, host]));
  const pinned = input.pinned ? byId.get(input.pinned) : undefined;
  if (pinned) return { serverId: pinned.serverId, connected: pinned.connected };
  const knownId = input.known.find((id) => byId.has(id));
  const knownHost = knownId ? byId.get(knownId) : undefined;
  if (knownHost) return { serverId: knownHost.serverId, connected: knownHost.connected };
  const featured = input.hosts.find(
    (host) => host.connected && input.featured.includes(host.serverId),
  );
  return featured
    ? { serverId: featured.serverId, connected: true, byFeature: true }
    : { serverId: null, connected: false };
}

/**
 * The host this app reads or writes the Bot's memory on: the host `resolveBotHost` chose, only
 * while it is connected. A host chosen only for its `bots` capability, or none at all, is used only
 * by the Bot screen (`explicit`), to make a first Bot there.
 */
export function botSyncTarget(
  choice: BotHostChoice,
  hosts: readonly BotHostCandidate[],
  explicit: boolean,
): string | null {
  if (choice.serverId) {
    // Reading the memory makes `~/alp-bot` and registers it as a project, so a fresh host that
    // only reports `bots` would get one on first launch, before anyone opened the Bot.
    if (choice.byFeature && !explicit) return null;
    return choice.connected ? choice.serverId : null;
  }
  return explicit ? (hosts.find((host) => host.connected)?.serverId ?? null) : null;
}
