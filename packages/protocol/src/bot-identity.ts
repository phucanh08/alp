/**
 * What a Bot is called and how it looks: the name and icon the user gives it, and the identity list
 * at the top of its `MEMORY.md` where they are kept. Shared by the app and the daemon so both read
 * and write the same lines.
 */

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

/**
 * The Bot's long-term memory is plain Markdown in its own directory on the host, so it outlives
 * any conversation and is the same on every device. `MEMORY.md` carries the Bot's identity in a
 * short list at the top. The user can open and edit the files.
 *
 * Two layouts. `project`: the Bot's directory is a project like any other, and its memory is the
 * project memory in `.alp/memory` (`MEMORY.md` index, topic files such as `project-<name>.md`),
 * which the Bot edits through the memory tools. `root` is the older layout for a host without
 * `botProjectMemory`: `MEMORY.md` and `projects/<name>.md` in the directory root.
 */
export const BOT_MEMORY_FILE = "MEMORY.md";
export const BOT_PROJECTS_DIRECTORY = "projects";
export const BOT_PROJECT_MEMORY_DIRECTORY = ".alp/memory";

// COMPAT(botProjectMemory): added in v0.20.0, drop "root" after the next stable release.
export type BotMemoryLayout = "project" | "root";

/** `MEMORY.md` relative to the Bot's directory. */
export function botMemoryPath(layout: BotMemoryLayout): string {
  return layout === "project"
    ? `${BOT_PROJECT_MEMORY_DIRECTORY}/${BOT_MEMORY_FILE}`
    : BOT_MEMORY_FILE;
}

/** What the identity list at the top of `MEMORY.md` holds. */
export interface BotMemoryProfile {
  name: string | null;
  /** The emoji picked for the Bot; null with `iconDecided` means the user skipped it. */
  icon: string | null;
  /** True once the icon question is settled, by an emoji or by skipping. */
  iconDecided: boolean;
}

const EMPTY_ICON_WORD = "none";
const IDENTITY_LINE = /^\s*[-*]\s*(name|icon)\s*:\s*(.*?)\s*$/iu;

function identityEnd(lines: readonly string[]): number {
  const end = lines.findIndex((line) => line.startsWith("## "));
  return end === -1 ? lines.length : end;
}

/** Reads the identity list. A missing or invalid value counts as "not set", never as an error. */
export function parseBotMemory(text: string): BotMemoryProfile {
  const lines = text.split(/\r?\n/u);
  const profile: BotMemoryProfile = { name: null, icon: null, iconDecided: false };
  for (const line of lines.slice(0, identityEnd(lines))) {
    const match = IDENTITY_LINE.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2];
    if (key === "name") {
      const result = validateBotName(value);
      if (result.ok) profile.name = result.name;
    } else if (value === "" || value.toLowerCase() === EMPTY_ICON_WORD) {
      profile.icon = null;
      profile.iconDecided = true;
    } else {
      const result = validateBotIcon(value);
      if (result.ok) {
        profile.icon = result.icon;
        profile.iconDecided = true;
      }
    }
  }
  return profile;
}

function identityLines(profile: BotMemoryProfile): string[] {
  const lines: string[] = [];
  if (profile.name !== null) lines.push(`- Name: ${profile.name}`);
  if (profile.iconDecided) lines.push(`- Icon: ${profile.icon ?? EMPTY_ICON_WORD}`);
  return lines;
}

export function buildBotMemoryTemplate(
  profile: BotMemoryProfile,
  layout: BotMemoryLayout = "root",
): string {
  if (layout === "project") {
    return [
      "# Bot memory",
      "",
      "<!-- Your Bot starts every conversation with this index and keeps it up to date. You can edit it. -->",
      "",
      ...identityLines(profile),
      "",
      "## Topics",
      "",
    ].join("\n");
  }
  return [
    "# Bot memory",
    "",
    "<!-- Your Bot reads this file at the start of every conversation and keeps it up to date. You can edit it. -->",
    "",
    ...identityLines(profile),
    "",
    "## About you",
    "",
    "## Projects",
    "",
    `Notes about each project go in \`${BOT_PROJECTS_DIRECTORY}/<name>.md\`.`,
    "",
  ].join("\n");
}

/**
 * Returns `existing` with its identity list set to `profile`, leaving everything else the Bot or
 * the user wrote untouched. With no file yet it starts from the template.
 */
export function applyBotProfileToMemory(
  existing: string | null,
  profile: BotMemoryProfile,
  layout: BotMemoryLayout = "root",
): string {
  if (existing === null) return buildBotMemoryTemplate(profile, layout);
  const lines = existing.split(/\r?\n/u);
  const end = identityEnd(lines);
  const identity = identityLines(profile);
  const first = lines.findIndex((line, index) => index < end && IDENTITY_LINE.test(line));
  if (first !== -1) {
    // Rewrite where the list already is, so the rest of the file keeps its exact layout.
    const before = lines.slice(0, first);
    const after = lines
      .slice(first)
      .filter((line, index) => index + first >= end || !IDENTITY_LINE.test(line));
    return [...before, ...identity, ...after].join("\n");
  }
  const head = lines.slice(0, end);
  const rest = lines.slice(end);
  const titleIndex = head.findIndex((line) => line.startsWith("# "));
  // With no list yet, add one after the title and its comment; with no title it leads the file.
  let at = titleIndex === -1 ? 0 : titleIndex + 1;
  while (at < head.length && (head[at].trim() === "" || head[at].trim().startsWith("<!--")))
    at += 1;
  const block = identity.length > 0 ? [...identity, ""] : [];
  return [...head.slice(0, at), ...block, ...head.slice(at), ...rest].join("\n");
}
