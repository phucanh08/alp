export type BotIconResult = { ok: true; icon: string } | { ok: false; reason: "empty" | "invalid" };

const MODIFIER = "[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]?";
const PICTOGRAPH = `\\p{Extended_Pictographic}${MODIFIER}`;
// One emoji: a flag (two regional indicators), or a pictograph with an optional variation
// selector or skin tone, joined to more pictographs by ZWJ ("👩‍💻").
const SINGLE_EMOJI = new RegExp(
  `^(?:\\p{Regional_Indicator}{2}|${PICTOGRAPH}(?:\\u200D${PICTOGRAPH})*)$`,
  "u",
);

/** The icon the user picks for the Bot: exactly one emoji, so it fits the sidebar row's slot. */
export function validateBotIcon(raw: string): BotIconResult {
  const icon = raw.trim();
  if (icon.length === 0) return { ok: false, reason: "empty" };
  return SINGLE_EMOJI.test(icon) ? { ok: true, icon } : { ok: false, reason: "invalid" };
}

/** The first letter of the name, uppercased: the tile shown when the user skipped the icon. */
export function botIconFallbackLetter(name: string): string {
  const first = [...name.trim().normalize("NFC")][0];
  return first ? first.toLocaleUpperCase() : "";
}
