// Native packages for the local Alp Desktop release (scripts/desktop-local-release.mjs).
//
// The release builds every target from one dependency tree: macOS x64 on an arm64 Mac, Windows in
// the Linux container. npm installs only the host's native packages, so before a cross build the
// target's packages are fetched at their lockfile version, checked against the lockfile integrity
// and put in place of the host's. `restoreNatives` undoes it, and a leftover state file means a
// swap was never undone.
//
// Runs on the host and inside node:22-bookworm, so it uses only Node built-ins plus `npm`, `tar`
// and (for checks) `file`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Each entry puts `add` (a package-lock path) in place of `remove` (the host copy, moved aside).
// The app ships the server's own esbuild, not the root one, so the esbuild entries name
// packages/server/node_modules.
export const NATIVE_SWAPS = {
  "mac-x64": [
    { add: "node_modules/sherpa-onnx-darwin-x64", remove: "node_modules/sherpa-onnx-darwin-arm64" },
    {
      add: "node_modules/@msgpackr-extract/msgpackr-extract-darwin-x64",
      remove: "node_modules/@msgpackr-extract/msgpackr-extract-darwin-arm64",
    },
    {
      add: "packages/server/node_modules/@esbuild/darwin-x64",
      remove: "packages/server/node_modules/@esbuild/darwin-arm64",
    },
  ],
  windows: [
    { add: "node_modules/sherpa-onnx-win-x64", remove: "node_modules/sherpa-onnx-linux-x64" },
    {
      add: "node_modules/@msgpackr-extract/msgpackr-extract-win32-x64",
      remove: "node_modules/@msgpackr-extract/msgpackr-extract-linux-x64",
    },
    {
      add: "packages/server/node_modules/@esbuild/win32-x64",
      remove: "packages/server/node_modules/@esbuild/linux-x64",
    },
    { add: "packages/server/node_modules/@esbuild/win32-arm64", remove: null },
  ],
};

const STATE_FILE = "swap-state.json";

function readLockPackages(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, "package-lock.json"), "utf8")).packages ?? {};
}

/** Throws unless every package a swap adds is pinned in the lockfile with an integrity. */
export function checkSwapInLockfile(repo, pairs) {
  const packages = readLockPackages(repo);
  const missing = pairs
    .filter(({ add }) => !packages[add]?.version || !packages[add]?.integrity)
    .map(({ add }) => add);
  if (missing.length > 0) {
    throw new Error(`package-lock.json has no version and integrity for ${missing.join(", ")}`);
  }
}

function sriSha512(file) {
  return `sha512-${createHash("sha512").update(fs.readFileSync(file)).digest("base64")}`;
}

function defaultPack({ name, version, destination }) {
  const output = execFileSync(
    "npm",
    ["pack", `${name}@${version}`, "--silent", "--pack-destination", destination],
    { cwd: destination, encoding: "utf8" },
  );
  return path.join(destination, output.trim().split("\n").at(-1).trim());
}

function readState(workDir) {
  const file = path.join(workDir, STATE_FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

function writeState(workDir, state) {
  fs.writeFileSync(path.join(workDir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

/** True when `workDir` records a swap that has not been restored. */
export function hasPendingSwap(workDir) {
  return readState(workDir) !== null;
}

/**
 * Puts each pair's `add` package in place of its `remove` directory. The state file is written
 * after every move, so `restoreNatives` can undo a swap that stopped halfway.
 */
export function swapNatives({ repo, workDir, pairs, pack = defaultPack, log = console.log }) {
  if (hasPendingSwap(workDir)) {
    throw new Error(`${workDir} holds a swap that was never restored; restore it first`);
  }
  const packages = readLockPackages(repo);
  checkSwapInLockfile(repo, pairs);
  for (const { add } of pairs) {
    if (fs.existsSync(path.join(repo, add))) {
      throw new Error(`${add} is already installed; refusing to overwrite it`);
    }
  }
  fs.mkdirSync(path.join(workDir, "aside"), { recursive: true });
  const state = { repo, moved: [], added: [] };
  writeState(workDir, state);
  for (const { add, remove } of pairs) {
    const entry = packages[add];
    const name = add.split("node_modules/").at(-1);
    const tarball = pack({ name, version: entry.version, destination: workDir });
    const integrity = sriSha512(tarball);
    if (integrity !== entry.integrity) {
      throw new Error(
        `${name}@${entry.version}: integrity ${integrity} != lockfile ${entry.integrity}`,
      );
    }
    log(`verified ${name}@${entry.version}`);
    if (remove && fs.existsSync(path.join(repo, remove))) {
      const aside = path.join(workDir, "aside", remove.replaceAll("/", "__"));
      fs.renameSync(path.join(repo, remove), aside);
      state.moved.push([remove, aside]);
      writeState(workDir, state);
    }
    const extractDir = path.join(workDir, "extract");
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir);
    execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
    fs.mkdirSync(path.dirname(path.join(repo, add)), { recursive: true });
    fs.renameSync(path.join(extractDir, "package"), path.join(repo, add));
    state.added.push(add);
    writeState(workDir, state);
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(tarball, { force: true });
  }
  return state;
}

/** Undoes `swapNatives`. Does nothing when no swap is pending. */
export function restoreNatives({ workDir, log = console.log }) {
  const state = readState(workDir);
  if (!state) {
    return false;
  }
  for (const add of state.added.toReversed()) {
    fs.rmSync(path.join(state.repo, add), { recursive: true, force: true });
  }
  for (const [remove, aside] of state.moved.toReversed()) {
    const target = path.join(state.repo, remove);
    if (fs.existsSync(target)) {
      throw new Error(`Cannot restore ${remove}: something is already at ${target}`);
    }
    fs.renameSync(aside, target);
  }
  fs.rmSync(path.join(workDir, STATE_FILE));
  log(
    `restored natives in ${state.repo}: removed ${state.added.length}, put back ${state.moved.length}`,
  );
  return true;
}

/**
 * Runs `build` with the target's natives swapped in and always restores them afterwards, also
 * when the build throws or the user presses Ctrl-C (the child gets the signal and fails).
 */
export async function withSwappedNatives(options, build) {
  const ignore = () => {};
  process.on("SIGINT", ignore);
  process.on("SIGTERM", ignore);
  try {
    swapNatives(options);
    return await build();
  } finally {
    try {
      restoreNatives(options);
    } finally {
      process.off("SIGINT", ignore);
      process.off("SIGTERM", ignore);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Architecture of the shipped natives

const ARCH_ALIASES = [
  [/\b(?:x86_64|x86-64)\b/i, "x64"],
  [/\b(?:arm64e?|aarch64)\b/i, "arm64"],
  [/\b(?:i386|80386)\b/, "ia32"],
];

/** Reads `file -b` output: binary format and every architecture it names. Null when not a binary. */
export function classifyBinary(description) {
  let format = null;
  if (/\bMach-O\b/.test(description)) format = "macho";
  else if (/\bELF\b/.test(description)) format = "elf";
  else if (/\bPE32\+?\b/.test(description)) format = "pe";
  if (!format) {
    return null;
  }
  const archs = new Set();
  for (const part of description.split(/[[\]]/)) {
    for (const [pattern, arch] of ARCH_ALIASES) {
      if (pattern.test(part)) archs.add(arch);
    }
  }
  return { format, archs: [...archs] };
}

export const NATIVE_TARGETS = {
  "mac-arm64": { platform: "darwin", arch: "arm64", format: "macho" },
  "mac-x64": { platform: "darwin", arch: "x64", format: "macho" },
  "linux-x64": { platform: "linux", arch: "x64", format: "elf" },
  "win-x64": { platform: "win32", arch: "x64", format: "pe" },
  "win-arm64": { platform: "win32", arch: "arm64", format: "pe" },
};

// Mismatches that are known and harmless. Anything else of the wrong format or architecture fails.
function allowedMismatches(target) {
  const allowed = [
    {
      pattern: /^node_modules\/@esbuild\/[^/]+\//,
      reason: "esbuild loads the package of the running platform",
    },
    {
      pattern: /^node_modules\/esbuild\/bin\/esbuild$/,
      reason: "esbuild's fallback CLI binary, unused when its platform package is present",
    },
  ];
  if (NATIVE_TARGETS[target].platform === "win32") {
    allowed.push({
      pattern: /^node_modules\/node-pty\/third_party\//,
      reason: "node-pty keeps ConPTY for every Windows architecture and picks one at run time",
    });
  }
  if (target === "win-arm64") {
    allowed.push({
      pattern:
        /^node_modules\/(?:sherpa-onnx-win-x64|@msgpackr-extract\/msgpackr-extract-win32-x64)\//,
      reason: "the lockfile has no Windows arm64 build of sherpa-onnx or msgpackr-extract",
    });
  }
  return allowed;
}

// The natives the app loads. Each must be present and built for the target.
function requiredNatives(target) {
  const { platform, arch } = NATIVE_TARGETS[target];
  const plat = { darwin: "darwin", linux: "linux", win32: "win" }[platform];
  const sherpaArch = platform === "win32" ? "x64" : arch;
  const msgpackrArch = platform === "win32" ? "x64" : arch;
  const msgpackrPlatform = platform === "win32" ? "win32" : platform;
  return [
    { dir: `node_modules/sherpa-onnx-${plat}-${sherpaArch}`, arch: sherpaArch },
    {
      dir: `node_modules/@msgpackr-extract/msgpackr-extract-${msgpackrPlatform}-${msgpackrArch}`,
      arch: msgpackrArch,
    },
    { dir: `node_modules/@esbuild/${platform}-${arch}`, arch },
    { dir: `node_modules/node-pty/prebuilds/${platform}-${arch}`, arch },
  ];
}

const BINARY_MAGICS = [
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]), // ELF
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), // Mach-O 64
  Buffer.from([0xce, 0xfa, 0xed, 0xfe]), // Mach-O 32
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]), // Mach-O universal
];

function looksBinary(file) {
  const head = Buffer.alloc(4);
  const fd = fs.openSync(file, "r");
  try {
    const read = fs.readSync(fd, head, 0, 4, 0);
    if (read < 2) return false;
    if (head[0] === 0x4d && head[1] === 0x5a) return true; // MZ, Windows PE
    return read === 4 && BINARY_MAGICS.some((magic) => magic.equals(head));
  } finally {
    fs.closeSync(fd);
  }
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

export function describeWithFile(file) {
  return execFileSync("file", ["-b", file], { encoding: "utf8" }).trim();
}

/**
 * Checks the binaries under an `app.asar.unpacked` directory with `file`: the natives the app
 * loads must exist and match the target, and no other binary may have the wrong format or
 * architecture unless it is a known, harmless case (returned as notes).
 */
export function checkUnpackedNatives(unpackedDir, target, { describe = describeWithFile } = {}) {
  const spec = NATIVE_TARGETS[target];
  if (!spec) throw new Error(`Unknown native target ${target}`);
  const errors = [];
  const notes = [];
  if (!fs.existsSync(unpackedDir)) {
    return { errors: [`${unpackedDir} does not exist`], notes, binaries: [] };
  }
  const allowed = allowedMismatches(target);
  const binaries = listFiles(unpackedDir)
    .filter(looksBinary)
    .map((file) => {
      const relative = path.relative(unpackedDir, file).split(path.sep).join("/");
      const description = describe(file);
      return { relative, description, kind: classifyBinary(description) };
    })
    .filter((binary) => binary.kind);

  for (const binary of binaries) {
    const { format, archs } = binary.kind;
    if (format === spec.format && archs.includes(spec.arch)) continue;
    const allow = allowed.find(({ pattern }) => pattern.test(binary.relative));
    const found = `${format} ${archs.join("+") || "unknown arch"}`;
    if (allow) {
      notes.push(`${binary.relative}: ${found} (${allow.reason})`);
    } else {
      errors.push(`${binary.relative}: ${found}, expected ${spec.format} ${spec.arch}`);
    }
  }

  for (const required of requiredNatives(target)) {
    const inside = binaries.filter((binary) => binary.relative.startsWith(`${required.dir}/`));
    const matching = inside.filter(
      ({ kind }) => kind.format === spec.format && kind.archs.includes(required.arch),
    );
    if (matching.length === 0) {
      errors.push(`${required.dir}: no ${spec.format} ${required.arch} native shipped`);
    }
  }
  return { errors, notes, binaries };
}

// ---------------------------------------------------------------------------------------------
// CLI, used inside the Docker container for the Windows build.

const USAGE = `Usage:
  node natives.mjs swap --repo <dir> --work <dir> --target <mac-x64|windows>
  node natives.mjs restore --work <dir>
  node natives.mjs check --target <${Object.keys(NATIVE_TARGETS).join("|")}> <app.asar.unpacked>`;

function main(argv) {
  const [command, ...rest] = argv;
  const options = { positional: [] };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg.startsWith("--")) options[arg.slice(2)] = rest[++index];
    else options.positional.push(arg);
  }
  if (command === "swap" && options.repo && options.work && NATIVE_SWAPS[options.target]) {
    swapNatives({ repo: options.repo, workDir: options.work, pairs: NATIVE_SWAPS[options.target] });
    return 0;
  }
  if (command === "restore" && options.work) {
    restoreNatives({ workDir: options.work });
    return 0;
  }
  if (command === "check" && options.target && options.positional.length === 1) {
    const result = checkUnpackedNatives(options.positional[0], options.target);
    for (const note of result.notes) console.log(`note: ${note}`);
    for (const error of result.errors) console.error(`error: ${error}`);
    console.log(`${result.binaries.length} binaries checked, ${result.errors.length} errors`);
    return result.errors.length > 0 ? 1 : 0;
  }
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
