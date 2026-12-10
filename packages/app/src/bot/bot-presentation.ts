import { botIconFallbackLetter } from "./bot-icon";

export type BotVisual =
  | { kind: "default" }
  | { kind: "emoji"; glyph: string }
  | { kind: "letter"; letter: string };

export interface BotPresentation {
  label: string;
  visual: BotVisual;
}

/**
 * How the Bot shows in the sidebar row. A fresh profile keeps the generic label and the stock
 * icon; once named, the row reads the name, with the chosen emoji or, failing that, the name's
 * first letter. An unnamed Bot keeps the generic label, with the emoji the user gave it in the chat.
 */
export function resolveBotPresentation(input: {
  name: string | null;
  icon: string | null;
  defaultLabel: string;
}): BotPresentation {
  if (input.name === null) {
    const visual: BotVisual = input.icon
      ? { kind: "emoji", glyph: input.icon }
      : { kind: "default" };
    return { label: input.defaultLabel, visual };
  }
  if (input.icon) return { label: input.name, visual: { kind: "emoji", glyph: input.icon } };
  const letter = botIconFallbackLetter(input.name);
  return {
    label: input.name,
    visual: letter ? { kind: "letter", letter } : { kind: "default" },
  };
}
