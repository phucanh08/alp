import nodePath from "node:path";

import { isPathWithin } from "./scope.js";

/**
 * Classifies a worker's pending permission request for auto-approval under a grant.
 *
 * This is an allow-list, not a deny-list: only a short set of edits and commands is ever approved,
 * and everything else prompts the user. A deny scan runs on top for push, deploy, delete and spend
 * words, so an allow-listed command that still names one of them prompts. It is best-effort: the
 * shell is not parsed, so anything with metacharacters prompts instead of being analysed, and a
 * package script the worker edited can still do anything its repo lets it.
 */

export interface WorkerPermissionRequest {
  name: string;
  kind: string;
  input?: Record<string, unknown>;
  detail?: { type: string; command?: string; filePath?: string; cwd?: string };
}

export type WorkerRequestDecision = { allow: true } | { allow: false; reason: string };

const prompt = (reason: string): WorkerRequestDecision => ({ allow: false, reason });
const allow: WorkerRequestDecision = { allow: true };

const DENY_WORDS = new Set([
  "push",
  "publish",
  "deploy",
  "release",
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "dd",
  "mkfs",
  "sudo",
  "su",
  "doas",
  "curl",
  "wget",
  "ssh",
  "scp",
  "rsync",
  "sftp",
  "nc",
  "gh",
  "glab",
  "aws",
  "gcloud",
  "az",
  "vercel",
  "netlify",
  "firebase",
  "wrangler",
  "fly",
  "flyctl",
  "heroku",
  "kubectl",
  "helm",
  "terraform",
  "pulumi",
  "docker",
  "podman",
  "stripe",
  "twine",
  "cargo-publish",
  "chmod",
  "chown",
  "kill",
  "pkill",
  "killall",
  "eval",
  "exec",
  "source",
  "bash",
  "sh",
  "zsh",
  "pay",
  "purchase",
  "charge",
  "buy",
  "checkout-session",
]);

const DENY_FLAG = /^--?(force|force-with-lease|hard|delete|delete-after|remove|prune|yes|y)$/i;

const SHELL_METACHARACTERS = /[;|&<>`$(){}\\\n\r~]/;

const SCRIPT_NAME = /^(test|lint|typecheck|build|format|check)(:[a-z0-9:_-]+)?$/i;
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * Every flag is allow-listed per command, and a flag with `=` or an unknown flag prompts. Flags
 * such as `--output`, `--pre`, `--file`, `--no-index`, `--config` write, run programs or read
 * outside the worktree, so nothing is accepted by default.
 */
const BUNDLE = /^-[a-zA-Z]+$/;
const NUMBER_FLAG = /^-\d+$/;
const GIT_FLAGS: Record<string, ReadonlySet<string>> = {
  status: new Set(["-s", "--short", "-b", "--branch", "--porcelain"]),
  diff: new Set([
    "--stat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--cached",
    "--staged",
    "--no-color",
    "-p",
    "-U",
  ]),
  log: new Set(["--oneline", "--stat", "--name-only", "--no-color", "--graph", "-p", "-n"]),
  show: new Set(["--stat", "--name-only", "--no-color", "-p", "--oneline"]),
  "ls-files": new Set(["--others", "--cached", "-o", "-c"]),
  "rev-parse": new Set(["--short", "--abbrev-ref", "--show-toplevel", "--git-dir"]),
  blame: new Set(["-L", "--no-color"]),
  add: new Set(["-A", "--all", "-u", "-N"]),
  commit: new Set(["-m", "--message", "-a", "-am", "--allow-empty"]),
};
const GIT_READ = new Set(["status", "diff", "log", "show", "ls-files", "rev-parse", "blame"]);
const SHORT_FLAG_BANS: Record<string, string> = {
  grep: "ef",
  rg: "efj",
  find: "",
  ls: "",
  cat: "",
  head: "",
  tail: "f",
  wc: "",
  mkdir: "m",
  touch: "r",
};
const LONG_FLAGS: Record<string, ReadonlySet<string>> = {
  rg: new Set([
    "--files",
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--count",
    "--word-regexp",
    "--fixed-strings",
    "--no-heading",
    "--hidden",
  ]),
  grep: new Set([
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--count",
    "--word-regexp",
    "--fixed-strings",
    "--recursive",
  ]),
  find: new Set(["-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path"]),
  ls: new Set(),
  cat: new Set(),
  head: new Set(),
  tail: new Set(),
  wc: new Set(),
  mkdir: new Set(),
  touch: new Set(),
};

function splitCommand(command: string): string[] | null {
  if (SHELL_METACHARACTERS.test(command)) return null;
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === " " || char === "\t") {
      if (started) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) return null;
  if (started) tokens.push(current);
  return tokens;
}

function pathInScope(root: string, value: string): boolean {
  if (value.startsWith("-")) return true;
  return isPathWithin(root, nodePath.resolve(root, value));
}

function allArgsInScope(root: string, args: string[]): boolean {
  return args.every((arg) => pathInScope(root, arg));
}

function denyScan(tokens: string[]): string | null {
  let skipNext = false;
  for (const token of tokens) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token === "-m" || token === "-am" || token === "--message") {
      skipNext = true;
      continue;
    }
    const lowered = token.toLowerCase();
    if (DENY_WORDS.has(lowered) || DENY_FLAG.test(token)) return token;
  }
  return null;
}

/** Splits flags from positionals; returns null when a flag is not allow-listed. Values of -m skip. */
function parseArgs(
  args: string[],
  input: {
    allowed: ReadonlySet<string> | undefined;
    bannedShortLetters: string;
    /** Short bundles like `-rn` (never for find, whose `-exec` looks like one). */
    bundles?: boolean;
    valueFlags?: ReadonlySet<string>;
  },
): string[] | null {
  const positionals: string[] = [];
  let afterDoubleDash = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (afterDoubleDash || !arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
    } else if (arg === "--") {
      afterDoubleDash = true;
    } else if (input.allowed?.has(arg)) {
      if (input.valueFlags?.has(arg)) index += 1;
    } else if (NUMBER_FLAG.test(arg)) {
      continue;
    } else if (
      input.bundles &&
      BUNDLE.test(arg) &&
      !arg
        .slice(1)
        .split("")
        .some((letter) => input.bannedShortLetters.includes(letter))
    ) {
      continue;
    } else {
      return null;
    }
  }
  return positionals;
}

function classifyGit(tokens: string[], root: string): WorkerRequestDecision {
  const sub = tokens[1];
  if (!sub || sub.startsWith("-")) return prompt("git global options are not auto-approved");
  const rest = tokens.slice(2);
  if (sub === "checkout" || sub === "switch") {
    const createFlag = sub === "checkout" ? "-b" : "-c";
    if (rest.length === 2 && rest[0] === createFlag && !rest[1]!.startsWith("-")) return allow;
    return prompt("only creating a new branch is auto-approved");
  }
  const flags = GIT_FLAGS[sub];
  if (!flags) return prompt(`git ${sub} is not auto-approved`);
  const valueFlags = new Set(["-m", "-am", "--message", "-n", "-U", "-L"]);
  const positionals = parseArgs(rest, { allowed: flags, bannedShortLetters: "", valueFlags });
  if (!positionals) return prompt(`git ${sub} flag is not auto-approved`);
  if (sub === "commit" && positionals.length > 0) return prompt("git commit takes no paths");
  if (sub !== "commit" && !allArgsInScope(root, positionals)) {
    return prompt("path outside the worktree");
  }
  return GIT_READ.has(sub) || sub === "add" || sub === "commit" ? allow : prompt("not allowed");
}

function classifyPackageRunner(tokens: string[]): WorkerRequestDecision {
  const sub = tokens[1];
  if (tokens.length === 2 && (sub === "test" || sub === "t")) return allow;
  if (tokens.length === 3 && sub === "run" && SCRIPT_NAME.test(tokens[2]!)) return allow;
  if (tokens[0] === "yarn" && tokens.length === 2 && sub && SCRIPT_NAME.test(sub)) return allow;
  return prompt(`${tokens[0]} ${sub ?? ""} is not auto-approved with these arguments`);
}

function classifyVitest(args: string[], root: string): WorkerRequestDecision {
  // Positional test paths only: no config, reporter or plugin flags that load other code.
  if (args[0] !== "vitest" || args[1] !== "run") return prompt("npx is not auto-approved");
  const rest = args.slice(2);
  return rest.every((arg) => !arg.startsWith("-")) && allArgsInScope(root, rest)
    ? allow
    : prompt("vitest arguments are not auto-approved");
}

function classifyFileUtility(program: string, args: string[], root: string): WorkerRequestDecision {
  const positionals = parseArgs(args, {
    allowed: LONG_FLAGS[program],
    bannedShortLetters: SHORT_FLAG_BANS[program]!,
    bundles: program !== "find",
    valueFlags: program === "find" ? LONG_FLAGS.find : undefined,
  });
  if (!positionals) return prompt(`${program} flag is not auto-approved`);
  // The first operand of grep and rg is the pattern, unless rg only lists files.
  const hasPattern = (program === "grep" || program === "rg") && !args.includes("--files");
  return allArgsInScope(root, hasPattern ? positionals.slice(1) : positionals)
    ? allow
    : prompt("path outside the worktree");
}

export function classifyBashCommand(command: string, root: string): WorkerRequestDecision {
  const tokens = splitCommand(command);
  if (!tokens || tokens.length === 0) return prompt("command uses shell syntax");
  const program = tokens[0]!;
  if (!/^[a-z][a-z0-9_-]*$/.test(program)) return prompt("command is not a plain program name");
  const denied = denyScan(tokens);
  if (denied) return prompt(`"${denied}" is outside the grant`);
  const args = tokens.slice(1);
  if (program === "git") return classifyGit(tokens, root);
  if (PACKAGE_RUNNERS.has(program)) return classifyPackageRunner(tokens);
  if (program === "npx") return classifyVitest(args, root);
  if (program === "pwd") return args.length === 0 ? allow : prompt("pwd takes no arguments");
  if (program in SHORT_FLAG_BANS) return classifyFileUtility(program, args, root);
  return prompt(`${program} is not auto-approved`);
}

function editPath(request: WorkerPermissionRequest): string | null {
  const detailPath = request.detail?.filePath;
  if (typeof detailPath === "string") return detailPath;
  const inputPath = request.input?.file_path ?? request.input?.path ?? request.input?.notebook_path;
  return typeof inputPath === "string" ? inputPath : null;
}

function requestCwd(request: WorkerPermissionRequest): string | null {
  const value = request.input?.cwd ?? request.detail?.cwd;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** `root` is the worker's working directory (its worktree). */
export function classifyWorkerRequest(
  request: WorkerPermissionRequest,
  root: string,
): WorkerRequestDecision {
  if (request.kind !== "tool") return prompt(`${request.kind} requests always prompt`);
  const cwd = requestCwd(request);
  if (cwd !== null && !isPathWithin(root, nodePath.resolve(root, cwd))) {
    return prompt("command runs outside the worktree");
  }
  const isShell = request.name === "Bash" || request.detail?.type === "shell";
  if (isShell) {
    const command = request.detail?.command ?? request.input?.command;
    if (typeof command !== "string") return prompt("no command to classify");
    return classifyBashCommand(command, root);
  }
  // Only Claude's single-file edit tools: another provider's patch request lists several files and
  // its detail carries only the first, so it cannot be checked and prompts.
  if (EDIT_TOOLS.has(request.name)) {
    const target = editPath(request);
    if (!target) return prompt("no path to classify");
    const resolved = nodePath.resolve(root, target);
    if (!isPathWithin(root, resolved)) return prompt("edit outside the worktree");
    const relative = nodePath.relative(root, resolved).split(nodePath.sep);
    if (relative.some((segment) => segment.toLowerCase() === ".git"))
      return prompt("edit inside .git");
    return allow;
  }
  return prompt(`${request.name} is not auto-approved`);
}
