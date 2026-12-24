import type { BotCopy } from "./bot-copy";
import type { BotNameResult } from "./bot-name";

export interface BotLine {
  id: string;
  role: "assistant" | "user";
  text: string;
}

/**
 * What the Bot says before it has an agent: a greeting and, while it has no name, a suggestion to
 * give it one. The suggestion never gates the composer; the first message goes to a real agent,
 * which renames itself in its memory when the user asks in any wording.
 */
function buildBotIntroLines(copy: BotCopy): BotLine[] {
  return [
    { id: "greeting", role: "assistant", text: copy.greeting },
    { id: "introduction", role: "assistant", text: copy.introduction },
    { id: "suggest-profile", role: "assistant", text: copy.suggestProfile },
  ];
}

export function describeNameError(
  copy: BotCopy,
  result: Extract<BotNameResult, { ok: false }>,
): string {
  if (result.reason === "empty") return copy.nameEmpty;
  if (result.reason === "too-long") return copy.nameTooLong;
  return copy.nameInvalid;
}

export interface BotHostAvailability {
  serverId: string;
  label: string;
  connected: boolean;
}

export type BotSendTarget =
  | { kind: "host"; serverId: string }
  | { kind: "no-host" }
  | { kind: "offline"; label: string };

/**
 * Where a first message goes. The Bot needs a host only to answer, so this runs on send, not when
 * the screen opens. A host that is connected wins; with hosts but none connected the user is told
 * which one to reconnect. `ownerServerId` is the host that holds the Bot: it is the only target,
 * connected or not, so a first message after `/clear` never starts another Bot on another host.
 * Only when no host holds the Bot is the first connected one taken.
 */
export function resolveBotSendTarget(
  hosts: readonly BotHostAvailability[],
  ownerServerId: string | null = null,
): BotSendTarget {
  if (hosts.length === 0) return { kind: "no-host" };
  const owner = ownerServerId ? hosts.find((host) => host.serverId === ownerServerId) : undefined;
  if (owner) {
    return owner.connected
      ? { kind: "host", serverId: owner.serverId }
      : { kind: "offline", label: owner.label };
  }
  const connected = hosts.find((host) => host.connected);
  if (connected) return { kind: "host", serverId: connected.serverId };
  return { kind: "offline", label: hosts[0].label };
}

/**
 * What the Bot screen shows before its agent exists. An unnamed Bot greets and suggests a name; a
 * Bot the host already named opens to an empty chat. After `/clear` the one line says the
 * conversation is gone.
 */
export function buildBotScreenLines(
  copy: BotCopy,
  profile: { name: string | null },
  state: { cleared: boolean },
): BotLine[] {
  const lines = profile.name === null ? buildBotIntroLines(copy) : [];
  if (!state.cleared) return lines;
  return [...lines, { id: "cleared", role: "assistant", text: copy.cleared }];
}
