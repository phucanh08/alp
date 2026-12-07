import nodePath from "node:path";

import { foldCandidateAlias, isPathWithin } from "./scope.js";

/**
 * Classifies a worker's pending permission request for auto-approval under a grant.
 *
 * This is an allow-list, not a deny-list: only a short set of edits and commands is ever approved,
 * and everything else prompts the user. A command is read by a quote-aware tokenizer that accepts
 * plain words and `&&` between commands, each of which must pass on its own; every other piece of
 * shell syntax prompts. A deny scan on top turns push, deploy, delete and spend words into a prompt.
 * It is best-effort: a package script the worker edited can still do anything its repo lets it.
 */

export interface WorkerPermissionRequest {
  name: string;
  kind: string;
  input?: Record<string, unknown>;
  detail?: { type: string; command?: string; filePath?: string; cwd?: string };
  metadata?: Record<string, unknown>;
}

export type WorkerRequestDecision =
  | {
      allow: true;
      /**
       * Absolute paths the verdict relied on, judged here by text only. The caller resolves
       * symlinks on the Bot's own host and requires each to stay inside the worktree.
       */
      paths: string[];
    }
  | { allow: false; reason: string };

interface InternalDecision {
  allow: boolean;
  reason?: string;
}

const prompt = (reason: string): InternalDecision => ({ allow: false, reason });
const allow: InternalDecision = { allow: true };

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

/** Never accepted outside quotes: expansion, redirection, pipes, subshells, globs, `~`, comments. */
const FORBIDDEN_UNQUOTED = new Set(";|<>`$(){}\\~*?[]!#\n\r".split(""));
/** Never accepted inside double quotes: they still expand. */
const FORBIDDEN_DOUBLE_QUOTED = new Set("$`\\".split(""));
const MAX_SEGMENTS = 8;

const SCRIPT_NAME = /^(test|lint|typecheck|build|format|check)(:[a-z0-9:_-]+)?$/i;
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The worker's worktree, judged by text; every path it accepts is recorded for the caller. */
interface Scope {
  /** Path rules of the worker's host, which may not be the Bot's own (a Windows worktree). */
  path: nodePath.PlatformPath;
  root: string;
  /** Where relative operands resolve: the directory the command actually runs in. */
  base: string;
  /** False when the shell's cwd may differ from `base`: a relative operand then cannot be judged. */
  relativeOk: boolean;
  paths: string[];
  contains(absolute: string): boolean;
}

function makeScope(root: string, base: string, relativeOk: boolean): Scope {
  const paths: string[] = [];
  return {
    path: /^[A-Za-z]:[\\/]|^\\\\/.test(root) ? nodePath.win32 : nodePath.posix,
    root,
    base,
    relativeOk,
    paths,
    contains(absolute) {
      paths.push(absolute);
      return isPathWithin(root, foldCandidateAlias(root, absolute));
    },
  };
}

/**
 * Every flag is allow-listed per command. A flag that is not listed, any `--opt=value`, and a value
 * attached or detached the way git does not accept, all prompt: `--output`, `--pre`, `--file`,
 * `--no-index`, `--config` write, run programs or read outside the worktree.
 */
const BUNDLE = /^-[a-zA-Z]+$/;
const NUMBER_FLAG = /^-\d+$/;

interface FlagSpec {
  flags: ReadonlySet<string>;
  /** Flags that take the next token; null accepts any text, a pattern restricts it. */
  values?: Record<string, RegExp | null>;
  /** Flags that only exist in the attached form, such as `-U3`. */
  attached?: readonly RegExp[];
}

const set = (...items: string[]) => new Set(items);
const GIT_SPECS: Record<string, FlagSpec> = {
  status: { flags: set("-s", "--short", "-b", "--branch", "--porcelain") },
  diff: {
    flags: set(
      "--stat",
      "--shortstat",
      "--name-only",
      "--name-status",
      "--cached",
      "--staged",
      "--no-color",
      "-p",
    ),
    attached: [/^-U\d+$/],
  },
  log: {
    flags: set("--oneline", "--stat", "--name-only", "--no-color", "--graph", "-p"),
    values: { "-n": /^\d+$/ },
    attached: [/^-U\d+$/],
  },
  show: {
    flags: set("--stat", "--name-only", "--no-color", "-p", "--oneline"),
    attached: [/^-U\d+$/],
  },
  "ls-files": { flags: set("--others", "--cached", "-o", "-c") },
  "rev-parse": { flags: set("--short", "--abbrev-ref", "--show-toplevel", "--git-dir") },
  blame: { flags: set("--no-color"), values: { "-L": /^\d+(,\d+)?$/ } },
  add: { flags: set("-A", "--all", "-u", "-N") },
  commit: {
    flags: set("-a", "--allow-empty", "-q", "--quiet"),
    values: { "-m": null, "-am": null, "--message": null },
  },
};
const GIT_PATHLESS = new Set(["commit"]);
/**
 * Short flags each utility may bundle (`-rn`). Anything else prompts: `rg -L` follows symlinks,
 * `grep -R` and `ls -R` walk them, `tail -f` never ends, `mkdir -m` and `touch -r` take values.
 */
const SHORT_FLAG_LETTERS: Record<string, string> = {
  grep: "rnilwcvFEHhsI",
  rg: "nilwcvFHsS",
  find: "",
  ls: "lah1",
  cat: "nbsA",
  head: "nc",
  tail: "nc",
  wc: "lwcm",
  mkdir: "p",
  touch: "",
};
const LONG_FLAGS: Record<string, ReadonlySet<string>> = {
  rg: set(
    "--files",
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--count",
    "--word-regexp",
    "--fixed-strings",
    "--no-heading",
    "--hidden",
  ),
  grep: set(
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--count",
    "--word-regexp",
    "--fixed-strings",
    "--recursive",
  ),
  find: set("-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path"),
  ls: set(),
  cat: set(),
  head: set(),
  tail: set(),
  wc: set(),
  mkdir: set(),
  touch: set(),
};

/** Splits on `&&` outside quotes. Null on any other syntax the classifier does not model. */
function tokenize(command: string): string[][] | null {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  const endToken = () => {
    if (started) tokens.push(current);
    current = "";
    started = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && FORBIDDEN_DOUBLE_QUOTED.has(char)) return null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === " " || char === "\t") {
      endToken();
    } else if (char === "&") {
      if (command[index + 1] !== "&" || command[index + 2] === "&") return null;
      endToken();
      if (tokens.length === 0) return null;
      segments.push(tokens);
      tokens = [];
      index += 1;
    } else if (FORBIDDEN_UNQUOTED.has(char) || (char === "=" && !started)) {
      // A leading `=` is zsh's `=cmd` path expansion.
      return null;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) return null;
  endToken();
  if (tokens.length === 0) return null;
  segments.push(tokens);
  return segments.length <= MAX_SEGMENTS ? segments : null;
}

/** Only called on operands the parser has already told apart from flags, `-draft` after `--` included. */
function pathInScope(scope: Scope, value: string): boolean {
  if (!scope.path.isAbsolute(value) && !scope.relativeOk) return false;
  return scope.contains(scope.path.resolve(scope.base, value));
}

function allArgsInScope(scope: Scope, args: string[]): boolean {
  return args.every((arg) => pathInScope(scope, arg));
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
    if (DENY_WORDS.has(token.toLowerCase()) || DENY_FLAG.test(token)) return token;
  }
  return null;
}

/** Splits flags from positionals; null when a flag is not allow-listed. */
function parseArgs(
  args: string[],
  input: FlagSpec & { allowedShortLetters?: string; bundles?: boolean },
): string[] | null {
  const positionals: string[] = [];
  let afterDoubleDash = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (afterDoubleDash || !arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
    } else if (arg === "--") {
      afterDoubleDash = true;
    } else if (input.values && arg in input.values) {
      const pattern = input.values[arg];
      const value = args[index + 1];
      if (value === undefined || (pattern && !pattern.test(value))) return null;
      index += 1;
    } else if (input.flags.has(arg) || input.attached?.some((pattern) => pattern.test(arg))) {
      continue;
    } else if (NUMBER_FLAG.test(arg)) {
      continue;
    } else if (
      input.bundles &&
      BUNDLE.test(arg) &&
      arg
        .slice(1)
        .split("")
        .every((letter) => (input.allowedShortLetters ?? "").includes(letter))
    ) {
      continue;
    } else {
      return null;
    }
  }
  return positionals;
}

function classifyGit(tokens: string[], scope: Scope): InternalDecision {
  const sub = tokens[1];
  if (!sub || sub.startsWith("-")) return prompt("git global options are not auto-approved");
  const rest = tokens.slice(2);
  if (sub === "checkout" || sub === "switch") {
    const createFlag = sub === "checkout" ? "-b" : "-c";
    if (rest.length === 2 && rest[0] === createFlag && !rest[1]!.startsWith("-")) return allow;
    return prompt("only creating a new branch is auto-approved");
  }
  const spec = GIT_SPECS[sub];
  if (!spec) return prompt(`git ${sub} is not auto-approved`);
  const positionals = parseArgs(rest, spec);
  if (!positionals) return prompt(`git ${sub} flag is not auto-approved`);
  if (GIT_PATHLESS.has(sub)) {
    return positionals.length === 0 ? allow : prompt(`git ${sub} takes no paths`);
  }
  return allArgsInScope(scope, positionals) ? allow : prompt("path outside the worktree");
}

function classifyPackageRunner(tokens: string[]): InternalDecision {
  const sub = tokens[1];
  let script: string | undefined;
  if (sub === "run") script = tokens[2];
  else if (tokens[0] === "yarn") script = sub;
  const bare = tokens.length === 2 && (sub === "test" || sub === "t");
  const named =
    script !== undefined && SCRIPT_NAME.test(script) && tokens.length === (sub === "run" ? 3 : 2);
  if (!bare && !named) {
    return prompt(`${tokens[0]} ${sub ?? ""} is not auto-approved with these arguments`);
  }
  // build:deploy and test:publish are still a deploy and a publish.
  const hit = script
    ?.toLowerCase()
    .split(/[:_-]/)
    .find((part) => DENY_WORDS.has(part));
  return hit ? prompt(`script name mentions "${hit}"`) : allow;
}

function classifyVitest(args: string[], scope: Scope): InternalDecision {
  // Positional test paths only: no config, reporter or plugin flags that load other code.
  if (args[0] !== "vitest" || args[1] !== "run") return prompt("npx is not auto-approved");
  const rest = args.slice(2);
  return rest.every((arg) => !arg.startsWith("-")) && allArgsInScope(scope, rest)
    ? allow
    : prompt("vitest arguments are not auto-approved");
}

function classifyFileUtility(program: string, args: string[], scope: Scope): InternalDecision {
  const positionals = parseArgs(args, {
    flags: LONG_FLAGS[program]!,
    values:
      program === "find"
        ? Object.fromEntries([...LONG_FLAGS.find!].map((flag) => [flag, null]))
        : undefined,
    allowedShortLetters: SHORT_FLAG_LETTERS[program],
    bundles: program !== "find",
  });
  if (!positionals) return prompt(`${program} flag is not auto-approved`);
  // The first operand of grep and rg is the pattern, unless rg only lists files.
  const hasPattern = (program === "grep" || program === "rg") && !args.includes("--files");
  return allArgsInScope(scope, hasPattern ? positionals.slice(1) : positionals)
    ? allow
    : prompt("path outside the worktree");
}

function classifySegment(tokens: string[], scope: Scope): InternalDecision {
  const before = scope.paths.length;
  const verdict = classifySegmentInner(tokens, scope);
  // Without a known cwd, a command with no path operand (`git status`, `git add -A`) still acts on
  // whatever directory the shell is in. It needs an absolute path to say where.
  if (verdict.allow && !scope.relativeOk && scope.paths.length === before) {
    return prompt("the command depends on the shell's working directory");
  }
  return verdict;
}

function classifySegmentInner(tokens: string[], scope: Scope): InternalDecision {
  const program = tokens[0]!;
  if (!/^[a-z][a-z0-9_-]*$/.test(program)) return prompt("command is not a plain program name");
  const denied = denyScan(tokens);
  if (denied) return prompt(`"${denied}" is outside the grant`);
  const args = tokens.slice(1);
  if (program === "git") return classifyGit(tokens, scope);
  if (PACKAGE_RUNNERS.has(program)) return classifyPackageRunner(tokens);
  if (program === "npx") return classifyVitest(args, scope);
  if (program === "pwd") return args.length === 0 ? allow : prompt("pwd takes no arguments");
  if (program in SHORT_FLAG_LETTERS) return classifyFileUtility(program, args, scope);
  return prompt(`${program} is not auto-approved`);
}

function classifyBashCommand_(command: string, scope: Scope): InternalDecision {
  const segments = tokenize(command);
  if (!segments) return prompt("command uses shell syntax");
  for (const tokens of segments) {
    const verdict = classifySegment(tokens, scope);
    if (!verdict.allow) return verdict;
  }
  return allow;
}

function finish(verdict: InternalDecision, scope: Scope): WorkerRequestDecision {
  return verdict.allow
    ? { allow: true, paths: scope.paths }
    : { allow: false, reason: verdict.reason ?? "not auto-approved" };
}

export function classifyBashCommand(
  command: string,
  root: string,
  base: string = root,
  relativeOk = true,
): WorkerRequestDecision {
  const scope = makeScope(root, base, relativeOk);
  return finish(classifyBashCommand_(command, scope), scope);
}

function editPaths(request: WorkerPermissionRequest): string[] {
  const candidates = [
    request.input?.file_path,
    request.input?.path,
    request.input?.notebook_path,
    request.detail?.filePath,
  ];
  return candidates.filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function requestCwds(request: WorkerPermissionRequest): string[] {
  return [request.input?.cwd, request.detail?.cwd].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

/** ACP can map a plain "allow" to allow_always when no allow_once option is offered. */
function offersOnlyPersistentApproval(request: WorkerPermissionRequest): boolean {
  const options = request.metadata?.options;
  if (!Array.isArray(options)) return false;
  return !options.some((option) => (option as { kind?: unknown } | null)?.kind === "allow_once");
}

function classifyEdit(request: WorkerPermissionRequest, scope: Scope): InternalDecision {
  const paths = editPaths(request);
  if (paths.length === 0) return prompt("no path to classify");
  // Every field that could be the one the provider writes must be inside the worktree.
  for (const target of paths) {
    if (!scope.path.isAbsolute(target) && !scope.relativeOk) return prompt("relative edit path");
    const resolved = scope.path.resolve(scope.base, target);
    if (!scope.contains(resolved)) return prompt("edit outside the worktree");
    const relative = scope.path.relative(scope.root, resolved).split(scope.path.sep);
    if (relative.some((segment) => segment.toLowerCase() === ".git")) {
      return prompt("edit inside .git");
    }
  }
  return allow;
}

function classifyRequest(request: WorkerPermissionRequest, scope: Scope): InternalDecision {
  if (request.kind !== "tool") return prompt(`${request.kind} requests always prompt`);
  if (offersOnlyPersistentApproval(request))
    return prompt("the provider offers no one-time approval");
  const cwds = requestCwds(request);
  if (cwds.length > 0) {
    // Only an absolute cwd that every field of the request agrees on is evidence of where it runs.
    const [cwd] = cwds;
    if (cwds.some((other) => other !== cwd) || !scope.path.isAbsolute(cwd!)) {
      return prompt("the request's working directory is not a single absolute path");
    }
    scope.base = scope.path.resolve(cwd!);
    scope.relativeOk = true;
    if (!scope.contains(scope.base)) return prompt("command runs outside the worktree");
  }
  if (request.name === "Bash" || request.detail?.type === "shell") {
    const command = request.detail?.command ?? request.input?.command;
    if (typeof command !== "string") return prompt("no command to classify");
    // A provider's preview of the command must be the command it runs.
    const [shown, run] = [request.detail?.command, request.input?.command];
    if (typeof shown === "string" && typeof run === "string" && shown !== run) {
      return prompt("the shown command differs from the command that runs");
    }
    return classifyBashCommand_(command, scope);
  }
  // Only Claude's single-file edit tools: another provider's patch request lists several files and
  // its detail carries only the first, so it cannot be checked and prompts.
  if (EDIT_TOOLS.has(request.name)) return classifyEdit(request, scope);
  return prompt(`${request.name} is not auto-approved`);
}

/** `root` is the worker's workspace directory. */
export function classifyWorkerRequest(
  request: WorkerPermissionRequest,
  root: string,
  /** The worker's own working directory; relative operands resolve here. Defaults to `root`. */
  base: string = root,
  /**
   * True when the worker's shell is known to start every command in `base` (a pinned Claude
   * worker). Otherwise a relative operand prompts, as it may resolve in a directory a `cd` chose.
   */
  cwdPinned = false,
): WorkerRequestDecision {
  const scope = makeScope(root, base, cwdPinned);
  return finish(classifyRequest(request, scope), scope);
}
