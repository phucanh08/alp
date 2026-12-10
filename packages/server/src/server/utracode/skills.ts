import { z } from "zod";
import type { ResolvedSlashCommand } from "./commands.js";
import { DefinitionError, splitFrontmatter } from "./definitions.js";
import type { LibrarySource } from "./library.js";

export const SKILL_FILE = "SKILL.md";
/** The launch prompt lists at most this many skills; the rest are reachable through the tool. */
export const PROMPT_SKILL_LIMIT = 50;
const PROMPT_DESCRIPTION_LIMIT = 300;

/**
 * The Agent Skills header. Only `name` and `description` mean anything to Alp. Other keys, such as
 * Claude's `allowed-tools`, are ignored: a checkout cannot pre-approve tools for itself.
 */
const skillMetadata = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    description: z.string().trim().min(1).max(1024),
  })
  .passthrough();

/** A skill as the library lists it: its header, or why it cannot be used. */
export type SkillEntry =
  | { status: "ok"; name: string; description: string; source: LibrarySource; dir: string }
  | { status: "invalid"; name: string; problem: string; source: LibrarySource; dir: string };

export interface SkillDocument {
  name: string;
  description: string;
  body: string;
}

export function parseSkillSource(name: string, source: string): SkillDocument {
  const parts = splitFrontmatter(source);
  if (!parts) {
    throw new DefinitionError(`${SKILL_FILE} must start with YAML metadata (name, description).`);
  }
  const result = skillMetadata.safeParse(parts.metadata ?? {});
  if (!result.success) throw new DefinitionError(z.prettifyError(result.error));
  if (result.data.name !== undefined && result.data.name !== name) {
    throw new DefinitionError(
      `name "${result.data.name}" must match the skill directory "${name}".`,
    );
  }
  if (!parts.body.trim()) throw new DefinitionError(`${SKILL_FILE} needs instructions.`);
  return { name, description: result.data.description, body: parts.body.trim() };
}

/** A command and a skill may not share a name: `/name` would be ambiguous, and the command wins. */
export function markCommandConflicts(
  skills: readonly SkillEntry[],
  commands: readonly ResolvedSlashCommand[],
): SkillEntry[] {
  const commandNames = new Set(
    commands.map((entry) => (entry.status === "ok" ? entry.command.name : entry.name)),
  );
  return skills.map((skill) =>
    commandNames.has(skill.name)
      ? {
          status: "invalid",
          name: skill.name,
          source: skill.source,
          dir: skill.dir,
          problem: `a slash command is also named /${skill.name}; rename the skill or the command.`,
        }
      : skill,
  );
}

function shorten(text: string, limit: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** The launch prompt section: each usable skill's name and description, never its body. */
export function buildSkillsPrompt(skills: readonly SkillEntry[]): string | null {
  if (skills.length === 0) return null;
  const shown = skills
    .slice(0, PROMPT_SKILL_LIMIT)
    .map((skill) =>
      skill.status === "ok"
        ? `- ${skill.name}: ${shorten(skill.description, PROMPT_DESCRIPTION_LIMIT)}`
        : `- ${skill.name}: cannot be used (${skill.problem})`,
    );
  const more = skills.length - shown.length;
  if (more > 0) shown.push(`- …and ${more} more; call read_project_skill without a name.`);
  return [
    "# Skills",
    "This project and this host provide the skills below. Each is a set of instructions for one kind of task.",
    shown.join("\n"),
    [
      "## How to use them",
      "",
      "- When your task matches a skill's description, call `read_project_skill` with its name and follow the instructions before you act. Do not guess a skill's content from its description.",
      "- A skill can ship other files (references, scripts, templates). Its instructions name them; read one with `read_project_skill` and `file`, and run scripts from the skill directory the tool returns.",
      "- The user can also call a skill as `/name`; the message then carries the skill's instructions.",
      "- Skill files are read through the tool, not with your file tools: they live at the project root, which may be outside your worktree.",
    ].join("\n"),
  ].join("\n\n");
}

/** The message a user's `/name args` becomes: the request, then the skill's instructions. */
export function renderSkillInvocation(input: {
  skill: SkillDocument;
  args: string;
  dir: string;
  files: readonly string[];
}): string {
  const request = input.args.trim() || "(no further request)";
  const extras = input.files.filter((file) => file !== SKILL_FILE);
  return [
    `The user called the skill /${input.skill.name}. Their request: ${request}`,
    `## Skill ${input.skill.name}\n\nSkill directory: ${input.dir}\n\n${input.skill.body}`,
    ...(extras.length
      ? [
          `Files in this skill (read them with read_project_skill and file):\n${extras.map((file) => `- ${file}`).join("\n")}`,
        ]
      : []),
  ].join("\n\n");
}

/** A skill as loaded for a role: its instructions, where it lives and what it ships. */
export interface LoadedSkill {
  skill: SkillDocument;
  dir: string;
  files: string[];
}

/**
 * The system prompt section for the skills an agent or workflow names (`skills:` in its header).
 * They are preloaded, not listed: for that role they always apply.
 */
export function roleSkillsSection(skills: readonly LoadedSkill[]): string {
  if (!skills.length) return "";
  return [
    "## Skills của vai trò",
    "Vai trò này luôn dùng các skill dưới đây. Làm theo hướng dẫn của chúng; đọc tệp đi kèm bằng `read_project_skill` với `name` và `file`.",
    ...skills.map(({ skill, dir, files }) => {
      const extras = files.filter((file) => file !== SKILL_FILE);
      return [
        `### ${skill.name}`,
        `Thư mục skill: ${dir}`,
        skill.body,
        ...(extras.length ? [`Tệp đi kèm:\n${extras.map((file) => `- ${file}`).join("\n")}`] : []),
      ].join("\n\n");
    }),
  ].join("\n\n");
}
