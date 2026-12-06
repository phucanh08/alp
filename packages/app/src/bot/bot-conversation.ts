import type { BotCopy } from "./bot-copy";
import { validateBotName, type BotNameResult } from "./bot-name";

export interface BotLine {
  id: string;
  role: "assistant" | "user";
  text: string;
}

/**
 * What the Bot says before it has an agent. Before it has a name those are the greeting and the
 * question; after, the user's answer and the acknowledgement, so a relaunch still shows who the
 * Bot is. The lines are the Bot's onboarding, not a pretend chat: every later message goes to a
 * real agent.
 */
export function buildBotLines(copy: BotCopy, name: string | null): BotLine[] {
  const intro: BotLine[] = [
    { id: "greeting", role: "assistant", text: copy.greeting },
    { id: "introduction", role: "assistant", text: copy.introduction },
  ];
  if (name === null) {
    return [...intro, { id: "ask-name", role: "assistant", text: copy.askName }];
  }
  return [
    ...intro,
    { id: "ask-name", role: "assistant", text: copy.askName },
    { id: "name", role: "user", text: name },
    { id: "acknowledge", role: "assistant", text: copy.acknowledgeName(name) },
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

/** The composer's answer to Enter: a name while the Bot has none, a message after. */
export function resolveBotSubmit(
  copy: BotCopy,
  name: string | null,
  input: string,
):
  | { kind: "name"; name: string }
  | { kind: "message"; text: string }
  | { kind: "error"; message: string }
  | { kind: "ignore" } {
  if (name === null) {
    const result = validateBotName(input);
    return result.ok
      ? { kind: "name", name: result.name }
      : { kind: "error", message: describeNameError(copy, result) };
  }
  const text = input.trim();
  return text ? { kind: "message", text } : { kind: "ignore" };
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
 * which one to reconnect.
 */
export function resolveBotSendTarget(hosts: readonly BotHostAvailability[]): BotSendTarget {
  if (hosts.length === 0) return { kind: "no-host" };
  const connected = hosts.find((host) => host.connected);
  if (connected) return { kind: "host", serverId: connected.serverId };
  return { kind: "offline", label: hosts[0].label };
}
