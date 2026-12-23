// Terminal profile arguments are stored as a list and edited as one line. The line reads like a
// shell command line: whitespace separates arguments, single quotes keep everything literal, and
// double quotes keep spaces while a backslash escapes `"` and `\`. Outside quotes a backslash
// escapes only a quote or whitespace, so Windows and UNC paths (C:\x, \\server\share) are typed
// as they are. Nothing is expanded.

function isEscapable(char: string | undefined): boolean {
  return char !== undefined && (char === "'" || char === '"' || /\s/.test(char));
}

/** Splits an edited line into arguments. Undefined when the line holds none. */
export function parseProfileArgs(raw: string): string[] | undefined {
  const args: string[] = [];
  let current = "";
  let inArg = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (quote === '"') {
      const next = raw[index + 1];
      if (char === "\\" && (next === '"' || next === "\\")) {
        current += next;
        index += 1;
      } else if (char === '"') quote = null;
      else current += char;
      continue;
    }
    if (/\s/.test(char)) {
      if (inArg) args.push(current);
      current = "";
      inArg = false;
      continue;
    }
    inArg = true;
    if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "\\" && isEscapable(raw[index + 1])) {
      current += raw[index + 1];
      index += 1;
    } else {
      current += char;
    }
  }
  // An unclosed quote runs to the end of the line.
  if (inArg) args.push(current);
  return args.length > 0 ? args : undefined;
}

// A backslash inside a plain argument is literal, except at its end, where it would escape the
// space that follows.
const PLAIN_ARG = /^[^\s'"]+$/;

function quoteArg(arg: string): string {
  if (PLAIN_ARG.test(arg) && !arg.endsWith("\\")) return arg;
  if (!arg.includes("'")) return `'${arg}'`;
  return `"${arg.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

/** Writes arguments back as a line that `parseProfileArgs` reads as the same list. */
export function formatProfileArgs(args: readonly string[] | undefined): string {
  return (args ?? []).map(quoteArg).join(" ");
}
