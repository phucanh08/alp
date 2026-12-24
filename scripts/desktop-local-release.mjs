// Builds an Alp Desktop release on this Mac: macOS arm64 and x64 here, Linux x64 and Windows
// x64/arm64 in Docker. It never publishes. See docs/release.md#build-the-installers.
//
//   node scripts/desktop-local-release.mjs <command> --tag desktop-vX.Y.Z[-beta.N] [options]
//
// Every step records itself in <out>/state.json, so `run` continues where a failed run stopped.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseChangelogEntries } from "./changelog-utils.mjs";
import {
  assembleDesktopReleaseManifests,
  manifestNamesForVersion,
  validateManifestAssets,
  versionFromDesktopTag,
} from "./desktop-release-manifests.mjs";
import {
  NATIVE_SWAPS,
  checkSwapInLockfile,
  checkUnpackedNatives,
  hasPendingSwap,
  restoreNatives,
  withSwappedNatives,
} from "./desktop-local-release/natives.mjs";
import { isMainModule } from "./is-main-module.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = path.join(SCRIPT_DIR, "desktop-local-release");
const DEFAULT_REPO = path.resolve(SCRIPT_DIR, "..");
const RELEASE_REPO = "phucanh08/alp";
const DOCKER_IMAGE = "node:22-bookworm";

export const STEPS = [
  "preflight",
  "mac-arm64",
  "mac-x64",
  "linux",
  "windows",
  "verify",
  "manifests",
  "notes",
];

// What each step adds to the disk, in GB, measured loosely on 0.23.0-beta.1: build folders,
// collected installers, and for the Docker steps the container's node_modules and outputs.
export const STEP_DISK_GB = {
  preflight: 0,
  "mac-arm64": 5,
  "mac-x64": 3,
  linux: 5,
  windows: 7,
  verify: 0,
  manifests: 0,
  notes: 0,
};

const PREREQUISITES = {
  preflight: [],
  // The other builds reuse the server, desktop main and app bundle this one builds.
  "mac-arm64": ["preflight"],
  "mac-x64": ["mac-arm64"],
  linux: ["mac-arm64"],
  windows: ["mac-arm64"],
  verify: ["mac-arm64", "mac-x64", "linux", "windows"],
  manifests: ["verify"],
  notes: ["preflight"],
};

const BUILD_STEPS = ["mac-arm64", "mac-x64", "linux", "windows"];

// app.asar.unpacked copies in each target folder, and the native target each one is checked as.
export const UNPACKED_DIRS = {
  "mac-arm64": [["app.asar.unpacked", "mac-arm64"]],
  "mac-x64": [["app.asar.unpacked", "mac-x64"]],
  linux: [["app.asar.unpacked", "linux-x64"]],
  windows: [
    ["app.asar.unpacked-x64", "win-x64"],
    ["app.asar.unpacked-arm64", "win-arm64"],
  ],
};

export function releaseInfo(tag) {
  const version = versionFromDesktopTag(tag);
  const names = manifestNamesForVersion(version);
  return {
    tag,
    version,
    channel: names.channel,
    manifests: {
      "mac-arm64": names.mac,
      "mac-x64": names.mac,
      linux: names.linux,
      windows: names.windows,
    },
  };
}

/** The 20 installer files of a release, by the target folder that holds them. */
export function expectedReleaseFiles(version) {
  const mac = (arch) => [
    `Alp-${version}-${arch}.dmg`,
    `Alp-${version}-${arch}.dmg.blockmap`,
    `Alp-${version}-${arch}.zip`,
    `Alp-${version}-${arch}.zip.blockmap`,
  ];
  return {
    "mac-arm64": mac("arm64"),
    "mac-x64": mac("x64"),
    linux: [
      "Alp-x86_64.AppImage",
      `Alp-${version}-amd64.deb`,
      `Alp-${version}-x86_64.rpm`,
      `Alp-${version}-x64.tar.gz`,
    ],
    windows: [
      `Alp-Setup-${version}.exe`,
      `Alp-Setup-${version}.exe.blockmap`,
      `Alp-Setup-${version}-x64.exe`,
      `Alp-Setup-${version}-x64.exe.blockmap`,
      `Alp-Setup-${version}-arm64.exe`,
      `Alp-Setup-${version}-arm64.exe.blockmap`,
      `Alp-Setup-${version}-x64.zip`,
      `Alp-Setup-${version}-arm64.zip`,
    ],
  };
}

/** Lists what is missing from or unexpected in each target folder of the output directory. */
export function checkCollectedFiles(outDir, info) {
  const errors = [];
  const expected = expectedReleaseFiles(info.version);
  for (const [target, installers] of Object.entries(expected)) {
    const dir = path.join(outDir, target);
    if (!fs.existsSync(dir)) {
      errors.push(`${target}: ${dir} does not exist`);
      continue;
    }
    const allowed = new Set([
      ...installers,
      info.manifests[target],
      ...UNPACKED_DIRS[target].map(([name]) => name),
    ]);
    const present = fs.readdirSync(dir).filter((name) => !name.startsWith("."));
    for (const name of allowed) {
      if (!present.includes(name)) errors.push(`${target}: missing ${name}`);
    }
    for (const name of present) {
      if (!allowed.has(name)) errors.push(`${target}: unexpected ${name}`);
    }
  }
  return errors;
}

export function sha256File(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    let read = fs.readSync(fd, buffer, 0, buffer.length, null);
    while (read > 0) {
      hash.update(buffer.subarray(0, read));
      read = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** The 23 files to upload: 20 installers and the three assembled manifests. */
export function uploadFiles(outDir, info) {
  const files = Object.entries(expectedReleaseFiles(info.version)).flatMap(([target, names]) =>
    names.map((name) => path.join(outDir, target, name)),
  );
  const { mac, linux, windows } = manifestNamesForVersion(info.version);
  return [...files, ...[mac, linux, windows].map((name) => path.join(outDir, "manifests", name))];
}

/**
 * Compares a draft's assets with the local files: the same 23 names, and each GitHub digest equal
 * to the local sha256. `assets` is `gh release view --json assets` output.
 */
export function compareReleaseAssets(assets, localSums) {
  const errors = [];
  const remote = new Map(assets.map((asset) => [asset.name, asset]));
  for (const [name, sha256] of localSums) {
    const asset = remote.get(name);
    if (!asset) {
      errors.push(`${name} is not on the release`);
    } else if (!asset.digest) {
      errors.push(`${name} has no digest on GitHub; update gh and retry`);
    } else if (asset.digest !== `sha256:${sha256}`) {
      errors.push(`${name}: GitHub ${asset.digest}, local sha256:${sha256}`);
    }
  }
  for (const name of remote.keys()) {
    if (!localSums.has(name)) errors.push(`${name} is on the release but was not built locally`);
  }
  return errors;
}

export function readSums(file) {
  return new Map(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha256, name] = line.split(/\s+/);
        return [name, sha256];
      }),
  );
}

// ---------------------------------------------------------------------------------------------
// Preflight

function formatGb(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function requiredDiskGb(steps) {
  return steps.reduce((total, step) => total + (STEP_DISK_GB[step] ?? 0), 0);
}

function defaultDeps(repo) {
  return {
    git: (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim(),
    docker: (args) =>
      execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    freeBytes: (dir) => {
      const stats = fs.statfsSync(dir);
      return stats.bavail * stats.bsize;
    },
    hasCommand: (cmd, args) => {
      try {
        execFileSync(cmd, args, { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    },
    env: process.env,
    platform: process.platform,
    arch: process.arch,
  };
}

function tryRun(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    const stderr = error?.stderr?.toString().trim();
    return { ok: false, error: stderr || error?.message || String(error) };
  }
}

function nearestExisting(dir) {
  let current = path.resolve(dir);
  while (!fs.existsSync(current)) current = path.dirname(current);
  return current;
}

function checkReleaseCommit({ info, deps, builtBefore }, report) {
  const dirty = tryRun(() => deps.git(["status", "--porcelain"]));
  if (!dirty.ok) {
    report.errors.push(`Not a git checkout: ${dirty.error}`);
    return false;
  }
  if (dirty.value) {
    const files = dirty.value.split("\n").slice(0, 10).join("\n  ");
    const message = `The working tree has uncommitted changes; the release builds from HEAD:\n  ${files}`;
    (builtBefore ? report.warnings : report.errors).push(message);
  }
  const commit = deps.git(["rev-parse", "HEAD"]);
  report.facts.commit = commit;
  const branch = tryRun(() => deps.git(["branch", "--show-current"]));
  const tagCommit = tryRun(() =>
    deps.git(["rev-parse", "-q", "--verify", `refs/tags/${info.tag}^{commit}`]),
  );
  if (tagCommit.ok && tagCommit.value) {
    if (tagCommit.value !== commit) {
      report.errors.push(
        `Tag ${info.tag} points to ${tagCommit.value.slice(0, 10)}, but HEAD is ${commit.slice(0, 10)}. Check out the release commit.`,
      );
    }
  } else if (branch.value !== `release/${info.tag}`) {
    const found = branch.value ? `branch ${branch.value}` : "a detached HEAD";
    report.errors.push(
      `HEAD is not the release commit: expected branch release/${info.tag} or tag ${info.tag} at HEAD, found ${found}.`,
    );
  }
  return true;
}

function checkSources({ repo, info, needs }, report) {
  for (const file of ["package.json", "packages/desktop/package.json"]) {
    const version = JSON.parse(fs.readFileSync(path.join(repo, file), "utf8")).version;
    if (version !== info.version) {
      report.errors.push(`${file} has version ${version}, but ${info.tag} needs ${info.version}.`);
    }
  }
  if (needs("notes")) {
    const parsed = tryRun(() =>
      parseChangelogEntries(fs.readFileSync(path.join(repo, "CHANGELOG.md"), "utf8")).find(
        (candidate) => candidate.version === info.version,
      ),
    );
    if (!parsed.ok) {
      report.errors.push(`CHANGELOG.md cannot be read: ${parsed.error}`);
    } else if (!parsed.value?.bodyLines.length) {
      report.errors.push(`CHANGELOG.md has no entry for ${info.version}.`);
    }
  }
  for (const step of ["mac-x64", "windows"]) {
    if (!needs(step)) continue;
    const pinned = tryRun(() => checkSwapInLockfile(repo, NATIVE_SWAPS[step]));
    if (!pinned.ok) report.errors.push(`${step}: ${pinned.error}`);
  }
}

function checkMacHost({ deps }, report) {
  if (deps.platform !== "darwin" || deps.arch !== "arm64") {
    report.errors.push(
      `The macOS builds need an Apple silicon Mac; this is ${deps.platform} ${deps.arch}.`,
    );
  } else if (!deps.hasCommand("xcrun", ["--find", "actool"])) {
    report.errors.push(
      "xcrun cannot find actool. Install Xcode 26 or later; the app icon needs it.",
    );
  }
  if (!deps.env.CSC_LINK) {
    report.warnings.push(
      "CSC_LINK is not set, so the macOS builds are ad-hoc signed, without hardened runtime or notarization.",
    );
  }
}

/** Returns the extra GB a missing image needs. */
function checkDocker({ deps }, report) {
  const docker = tryRun(() => deps.docker(["info", "--format", "{{.ServerVersion}}"]));
  if (!docker.ok) {
    report.errors.push(
      `Docker is not running (docker info: ${docker.error.split("\n")[0]}). Start Docker Desktop.`,
    );
    return 0;
  }
  const image = tryRun(() =>
    deps.docker(["image", "inspect", "--platform", "linux/amd64", DOCKER_IMAGE]),
  );
  if (image.ok) return 0;
  report.warnings.push(
    `${DOCKER_IMAGE} (linux/amd64) is not pulled; the first container start downloads about 1.6 GB.`,
  );
  return 2;
}

function checkDisk({ repo, outDir, steps, deps }, extraGb, report) {
  const needGb = requiredDiskGb(steps) + extraGb;
  if (needGb === 0) return;
  const checked = [...new Set([repo, nearestExisting(outDir)])];
  const free = Math.min(...checked.map((dir) => deps.freeBytes(dir)));
  report.facts.freeBytes = free;
  if (free < needGb * 1024 ** 3) {
    const building = steps.filter((step) => STEP_DISK_GB[step] > 0).join(", ");
    report.errors.push(
      `Free disk is ${formatGb(free)}; the steps ${building} need about ${needGb} GB. ` +
        "Free space yourself (see docs/release.md#disk-space) and rerun. This script deletes nothing to make room.",
    );
  }
}

/**
 * Checks that the steps can run. Returns errors (stop) and warnings (go on). `builtBefore` relaxes
 * the clean-tree rule to a warning once a build step has run, since it already used this tree.
 */
export function preflightChecks({ repo, outDir, info, steps, deps, builtBefore = false }) {
  const report = { errors: [], warnings: [], facts: {} };
  const needs = (...names) => names.some((name) => steps.includes(name));
  const input = { repo, outDir, info, steps, deps, builtBefore, needs };
  if (!checkReleaseCommit(input, report)) return report;
  checkSources(input, report);
  if (needs("mac-arm64", "mac-x64")) checkMacHost(input, report);
  const imageGb = needs("linux", "windows") ? checkDocker(input, report) : 0;
  checkDisk(input, imageGb, report);
  return report;
}

// ---------------------------------------------------------------------------------------------
// State

function statePath(outDir) {
  return path.join(outDir, "state.json");
}

export function loadState(outDir) {
  const file = statePath(outDir);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

function saveState(outDir, state) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(statePath(outDir), `${JSON.stringify(state, null, 2)}\n`);
}

/** The steps `run` still has to do, in order. */
export function pendingSteps(state) {
  return STEPS.filter((step) => !state?.steps?.[step]);
}

function markDone(ctx, step, extra = {}) {
  ctx.state.steps[step] = { at: new Date().toISOString(), ...extra };
  // A rebuilt target makes the earlier verification and manifests stale.
  if (BUILD_STEPS.includes(step)) {
    delete ctx.state.steps.verify;
    delete ctx.state.steps.manifests;
  }
  saveState(ctx.outDir, ctx.state);
}

// ---------------------------------------------------------------------------------------------
// Commands

function unsignedMacArgs(env) {
  return env.CSC_LINK
    ? []
    : ["-c.mac.identity=-", "-c.mac.hardenedRuntime=false", "-c.mac.notarize=false"];
}

function buildEnv(env) {
  const next = { ...env };
  // The packaged smoke asserts signed-release properties, so an unsigned build cannot pass it.
  delete next.ALP_DESKTOP_SMOKE;
  return next;
}

/** The commands a build step runs, for `--dry-run` and for the step itself. */
export function stepCommands(step, ctx) {
  const { repo, info, env } = ctx;
  const channel = `-c.publish.channel=${info.channel}`;
  const desktop = path.join(repo, "packages/desktop");
  switch (step) {
    case "mac-arm64":
      return [
        {
          cwd: repo,
          cmd: "npm",
          args: [
            "run",
            "build:desktop",
            "--",
            "--publish",
            "never",
            "--mac",
            "--arm64",
            channel,
            "-c.directories.output=release/mac-arm64",
            ...unsignedMacArgs(env),
          ],
        },
      ];
    case "mac-x64":
      return [
        { cwd: repo, cmd: "npm", args: ["run", "build:main", "--workspace=@alp/desktop"] },
        {
          cwd: desktop,
          cmd: "npx",
          args: [
            "electron-builder",
            "--config",
            "electron-builder.yml",
            "--publish",
            "never",
            "--mac",
            "--x64",
            channel,
            "-c.directories.output=release/mac-x64",
            ...unsignedMacArgs(env),
          ],
          swap: "mac-x64",
        },
      ];
    case "linux":
    case "windows":
      return dockerCommands([step], ctx);
    default:
      return [];
  }
}

function dockerCommands(targets, ctx) {
  const { repo, outDir, info, state } = ctx;
  const src = path.join(outDir, "docker-src");
  const name = `alp-desktop-release-${info.version}`.replace(/[^\w.-]/g, "-");
  return [
    {
      cwd: repo,
      cmd: "docker",
      args: [
        "run",
        "--rm",
        "--name",
        name,
        "--platform",
        "linux/amd64",
        "-v",
        `${src}:/src:ro`,
        "-v",
        `${TOOLS_DIR}:/tools:ro`,
        "-v",
        `${path.join(outDir, "linux")}:/out/linux`,
        "-v",
        `${path.join(outDir, "windows")}:/out/windows`,
        DOCKER_IMAGE,
        "bash",
        "/tools/docker-build.sh",
        info.channel,
        ...targets,
      ],
      prepare: { src, commit: state?.commit },
    },
  ];
}

function formatCommand({ cwd, cmd, args }) {
  const quoted = args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg}'`));
  return `(cd ${cwd} && ${cmd} ${quoted.join(" ")})`;
}

function runLogged({ cwd, cmd, args, env }, logFile) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.createWriteStream(logFile, { flags: "a" });
  log.write(`\n$ ${formatCommand({ cwd, cmd, args })}\n`);
  console.log(`$ ${formatCommand({ cwd, cmd, args })}`);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["inherit", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      log.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      log.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      log.end();
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with ${signal ?? code}; log: ${logFile}`));
    });
  });
}

function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    fs.copyFileSync(from, to);
    fs.rmSync(from);
  }
}

function findMacApp(releaseDir) {
  for (const entry of fs.readdirSync(releaseDir)) {
    const app = path.join(releaseDir, entry, "Alp.app");
    if (entry.startsWith("mac") && fs.existsSync(app)) return app;
  }
  throw new Error(`No Alp.app under ${releaseDir}`);
}

/** Checks one collected target: its natives and its own manifest. Throws with every problem. */
export function checkTarget(outDir, info, target, { describe } = {}) {
  const dir = path.join(outDir, target);
  const problems = [];
  const notes = [];
  for (const [name, nativeTarget] of UNPACKED_DIRS[target]) {
    const result = checkUnpackedNatives(
      path.join(dir, name),
      nativeTarget,
      describe ? { describe } : {},
    );
    problems.push(...result.errors.map((error) => `${target} natives (${nativeTarget}): ${error}`));
    notes.push(...result.notes.map((note) => `${nativeTarget}: ${note}`));
    if (result.errors.length === 0) {
      console.log(`${nativeTarget}: ${result.binaries.length} binaries are ${nativeTarget}`);
    }
  }
  const manifest = path.join(dir, info.manifests[target]);
  if (!fs.existsSync(manifest)) {
    problems.push(`${target}: missing ${info.manifests[target]}`);
  } else {
    const checked = tryRun(() =>
      validateManifestAssets(manifest, { version: info.version, assetDirs: [dir] }),
    );
    if (!checked.ok) problems.push(checked.error);
  }
  for (const note of notes) console.log(`note: ${note}`);
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
}

function collectMac(ctx, target) {
  const releaseDir = path.join(ctx.repo, "packages/desktop/release", target);
  const outTarget = path.join(ctx.outDir, target);
  resetDir(outTarget);
  for (const name of [
    ...expectedReleaseFiles(ctx.info.version)[target],
    ctx.info.manifests[target],
  ]) {
    const from = path.join(releaseDir, name);
    if (!fs.existsSync(from))
      throw new Error(`${target}: the build wrote no ${name} in ${releaseDir}`);
    moveFile(from, path.join(outTarget, name));
  }
  const unpacked = path.join(findMacApp(releaseDir), "Contents/Resources/app.asar.unpacked");
  fs.cpSync(unpacked, path.join(outTarget, "app.asar.unpacked"), {
    recursive: true,
    verbatimSymlinks: true,
  });
}

function prepareDockerSource(ctx, { src, commit }) {
  if (!fs.existsSync(path.join(src, ".git"))) {
    // A clean clone: the container must not see this tree's macOS node_modules.
    execFileSync("git", ["clone", "-q", "--local", "--no-checkout", ctx.repo, src], {
      stdio: "inherit",
    });
  }
  execFileSync("git", ["-C", src, "checkout", "-q", "--detach", "--force", commit], {
    stdio: "inherit",
  });
  // Metro runs out of memory under emulation, so the container reuses the macOS build's bundle.
  const appDist = path.join(src, "packages/app/dist");
  fs.rmSync(appDist, { recursive: true, force: true });
  fs.cpSync(path.join(ctx.repo, "packages/app/dist"), appDist, { recursive: true });
}

async function runCommands(ctx, step, commands) {
  const logFile = path.join(ctx.outDir, "logs", `${step}.log`);
  for (const command of commands) {
    if (ctx.dryRun) {
      if (command.swap) console.log(`  (swap natives for ${command.swap}, restored afterwards)`);
      console.log(`  ${formatCommand(command)}`);
      continue;
    }
    if (command.prepare) prepareDockerSource(ctx, command.prepare);
    const env = buildEnv(ctx.env);
    if (command.swap) {
      await withSwappedNatives(
        { repo: ctx.repo, workDir: swapDir(ctx), pairs: NATIVE_SWAPS[command.swap] },
        () => runLogged({ ...command, env }, logFile),
      );
    } else {
      await runLogged({ ...command, env }, logFile);
    }
  }
}

function swapDir(ctx) {
  return path.join(ctx.outDir, "swap-mac-x64");
}

async function runMacStep(ctx, target) {
  if (!ctx.dryRun) resetDir(path.join(ctx.repo, "packages/desktop/release", target));
  await runCommands(ctx, target, stepCommands(target, ctx));
  if (ctx.dryRun) {
    console.log(
      `  then move the installers and ${ctx.info.manifests[target]} to ${path.join(ctx.outDir, target)} and check them`,
    );
    return;
  }
  collectMac(ctx, target);
  checkTarget(ctx.outDir, ctx.info, target);
  markDone(ctx, target);
}

async function runDockerSteps(ctx, targets) {
  if (!ctx.dryRun) {
    for (const target of targets) resetDir(path.join(ctx.outDir, target));
    for (const other of ["linux", "windows"])
      fs.mkdirSync(path.join(ctx.outDir, other), { recursive: true });
  }
  await runCommands(ctx, targets.join("+"), dockerCommands(targets, ctx));
  if (ctx.dryRun) {
    console.log(
      `  then check ${targets.map((target) => path.join(ctx.outDir, target)).join(", ")}`,
    );
    return;
  }
  for (const target of targets) {
    if (!fs.existsSync(path.join(ctx.outDir, target, ".complete"))) {
      throw new Error(`${target}: the container finished without completing the build`);
    }
    checkTarget(ctx.outDir, ctx.info, target);
    markDone(ctx, target);
  }
}

function verifyStep(ctx) {
  const errors = checkCollectedFiles(ctx.outDir, ctx.info);
  for (const target of BUILD_STEPS) {
    const checked = tryRun(() => checkTarget(ctx.outDir, ctx.info, target));
    if (!checked.ok) errors.push(checked.error);
  }
  if (errors.length > 0) throw new Error(`Verification failed:\n${errors.join("\n")}`);
  console.log(
    `All 20 installers are present, their natives match, and each build's manifest matches its files.`,
  );
  markDone(ctx, "verify");
}

function manifestsStep(ctx) {
  const { outDir, info } = ctx;
  const manifestsDir = path.join(outDir, "manifests");
  resetDir(manifestsDir);
  const written = assembleDesktopReleaseManifests({
    tag: info.tag,
    macArm64: path.join(outDir, "mac-arm64", info.manifests["mac-arm64"]),
    macX64: path.join(outDir, "mac-x64", info.manifests["mac-x64"]),
    linux: path.join(outDir, "linux", info.manifests.linux),
    windows: path.join(outDir, "windows", info.manifests.windows),
    outDir: manifestsDir,
    assetDirs: BUILD_STEPS.map((target) => path.join(outDir, target)),
  });
  for (const file of written) console.log(`Wrote ${file}`);
  const files = uploadFiles(outDir, info);
  fs.writeFileSync(path.join(outDir, "upload.txt"), `${files.join("\n")}\n`);
  fs.writeFileSync(
    path.join(outDir, "SHA256SUMS"),
    files.map((file) => `${sha256File(file)}  ${path.basename(file)}\n`).join(""),
  );
  console.log(`Wrote ${path.join(outDir, "upload.txt")} and SHA256SUMS (${files.length} files)`);
  markDone(ctx, "manifests");
}

function notesStep(ctx) {
  const entry = parseChangelogEntries(
    fs.readFileSync(path.join(ctx.repo, "CHANGELOG.md"), "utf8"),
  ).find((candidate) => candidate.version === ctx.info.version);
  if (!entry?.bodyLines.length)
    throw new Error(`CHANGELOG.md has no entry for ${ctx.info.version}`);
  // Same body as Desktop Release writes from the tagged changelog.
  const file = path.join(ctx.outDir, "release-notes.md");
  fs.writeFileSync(file, `${entry.bodyLines.join("\n").trim()}\n`);
  console.log(`Wrote ${file}`);
  markDone(ctx, "notes");
}

function restoreLeftoverSwap(ctx) {
  if (!hasPendingSwap(swapDir(ctx))) return;
  console.log(
    "A previous macOS x64 build stopped before restoring its natives; restoring them now.",
  );
  restoreNatives({ workDir: swapDir(ctx) });
}

async function runStep(ctx, step) {
  const started = Date.now();
  console.log(`\n=== ${step}${ctx.dryRun ? " (dry run)" : ""}`);
  switch (step) {
    case "preflight":
      if (!ctx.dryRun) markDone(ctx, "preflight", { commit: ctx.state.commit });
      break;
    case "mac-arm64":
    case "mac-x64":
      await runMacStep(ctx, step);
      break;
    case "linux":
    case "windows":
      await runDockerSteps(ctx, [step]);
      break;
    case "verify":
      if (!ctx.dryRun) verifyStep(ctx);
      break;
    case "manifests":
      if (!ctx.dryRun) manifestsStep(ctx);
      else
        console.log(
          `  assemble the three manifests into ${path.join(ctx.outDir, "manifests")}, write upload.txt and SHA256SUMS`,
        );
      break;
    case "notes":
      if (!ctx.dryRun) notesStep(ctx);
      else console.log(`  write ${path.join(ctx.outDir, "release-notes.md")} from CHANGELOG.md`);
      break;
    default:
      throw new Error(`Unknown step ${step}`);
  }
  if (!ctx.dryRun)
    console.log(`=== ${step} done in ${Math.round((Date.now() - started) / 1000)} s`);
}

function printStatus(ctx) {
  console.log(`${ctx.info.tag} (${ctx.info.channel}) in ${ctx.outDir}`);
  console.log(`commit ${ctx.state?.commit ?? "(not recorded yet)"}`);
  for (const step of STEPS) {
    const done = ctx.state?.steps?.[step];
    console.log(`  ${done ? "done   " : "pending"} ${step}${done ? `  ${done.at}` : ""}`);
  }
}

function checkDraft(ctx) {
  const sumsFile = path.join(ctx.outDir, "SHA256SUMS");
  if (!fs.existsSync(sumsFile))
    throw new Error("Run the manifests step first; SHA256SUMS is missing");
  const release = JSON.parse(
    execFileSync(
      "gh",
      [
        "release",
        "view",
        ctx.info.tag,
        "--repo",
        RELEASE_REPO,
        "--json",
        "isDraft,isPrerelease,assets",
      ],
      { encoding: "utf8" },
    ),
  );
  const errors = compareReleaseAssets(release.assets, readSums(sumsFile));
  const wantPrerelease = ctx.info.channel === "beta";
  if (release.isPrerelease !== wantPrerelease) {
    errors.push(
      `isPrerelease is ${release.isPrerelease}; a ${ctx.info.channel} release needs ${wantPrerelease}`,
    );
  }
  if (errors.length === 0) {
    const tsv = path.join(ctx.outDir, "release-assets.tsv");
    fs.writeFileSync(tsv, release.assets.map((asset) => `${asset.name}\t${asset.size}\n`).join(""));
    const assets = new Map(release.assets.map((asset) => [asset.name, asset.size]));
    const checkDir = path.join(ctx.outDir, "manifests-check");
    const assembled = tryRun(() =>
      assembleDesktopReleaseManifests({
        tag: ctx.info.tag,
        macArm64: path.join(ctx.outDir, "mac-arm64", ctx.info.manifests["mac-arm64"]),
        macX64: path.join(ctx.outDir, "mac-x64", ctx.info.manifests["mac-x64"]),
        linux: path.join(ctx.outDir, "linux", ctx.info.manifests.linux),
        windows: path.join(ctx.outDir, "windows", ctx.info.manifests.windows),
        outDir: checkDir,
        assets,
      }),
    );
    if (!assembled.ok) errors.push(assembled.error);
  }
  if (errors.length > 0)
    throw new Error(`The release does not match the local build:\n${errors.join("\n")}`);
  console.log(
    `${ctx.info.tag}: ${release.assets.length} assets match the local sha256 and manifests (draft: ${release.isDraft}, prerelease: ${release.isPrerelease}).`,
  );
}

// ---------------------------------------------------------------------------------------------
// CLI

const USAGE = `Usage: node scripts/desktop-local-release.mjs <command> --tag <desktop-vX.Y.Z[-beta.N]> [options]

Commands:
  run              Run every pending step in order (${STEPS.join(", ")})
  <step>           Run one step; its earlier steps must be done
  status           Show which steps are done
  check-draft      Compare the GitHub draft's assets with the local files (read-only)
  restore-natives  Put back the arm64 natives a stopped macOS x64 build left swapped

Options:
  --out <dir>      Output directory (default: <repo>/.dev/desktop-release/<tag>)
  --repo <dir>     Release checkout to build (default: this script's checkout)
  --force          Run the step again even if it is done
  --dry-run        Print what would run without running it`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, force: false, dryRun: false };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--force") options.force = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (["--tag", "--out", "--repo"].includes(arg)) options[arg.slice(2)] = rest[++index];
    else throw new Error(`Unknown argument ${arg}\n\n${USAGE}`);
  }
  return options;
}

/** The steps a command runs, or null when there is nothing to do. */
function selectSteps(options, ctx) {
  if (options.command === "run") {
    return options.force ? [...STEPS] : pendingSteps(ctx.state);
  }
  const step = options.command;
  const missing = PREREQUISITES[step].filter((needed) => !ctx.state?.steps?.[needed]);
  if (missing.length > 0) {
    throw new Error(`Run ${missing.join(", ")} before ${step}.`);
  }
  if (ctx.state?.steps?.[step] && !options.force) {
    console.log(`${step} is already done; pass --force to run it again.`);
    return [];
  }
  return [step];
}

/** Runs preflight for `steps` and records the commit. Returns false when the run must stop. */
function startRun(ctx, steps, deps) {
  const { repo, outDir, info } = ctx;
  if (!ctx.dryRun) restoreLeftoverSwap(ctx);
  const builtBefore = BUILD_STEPS.some((step) => ctx.state?.steps?.[step]);
  const checks = preflightChecks({ repo, outDir, info, steps, deps, builtBefore });
  const { commit, freeBytes } = checks.facts;
  if (ctx.state?.commit && commit && ctx.state.commit !== commit) {
    checks.errors.push(
      `${outDir} was built from ${ctx.state.commit.slice(0, 10)}, but HEAD is ${commit.slice(0, 10)}. Use another --out.`,
    );
  }
  for (const warning of checks.warnings) console.warn(`warning: ${warning}`);
  for (const error of checks.errors) console.error(`error: ${error}`);
  const free = freeBytes ? `, ${formatGb(freeBytes)} free` : "";
  console.log(
    `${info.tag} (${info.channel}) from ${(commit ?? "").slice(0, 10)} into ${outDir}${free}`,
  );
  if (!ctx.dryRun && checks.errors.length === 0) {
    ctx.state = ctx.state ?? {
      tag: info.tag,
      version: info.version,
      channel: info.channel,
      steps: {},
    };
    ctx.state.repo = repo;
    ctx.state.commit = commit;
    saveState(outDir, ctx.state);
  }
  return checks.errors.length === 0;
}

async function runSteps(ctx, steps) {
  for (let index = 0; index < steps.length; index += 1) {
    // One container builds Linux and Windows together when both are due, saving an npm ci.
    if (steps[index] === "linux" && steps[index + 1] === "windows") {
      console.log(`\n=== linux + windows${ctx.dryRun ? " (dry run)" : ""}`);
      await runDockerSteps(ctx, ["linux", "windows"]);
      index += 1;
    } else {
      await runStep(ctx, steps[index]);
    }
  }
  if (!ctx.dryRun && pendingSteps(ctx.state).length === 0) {
    const out = ctx.outDir;
    console.log(
      `\nBuild complete. Upload the files in ${path.join(out, "upload.txt")}; notes: ${path.join(out, "release-notes.md")}`,
    );
  }
}

const COMMANDS = new Set(["run", "status", "check-draft", "restore-natives", ...STEPS]);

export async function main(argv, deps) {
  const options = parseArgs(argv);
  if (!COMMANDS.has(options.command) || !options.tag) {
    console.error(USAGE);
    return 2;
  }
  const repo = path.resolve(options.repo ?? DEFAULT_REPO);
  const info = releaseInfo(options.tag);
  const outDir = path.resolve(options.out ?? path.join(repo, ".dev/desktop-release", info.tag));
  deps = deps ?? defaultDeps(repo);
  const state = loadState(outDir);
  const ctx = { repo, outDir, info, env: deps.env, dryRun: options.dryRun, state };

  if (options.command === "status") {
    printStatus(ctx);
    return 0;
  }
  if (options.command === "restore-natives") {
    if (!restoreNatives({ workDir: swapDir(ctx) })) console.log("No swapped natives to restore.");
    return 0;
  }
  if (options.command === "check-draft") {
    checkDraft(ctx);
    return 0;
  }
  if (state && state.tag !== info.tag) {
    throw new Error(`${outDir} holds ${state.tag}, not ${info.tag}. Pass another --out.`);
  }
  const steps = selectSteps(options, ctx);
  if (steps.length === 0) {
    if (options.command === "run")
      console.log(`Every step is done. Files to upload: ${path.join(outDir, "upload.txt")}`);
    return 0;
  }
  const ready = startRun(ctx, steps, deps);
  if (!ready && !ctx.dryRun) return 1;
  await runSteps(ctx, steps);
  return ready ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
