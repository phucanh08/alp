export { validateBotIcon, type BotIconResult } from "@alp/protocol/bot-identity";

/** The first letter of the name, uppercased: the tile shown when the user skipped the icon. */
export function botIconFallbackLetter(name: string): string {
  const first = [...name.trim().normalize("NFC")][0];
  return first ? first.toLocaleUpperCase() : "";
}
