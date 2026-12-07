import type { BotCopy } from "./bot-copy";
import { validateBotIcon } from "./bot-icon";
import { validateBotName, type BotNameResult } from "./bot-name";

export interface BotLine {
  id: string;
  role: "assistant" | "user";
  text: string;
}

export interface BotProfileProgress {
  name: string | null;
  /** The icon the user picked, shown as their answer once the icon question is settled. */
  icon: string | null;
  iconDecided: boolean;
}

/**
 * What the Bot says before it has an agent. Before it has a name those are the greeting and the
 * question; then the icon question; after, the user's answers and the acknowledgement, so a
 * relaunch still shows who the Bot is. The lines are the Bot's onboarding, not a pretend chat:
 * every later message goes to a real agent.
 */
export function buildBotLines(copy: BotCopy, profile: BotProfileProgress): BotLine[] {
  const intro: BotLine[] = [
    { id: "greeting", role: "assistant", text: copy.greeting },
    { id: "introduction", role: "assistant", text: copy.introduction },
    { id: "ask-name", role: "assistant", text: copy.askName },
  ];
  if (profile.name === null) return intro;
  const named: BotLine[] = [...intro, { id: "name", role: "user", text: profile.name }];
  if (!profile.iconDecided) {
    return [...named, { id: "ask-icon", role: "assistant", text: copy.askIcon() }];
  }
  return [
    ...named,
    { id: "ask-icon", role: "assistant", text: copy.askIcon() },
    { id: "icon", role: "user", text: profile.icon ?? copy.skippedIcon },
    { id: "acknowledge", role: "assistant", text: copy.acknowledgeName(profile.name) },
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

/** The composer's answer to Enter: a name, then an icon, then messages. */
export function resolveBotSubmit(
  copy: BotCopy,
  profile: Pick<BotProfileProgress, "name" | "iconDecided">,
  input: string,
):
  | { kind: "name"; name: string }
  | { kind: "icon"; icon: string }
  | { kind: "message"; text: string }
  | { kind: "error"; message: string }
  | { kind: "ignore" } {
  if (profile.name === null) {
    const result = validateBotName(input);
    return result.ok
      ? { kind: "name", name: result.name }
      : { kind: "error", message: describeNameError(copy, result) };
  }
  if (!profile.iconDecided) {
    const result = validateBotIcon(input);
    if (result.ok) return { kind: "icon", icon: result.icon };
    return {
      kind: "error",
      message: result.reason === "empty" ? copy.iconPlaceholder : copy.iconInvalid,
    };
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

/**
 * What the Bot screen shows before its agent exists. Onboarding replays its transcript only on
 * the visit that ran it; a Bot the host already named opens to an empty chat, so a new device is
 * not asked to name it again. After `/clear` the one line says the conversation is gone.
 */
export function buildBotScreenLines(
  copy: BotCopy,
  profile: BotProfileProgress,
  state: { onboardedHere: boolean; cleared: boolean },
): BotLine[] {
  const complete = profile.name !== null && profile.iconDecided;
  const lines = complete && !state.onboardedHere ? [] : buildBotLines(copy, profile);
  if (!state.cleared) return lines;
  return [...lines, { id: "cleared", role: "assistant", text: copy.cleared }];
}
