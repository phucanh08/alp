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
    ? { serverId: featured.serverId, connected: true }
    : { serverId: null, connected: false };
}

/**
 * The host this app reads or writes the Bot's memory on: the host `resolveBotHost` chose, only
 * while it is connected. With no host chosen at all, the Bot screen (`explicit`) may use the first
 * connected one, to make a first Bot there.
 */
export function botSyncTarget(
  choice: BotHostChoice,
  hosts: readonly BotHostCandidate[],
  explicit: boolean,
): string | null {
  if (choice.serverId) return choice.connected ? choice.serverId : null;
  return explicit ? (hosts.find((host) => host.connected)?.serverId ?? null) : null;
}
