import { bundledCommandSources } from "./bundled.gen.js";
import { SLUG_PATTERN, splitFrontmatter } from "./definitions.js";
import type { LibrarySource } from "./library.js";

/** A slash command: a prompt template only the user fires, with `/name [args]`. */
export interface UtracodeSlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  argumentDefault: string;
  template: string;
}

/** A command and the layer it came from, or why its file could not be read. */
export type ResolvedSlashCommand =
  | { status: "ok"; source: LibrarySource; command: UtracodeSlashCommand }
  | { status: "invalid"; source: LibrarySource; name: string; problem: string };

export interface SlashCommandListing {
  name: string;
  description: string;
  argumentHint: string;
  kind: "command" | "skill";
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseCommandSource(name: string, source: string): UtracodeSlashCommand {
  if (!SLUG_PATTERN.test(name)) throw new Error(`Invalid command name: ${name}`);
  const parsed = splitFrontmatter(source);
  const meta = (parsed?.metadata ?? {}) as Record<string, unknown>;
  return {
    name,
    description: text(meta.description),
    argumentHint: text(meta.argumentHint),
    argumentDefault: text(meta.argumentDefault),
    template: (parsed?.body ?? source).trim(),
  };
}

export const UTRACODE_SLASH_COMMANDS: readonly UtracodeSlashCommand[] = Object.entries(
  bundledCommandSources,
).map(([name, source]) => parseCommandSource(name, source));

/** What the composer shows. A command whose file is unreadable is listed with the problem. */
export function commandListing(commands: readonly ResolvedSlashCommand[]): SlashCommandListing[] {
  return commands.map((entry) =>
    entry.status === "ok"
      ? {
          name: entry.command.name,
          description: entry.command.description,
          argumentHint: entry.command.argumentHint,
          kind: "command",
        }
      : {
          name: entry.name,
          description: `Cannot be used: ${entry.problem}`,
          argumentHint: "",
          kind: "command",
        },
  );
}

/** `$ARGUMENTS` becomes the trimmed arguments, or the command default when there are none. */
export function renderCommandPrompt(command: UtracodeSlashCommand, args: string): string {
  const value = args.trim() || command.argumentDefault;
  return command.template.replaceAll("$ARGUMENTS", () => value);
}

/** `/name args` split into its parts, or null for any other text. */
export function parseSlashInvocation(input: string): { name: string; args: string } | null {
  const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  return match ? { name: match[1] ?? "", args: match[2] ?? "" } : null;
}

/**
 * Expands `/docs-init some notes` into its prompt. Returns null for text that is not exactly one of
 * `commands`, so ordinary messages and provider commands pass through untouched.
 */
export function expandSlashCommand(
  input: string,
  commands: readonly ResolvedSlashCommand[],
): string | null {
  const invocation = parseSlashInvocation(input);
  if (!invocation) return null;
  const found = commands.find(
    (entry): entry is Extract<ResolvedSlashCommand, { status: "ok" }> =>
      entry.status === "ok" && entry.command.name === invocation.name,
  );
  return found ? renderCommandPrompt(found.command, invocation.args) : null;
}
