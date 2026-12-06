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
  detail?: { type: string; command?: string; filePath?: string };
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

const READ_COMMANDS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "pwd",
  "echo",
  "stat",
  "file",
  "tree",
  "diff",
]);
const WRITE_COMMANDS = new Set(["mkdir", "touch"]);

const GIT_READ = new Set(["status", "diff", "log", "show", "ls-files", "rev-parse", "blame"]);
const GIT_WRITE = new Set(["add", "commit"]);
const GIT_BRANCH_CREATE = new Set(["checkout", "switch"]);

const SCRIPT_NAME = /^(test|lint|typecheck|build|format|check)(:[a-z0-9:_-]+)?$/i;
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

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
  const resolved = nodePath.resolve(root, value);
  return isPathWithin(root, resolved);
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
    if (token === "-m" || token === "--message") {
      skipNext = true;
      continue;
    }
    const lowered = token.toLowerCase();
    if (DENY_WORDS.has(lowered) || DENY_FLAG.test(token)) return token;
  }
  return null;
}

function classifyGit(tokens: string[], root: string): WorkerRequestDecision {
  const sub = tokens[1];
  if (!sub || sub.startsWith("-")) return prompt("git global options are not auto-approved");
  const rest = tokens.slice(2);
  if (GIT_READ.has(sub)) return allow;
  if (GIT_WRITE.has(sub)) {
    if (sub === "add" && !allArgsInScope(root, rest)) return prompt("git add outside the worktree");
    return allow;
  }
  if (GIT_BRANCH_CREATE.has(sub)) {
    const createFlag = sub === "checkout" ? "-b" : "-c";
    if (rest.length === 2 && rest[0] === createFlag && !rest[1]!.startsWith("-")) return allow;
    return prompt("only creating a new branch is auto-approved");
  }
  return prompt(`git ${sub} is not auto-approved`);
}

function classifyPackageRunner(tokens: string[]): WorkerRequestDecision {
  const sub = tokens[1];
  if (sub === "test" || sub === "t") return allow;
  if (sub === "run" && tokens[2] && SCRIPT_NAME.test(tokens[2])) return allow;
  if (tokens[0] === "yarn" && sub && SCRIPT_NAME.test(sub)) return allow;
  return prompt(`${tokens[0]} ${sub ?? ""} is not auto-approved`);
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
  if (program === "npx" && args[0] === "vitest") return allow;
  if (READ_COMMANDS.has(program))
    return allArgsInScope(
      root,
      args.filter((a) => !a.startsWith("-")),
    )
      ? allow
      : prompt("path outside the worktree");
  if (WRITE_COMMANDS.has(program))
    return allArgsInScope(root, args) ? allow : prompt("path outside the worktree");
  if (program === "find") {
    if (args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fls)/.test(a)))
      return prompt("find action");
    return allArgsInScope(
      root,
      args.filter((a) => !a.startsWith("-")),
    )
      ? allow
      : prompt("path outside the worktree");
  }
  return prompt(`${program} is not auto-approved`);
}

function editPath(request: WorkerPermissionRequest): string | null {
  const detailPath = request.detail?.filePath;
  if (typeof detailPath === "string") return detailPath;
  const inputPath = request.input?.file_path ?? request.input?.path ?? request.input?.notebook_path;
  return typeof inputPath === "string" ? inputPath : null;
}

/** `root` is the worker's working directory (its worktree). */
export function classifyWorkerRequest(
  request: WorkerPermissionRequest,
  root: string,
): WorkerRequestDecision {
  if (request.kind !== "tool") return prompt(`${request.kind} requests always prompt`);
  const isShell = request.name === "Bash" || request.detail?.type === "shell";
  if (isShell) {
    const command = request.detail?.command ?? request.input?.command;
    if (typeof command !== "string") return prompt("no command to classify");
    return classifyBashCommand(command, root);
  }
  const isEdit =
    EDIT_TOOLS.has(request.name) ||
    request.detail?.type === "edit" ||
    request.detail?.type === "write";
  if (isEdit) {
    const target = editPath(request);
    if (!target) return prompt("no path to classify");
    const resolved = nodePath.resolve(root, target);
    if (!isPathWithin(root, resolved)) return prompt("edit outside the worktree");
    const relative = nodePath.relative(root, resolved).split(nodePath.sep);
    if (relative.includes(".git")) return prompt("edit inside .git");
    return allow;
  }
  return prompt(`${request.name} is not auto-approved`);
}
