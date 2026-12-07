import { bundledCommandSources } from "./bundled.gen.js";
import { SLUG_PATTERN, splitFrontmatter } from "./definitions.js";

/** A bundled slash command: a prompt template the user fires with `/name [args]`. */
export interface UtracodeSlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  argumentDefault: string;
  template: string;
}

export interface SlashCommandListing {
  name: string;
  description: string;
  argumentHint: string;
  kind: "command";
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

export function utracodeCommandListing(): SlashCommandListing[] {
  return UTRACODE_SLASH_COMMANDS.map((command) => ({
    name: command.name,
    description: command.description,
    argumentHint: command.argumentHint,
    kind: "command",
  }));
}

/** `$ARGUMENTS` becomes the trimmed arguments, or the command default when there are none. */
export function renderCommandPrompt(command: UtracodeSlashCommand, args: string): string {
  const value = args.trim() || command.argumentDefault;
  return command.template.replaceAll("$ARGUMENTS", () => value);
}

/**
 * Expands `/docs-init some notes` into its prompt. Returns null for any text that is not exactly
 * one of the bundled commands, so ordinary messages and provider commands pass through untouched.
 */
export function expandUtracodeCommand(input: string): string | null {
  const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!match) return null;
  const command = UTRACODE_SLASH_COMMANDS.find((candidate) => candidate.name === match[1]);
  return command ? renderCommandPrompt(command, match[2] ?? "") : null;
}
