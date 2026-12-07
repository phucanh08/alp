export const BOT_NAME_MAX_LENGTH = 32;

export type BotNameResult =
  | { ok: true; name: string }
  | { ok: false; reason: "empty" | "too-long" | "invalid" };

const WRAPPING_QUOTES = /^["'“”‘’«»`]+|["'“”‘’«»`]+$/gu;
// Control characters (newlines included) and angle brackets, which would read as markup.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f<>]/u;

/**
 * The name the user gives the Bot. Trimmed, inner whitespace collapsed, wrapping quotes removed
 * ("call it 'Mia'" typed as `"Mia"` still names it Mia). Length counts characters, not UTF-16
 * units, so an emoji or a Vietnamese letter with marks is one.
 */
export function validateBotName(raw: string): BotNameResult {
  if (FORBIDDEN.test(raw.replace(/\s+/gu, " "))) return { ok: false, reason: "invalid" };
  const name = raw.trim().replace(WRAPPING_QUOTES, "").replace(/\s+/gu, " ").trim();
  if (name.length === 0) return { ok: false, reason: "empty" };
  if ([...name].length > BOT_NAME_MAX_LENGTH) return { ok: false, reason: "too-long" };
  return { ok: true, name };
}
