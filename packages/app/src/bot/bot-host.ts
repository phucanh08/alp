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
