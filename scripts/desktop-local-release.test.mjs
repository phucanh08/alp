import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
  checkCollectedFiles,
  compareReleaseAssets,
  expectedReleaseFiles,
  main,
  pendingSteps,
  preflightChecks,
  releaseInfo,
  requiredDiskGb,
  stepCommands,
} from "./desktop-local-release.mjs";
import {
  NATIVE_SWAPS,
  checkUnpackedNatives,
  classifyBinary,
  describeWithFile,
  hasPendingSwap,
  restoreNatives,
  swapNatives,
  withSwappedNatives,
} from "./desktop-local-release/natives.mjs";

const directories = [];
afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "desktop-local-release-") {
  const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function write(file, content = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

// `file -b` output from the 0.23.0-beta.1 installers (macOS host).
const FILE = {
  machoArm64: "Mach-O 64-bit bundle arm64",
  machoX64: "Mach-O 64-bit bundle x86_64",
  machoExecArm64: "Mach-O 64-bit executable arm64",
  machoExecX64: "Mach-O 64-bit executable x86_64",
  universal:
    "Mach-O universal binary with 2 architectures: [x86_64:Mach-O 64-bit bundle x86_64] [arm64]",
  elfX64:
    "ELF 64-bit LSB shared object, x86-64, version 1 (SYSV), dynamically linked, BuildID[sha1]=567d4f8a, stripped",
  elfExecX64: "ELF 64-bit LSB executable, x86-64, version 1 (SYSV), statically linked, stripped",
  peX64: "PE32+ executable (DLL) (console) x86-64, for MS Windows",
  peArm64: "PE32+ executable (DLL) (GUI) Aarch64, for MS Windows",
  peExecX64: "PE32+ executable (console) x86-64, for MS Windows",
  peExecArm64: "PE32+ executable (console) Aarch64, for MS Windows",
};

const MAGIC = {
  macho: Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  elf: Buffer.from([0x7f, 0x45, 0x4c, 0x46]),
  pe: Buffer.from("MZ"),
};

/** Writes binaries with the right magic and returns a fake `file -b` for them. */
function unpackedFixture(entries) {
  const dir = path.join(tempDir(), "app.asar.unpacked");
  const descriptions = new Map();
  for (const [relative, description] of Object.entries(entries)) {
    const file = path.join(dir, relative);
    const format = classifyBinary(description).format;
    write(file, Buffer.concat([MAGIC[format], Buffer.alloc(60)]));
    descriptions.set(file, description);
  }
  write(path.join(dir, "dist/daemon/node-entrypoint-runner.js"), "module.exports = {};\n");
  return { dir, describe: (file) => descriptions.get(file) };
}

function macUnpacked(arch, overrides = {}) {
  const file = arch === "arm64" ? FILE.machoArm64 : FILE.machoX64;
  const exec = arch === "arm64" ? FILE.machoExecArm64 : FILE.machoExecX64;
  return {
    [`node_modules/sherpa-onnx-darwin-${arch}/sherpa-onnx.node`]: file,
    [`node_modules/sherpa-onnx-darwin-${arch}/libonnxruntime.dylib`]: file,
    [`node_modules/@msgpackr-extract/msgpackr-extract-darwin-${arch}/node.napi.glibc.node`]: file,
    [`node_modules/@esbuild/darwin-${arch}/bin/esbuild`]: exec,
    "node_modules/esbuild/bin/esbuild": exec,
    [`node_modules/node-pty/prebuilds/darwin-${arch}/pty.node`]: file,
    [`node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`]: exec,
    ...overrides,
  };
}

function windowsUnpacked(arch, overrides = {}) {
  const pe = arch === "arm64" ? FILE.peArm64 : FILE.peX64;
  return {
    "node_modules/sherpa-onnx-win-x64/sherpa-onnx.node": FILE.peX64,
    "node_modules/sherpa-onnx-win-x64/onnxruntime.dll": FILE.peX64,
    "node_modules/@msgpackr-extract/msgpackr-extract-win32-x64/node.napi.node": FILE.peX64,
    "node_modules/@esbuild/win32-x64/esbuild.exe": FILE.peExecX64,
    "node_modules/@esbuild/win32-arm64/esbuild.exe": FILE.peExecArm64,
    // Left over from building in the Linux container; esbuild never loads them on Windows.
    "node_modules/@esbuild/linux-x64/bin/esbuild": FILE.elfExecX64,
    "node_modules/esbuild/bin/esbuild": FILE.elfExecX64,
    [`node_modules/node-pty/prebuilds/win32-${arch}/conpty.node`]: pe,
    [`node_modules/node-pty/prebuilds/win32-${arch}/conpty/conpty.dll`]: pe,
    "node_modules/node-pty/third_party/conpty/1.25/win10-x64/conpty.dll": FILE.peX64,
    "node_modules/node-pty/third_party/conpty/1.25/win10-arm64/conpty.dll": FILE.peArm64,
    ...overrides,
  };
}

// The 20 installer names published for desktop-v0.23.0-beta.1.
const PUBLISHED_0_23_0_BETA_1 = [
  "Alp-0.23.0-beta.1-amd64.deb",
  "Alp-0.23.0-beta.1-arm64.dmg",
  "Alp-0.23.0-beta.1-arm64.dmg.blockmap",
  "Alp-0.23.0-beta.1-arm64.zip",
  "Alp-0.23.0-beta.1-arm64.zip.blockmap",
  "Alp-0.23.0-beta.1-x64.dmg",
  "Alp-0.23.0-beta.1-x64.dmg.blockmap",
  "Alp-0.23.0-beta.1-x64.tar.gz",
  "Alp-0.23.0-beta.1-x64.zip",
  "Alp-0.23.0-beta.1-x64.zip.blockmap",
  "Alp-0.23.0-beta.1-x86_64.rpm",
  "Alp-Setup-0.23.0-beta.1-arm64.exe",
  "Alp-Setup-0.23.0-beta.1-arm64.exe.blockmap",
  "Alp-Setup-0.23.0-beta.1-arm64.zip",
  "Alp-Setup-0.23.0-beta.1-x64.exe",
  "Alp-Setup-0.23.0-beta.1-x64.exe.blockmap",
  "Alp-Setup-0.23.0-beta.1-x64.zip",
  "Alp-Setup-0.23.0-beta.1.exe",
  "Alp-Setup-0.23.0-beta.1.exe.blockmap",
  "Alp-x86_64.AppImage",
];

test("a stable tag uses the latest channel and a beta tag the beta channel", () => {
  assert.deepEqual(releaseInfo("desktop-v0.23.0").channel, "latest");
  assert.deepEqual(releaseInfo("desktop-v0.23.0").manifests, {
    "mac-arm64": "latest-mac.yml",
    "mac-x64": "latest-mac.yml",
    linux: "latest-linux.yml",
    windows: "latest.yml",
  });
  assert.equal(releaseInfo("desktop-v0.23.0-beta.2").channel, "beta");
  assert.equal(releaseInfo("desktop-v0.23.0-beta.2").manifests.windows, "beta.yml");
  assert.throws(() => releaseInfo("v0.23.0"), /desktop-vX\.Y\.Z/);
});

test("the expected installers are the 20 files a complete release has", () => {
  const expected = expectedReleaseFiles("0.23.0-beta.1");
  assert.deepEqual(Object.values(expected).flat().sort(), [...PUBLISHED_0_23_0_BETA_1].sort());
  assert.deepEqual(
    Object.fromEntries(Object.entries(expected).map(([target, names]) => [target, names.length])),
    { "mac-arm64": 4, "mac-x64": 4, linux: 4, windows: 8 },
  );
});

function collectedFixture(info) {
  const outDir = tempDir();
  for (const [target, names] of Object.entries(expectedReleaseFiles(info.version))) {
    for (const name of [...names, info.manifests[target]])
      write(path.join(outDir, target, name), name);
  }
  for (const target of ["mac-arm64", "mac-x64", "linux"]) {
    fs.mkdirSync(path.join(outDir, target, "app.asar.unpacked"));
  }
  fs.mkdirSync(path.join(outDir, "windows", "app.asar.unpacked-x64"));
  fs.mkdirSync(path.join(outDir, "windows", "app.asar.unpacked-arm64"));
  write(path.join(outDir, "linux", ".complete"));
  return outDir;
}

test("collected files pass only with every installer, the manifest and nothing else", () => {
  const info = releaseInfo("desktop-v0.23.0");
  const outDir = collectedFixture(info);
  assert.deepEqual(checkCollectedFiles(outDir, info), []);

  fs.rmSync(path.join(outDir, "windows", "Alp-Setup-0.23.0-arm64.exe"));
  fs.rmSync(path.join(outDir, "mac-x64", "latest-mac.yml"));
  write(path.join(outDir, "linux", "builder-debug.yml"));
  assert.deepEqual(checkCollectedFiles(outDir, info), [
    "mac-x64: missing latest-mac.yml",
    "linux: unexpected builder-debug.yml",
    "windows: missing Alp-Setup-0.23.0-arm64.exe",
  ]);
});

test("a beta build named with stable manifests fails the collected-file check", () => {
  const stable = releaseInfo("desktop-v0.23.0-beta.3");
  const outDir = collectedFixture({
    ...stable,
    manifests: releaseInfo("desktop-v0.23.0").manifests,
  });
  const errors = checkCollectedFiles(outDir, stable);
  assert.ok(errors.includes("linux: missing beta-linux.yml"), errors.join("\n"));
  assert.ok(errors.includes("linux: unexpected latest-linux.yml"), errors.join("\n"));
});

test("file output is read as format and architectures", () => {
  assert.deepEqual(classifyBinary(FILE.machoArm64), { format: "macho", archs: ["arm64"] });
  assert.deepEqual(classifyBinary(FILE.machoExecX64), { format: "macho", archs: ["x64"] });
  assert.deepEqual(classifyBinary(FILE.universal), { format: "macho", archs: ["x64", "arm64"] });
  assert.deepEqual(classifyBinary(FILE.elfX64), { format: "elf", archs: ["x64"] });
  assert.deepEqual(classifyBinary(FILE.peArm64), { format: "pe", archs: ["arm64"] });
  assert.deepEqual(classifyBinary(FILE.peX64), { format: "pe", archs: ["x64"] });
  assert.equal(classifyBinary("ASCII text"), null);
});

test("the real file command classifies an ELF x86-64 header", () => {
  const file = path.join(tempDir(), "esbuild");
  const header = Buffer.alloc(64);
  MAGIC.elf.copy(header, 0);
  header[4] = 2; // 64-bit
  header[5] = 1; // little endian
  header[6] = 1; // version
  header.writeUInt16LE(2, 16); // executable
  header.writeUInt16LE(0x3e, 18); // x86-64
  header.writeUInt32LE(1, 20);
  fs.writeFileSync(file, header);
  assert.deepEqual(classifyBinary(describeWithFile(file)), { format: "elf", archs: ["x64"] });
});

test("macOS x64 natives pass when every binary is x86_64", () => {
  const { dir, describe } = unpackedFixture(macUnpacked("x64"));
  const result = checkUnpackedNatives(dir, "mac-x64", { describe });
  assert.deepEqual(result.errors, []);
  assert.equal(result.binaries.length, 7);
});

test("an arm64 native left in the macOS x64 app fails the check", () => {
  const { dir, describe } = unpackedFixture(
    macUnpacked("x64", {
      "node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node": FILE.machoArm64,
    }),
  );
  const { errors } = checkUnpackedNatives(dir, "mac-x64", { describe });
  assert.deepEqual(errors, [
    "node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node: macho arm64, expected macho x64",
  ]);
});

test("a swap that never happened (arm64 natives in the x64 app) fails on every required native", () => {
  const { dir, describe } = unpackedFixture(macUnpacked("arm64"));
  const { errors } = checkUnpackedNatives(dir, "mac-x64", { describe });
  for (const required of [
    "node_modules/sherpa-onnx-darwin-x64: no macho x64 native shipped",
    "node_modules/@msgpackr-extract/msgpackr-extract-darwin-x64: no macho x64 native shipped",
    "node_modules/@esbuild/darwin-x64: no macho x64 native shipped",
    "node_modules/node-pty/prebuilds/darwin-x64: no macho x64 native shipped",
  ]) {
    assert.ok(errors.includes(required), `${required}\n---\n${errors.join("\n")}`);
  }
});

test("a missing native the app loads fails the check", () => {
  const entries = macUnpacked("arm64");
  delete entries["node_modules/@esbuild/darwin-arm64/bin/esbuild"];
  const { dir, describe } = unpackedFixture(entries);
  assert.deepEqual(checkUnpackedNatives(dir, "mac-arm64", { describe }).errors, [
    "node_modules/@esbuild/darwin-arm64: no macho arm64 native shipped",
  ]);
});

test("Windows natives allow only the known harmless mismatches", () => {
  for (const arch of ["x64", "arm64"]) {
    const { dir, describe } = unpackedFixture(windowsUnpacked(arch));
    const result = checkUnpackedNatives(dir, `win-${arch}`, { describe });
    assert.deepEqual(result.errors, [], arch);
    assert.ok(result.notes.some((note) => note.startsWith("node_modules/@esbuild/linux-x64/")));
  }
  const arm64 = unpackedFixture(windowsUnpacked("arm64"));
  assert.ok(
    checkUnpackedNatives(arm64.dir, "win-arm64", { describe: arm64.describe }).notes.some((note) =>
      note.startsWith("node_modules/sherpa-onnx-win-x64/sherpa-onnx.node: pe x64"),
    ),
  );

  const linuxLeftover = unpackedFixture(
    windowsUnpacked("x64", { "node_modules/sherpa-onnx-linux-x64/sherpa-onnx.node": FILE.elfX64 }),
  );
  assert.deepEqual(
    checkUnpackedNatives(linuxLeftover.dir, "win-x64", { describe: linuxLeftover.describe }).errors,
    ["node_modules/sherpa-onnx-linux-x64/sherpa-onnx.node: elf x64, expected pe x64"],
  );
  const x64Pty = unpackedFixture(
    windowsUnpacked("arm64", {
      "node_modules/node-pty/prebuilds/win32-arm64/conpty.node": FILE.peX64,
      "node_modules/node-pty/prebuilds/win32-arm64/conpty/conpty.dll": FILE.peX64,
    }),
  );
  assert.ok(
    checkUnpackedNatives(x64Pty.dir, "win-arm64", { describe: x64Pty.describe }).errors.includes(
      "node_modules/node-pty/prebuilds/win32-arm64: no pe arm64 native shipped",
    ),
  );
});

test("a missing app.asar.unpacked fails the check", () => {
  const missing = path.join(tempDir(), "app.asar.unpacked");
  assert.deepEqual(checkUnpackedNatives(missing, "linux-x64").errors, [
    `${missing} does not exist`,
  ]);
});

// ---------------------------------------------------------------------------------------------
// Native swap

function packageTarball(root, name, files) {
  const staging = fs.mkdtempSync(path.join(root, "pkg-"));
  for (const [relative, content] of Object.entries(files)) {
    write(path.join(staging, "package", relative), content);
  }
  const tarball = path.join(root, `${name.replaceAll("/", "-")}.tgz`);
  execFileSync("tar", ["-czf", tarball, "-C", staging, "package"]);
  fs.rmSync(staging, { recursive: true });
  const integrity = `sha512-${createHash("sha512").update(fs.readFileSync(tarball)).digest("base64")}`;
  return { tarball, integrity };
}

function swapFixture({ corrupt = false } = {}) {
  const root = tempDir();
  const repo = path.join(root, "repo");
  const packs = path.join(root, "packs");
  fs.mkdirSync(packs, { recursive: true });
  write(path.join(repo, "node_modules/native-darwin-arm64/native.node"), "arm64 build");
  write(path.join(repo, "node_modules/native-darwin-arm64/package.json"), "{}");
  const x64 = packageTarball(packs, "native-darwin-x64", {
    "native.node": "x64 build",
    "package.json": "{}",
  });
  const extra = packageTarball(packs, "@scope/extra-x64", { "extra.node": "x64 extra" });
  const lock = {
    packages: {
      "node_modules/native-darwin-x64": { version: "1.0.0", integrity: x64.integrity },
      "node_modules/@scope/extra-x64": {
        version: "2.0.0",
        integrity: corrupt ? x64.integrity : extra.integrity,
      },
    },
  };
  write(path.join(repo, "package-lock.json"), JSON.stringify(lock));
  const tarballs = { "native-darwin-x64": x64.tarball, "@scope/extra-x64": extra.tarball };
  const pack = ({ name, destination }) => {
    const copy = path.join(destination, path.basename(tarballs[name]));
    fs.copyFileSync(tarballs[name], copy);
    return copy;
  };
  const pairs = [
    { add: "node_modules/native-darwin-x64", remove: "node_modules/native-darwin-arm64" },
    { add: "node_modules/@scope/extra-x64", remove: null },
  ];
  return { repo, workDir: path.join(root, "swap"), pack, pairs };
}

function tree(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return `${path.relative(dir, file)}=${fs.readFileSync(file, "utf8").slice(0, 40)}`;
    })
    .sort();
}

const quiet = () => {};

test("swapping natives puts the target packages in and restoring puts the host ones back", () => {
  const fixture = swapFixture();
  const before = tree(fixture.repo);
  swapNatives({ ...fixture, log: quiet });
  assert.equal(
    fs.readFileSync(path.join(fixture.repo, "node_modules/native-darwin-x64/native.node"), "utf8"),
    "x64 build",
  );
  assert.equal(fs.existsSync(path.join(fixture.repo, "node_modules/native-darwin-arm64")), false);
  assert.ok(fs.existsSync(path.join(fixture.repo, "node_modules/@scope/extra-x64/extra.node")));
  assert.equal(hasPendingSwap(fixture.workDir), true);

  assert.equal(restoreNatives({ workDir: fixture.workDir, log: quiet }), true);
  assert.deepEqual(tree(fixture.repo), before);
  assert.equal(hasPendingSwap(fixture.workDir), false);
  assert.equal(restoreNatives({ workDir: fixture.workDir, log: quiet }), false);
});

test("a package whose tarball does not match the lockfile integrity is refused", () => {
  const fixture = swapFixture({ corrupt: true });
  const before = tree(fixture.repo);
  assert.throws(
    () => swapNatives({ ...fixture, log: quiet }),
    /@scope\/extra-x64@2\.0\.0: integrity/,
  );
  // The first pair was already swapped; restoring undoes it.
  restoreNatives({ workDir: fixture.workDir, log: quiet });
  assert.deepEqual(tree(fixture.repo), before);
});

test("natives are restored when the build fails", async () => {
  const fixture = swapFixture();
  const before = tree(fixture.repo);
  let sawX64 = false;
  await assert.rejects(
    withSwappedNatives({ ...fixture, log: quiet }, async () => {
      sawX64 = fs.existsSync(path.join(fixture.repo, "node_modules/native-darwin-x64/native.node"));
      throw new Error("electron-builder exited with 1");
    }),
    /electron-builder exited with 1/,
  );
  assert.equal(sawX64, true);
  assert.deepEqual(tree(fixture.repo), before);
  assert.equal(hasPendingSwap(fixture.workDir), false);
});

test("natives are restored when the swap itself fails halfway", async () => {
  const fixture = swapFixture({ corrupt: true });
  const before = tree(fixture.repo);
  let built = false;
  await assert.rejects(
    withSwappedNatives({ ...fixture, log: quiet }, async () => {
      built = true;
    }),
    /integrity/,
  );
  assert.equal(built, false);
  assert.deepEqual(tree(fixture.repo), before);
});

test("a swap left behind by a killed build blocks a new swap until it is restored", () => {
  const fixture = swapFixture();
  const before = tree(fixture.repo);
  swapNatives({ ...fixture, log: quiet });
  assert.throws(() => swapNatives({ ...fixture, log: quiet }), /never restored/);
  restoreNatives({ workDir: fixture.workDir, log: quiet });
  assert.deepEqual(tree(fixture.repo), before);
});

test("the swap lists cover the natives the cross builds need", () => {
  assert.deepEqual(
    NATIVE_SWAPS["mac-x64"].map(({ add }) => add),
    [
      "node_modules/sherpa-onnx-darwin-x64",
      "node_modules/@msgpackr-extract/msgpackr-extract-darwin-x64",
      "packages/server/node_modules/@esbuild/darwin-x64",
    ],
  );
  assert.deepEqual(
    NATIVE_SWAPS.windows.map(({ add }) => add),
    [
      "node_modules/sherpa-onnx-win-x64",
      "node_modules/@msgpackr-extract/msgpackr-extract-win32-x64",
      "packages/server/node_modules/@esbuild/win32-x64",
      "packages/server/node_modules/@esbuild/win32-arm64",
    ],
  );
  const lock = JSON.parse(
    fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
  );
  for (const { add } of [...NATIVE_SWAPS["mac-x64"], ...NATIVE_SWAPS.windows]) {
    assert.ok(lock.packages[add]?.integrity, `${add} is pinned in package-lock.json`);
  }
});

// ---------------------------------------------------------------------------------------------
// Preflight

const TAG = "desktop-v1.2.3";

function releaseRepo({ version = "1.2.3", branch = `release/${TAG}` } = {}) {
  const repo = tempDir("desktop-local-release-repo-");
  execFileSync("git", ["init", "-q", "-b", branch, repo]);
  git(repo, ["config", "user.name", "Test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  write(path.join(repo, "package.json"), JSON.stringify({ version }));
  write(path.join(repo, "packages/desktop/package.json"), JSON.stringify({ version }));
  write(
    path.join(repo, "CHANGELOG.md"),
    `# Changelog\n\n## ${version} - 2026-12-24\n\n- A change.\n`,
  );
  const packages = Object.fromEntries(
    [...NATIVE_SWAPS["mac-x64"], ...NATIVE_SWAPS.windows].map(({ add }) => [
      add,
      { version: "1.0.0", integrity: "sha512-x" },
    ]),
  );
  write(path.join(repo, "package-lock.json"), JSON.stringify({ packages }));
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "release"]);
  return repo;
}

function fakeDeps(repo, overrides = {}) {
  return {
    git: (args) => git(repo, args),
    docker: () => "29.0.0",
    freeBytes: () => 60 * 1024 ** 3,
    hasCommand: () => true,
    env: {},
    platform: "darwin",
    arch: "arm64",
    ...overrides,
  };
}

function preflight(repo, { steps = [...pendingSteps(null)], deps, builtBefore, tag = TAG } = {}) {
  return preflightChecks({
    repo,
    outDir: path.join(repo, ".dev/desktop-release", tag),
    info: releaseInfo(tag),
    steps,
    deps: deps ?? fakeDeps(repo),
    builtBefore,
  });
}

test("preflight passes on a clean release branch with Docker, disk and Xcode", () => {
  const repo = releaseRepo();
  const result = preflight(repo);
  assert.deepEqual(result.errors, []);
  assert.equal(result.facts.commit, git(repo, ["rev-parse", "HEAD"]));
  assert.ok(result.warnings.some((warning) => warning.includes("ad-hoc signed")));
});

test("preflight stops on uncommitted changes, and only warns once a build has used the tree", () => {
  const repo = releaseRepo();
  write(path.join(repo, "CHANGELOG.md"), "edited\n");
  write(path.join(repo, "stray.txt"), "new\n");
  const { errors } = preflight(repo, { steps: ["mac-arm64"] });
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /uncommitted changes[\s\S]*M CHANGELOG\.md[\s\S]*\?\? stray\.txt/);
  assert.match(
    preflight(repo).errors.join("\n"),
    /CHANGELOG\.md cannot be read: No release headings/,
  );

  const later = preflight(repo, { steps: ["mac-x64"], builtBefore: true });
  assert.deepEqual(later.errors, []);
  assert.ok(later.warnings.some((warning) => warning.includes("uncommitted changes")));
});

test("preflight stops when HEAD is not the release commit", () => {
  const onMain = releaseRepo({ branch: "main" });
  assert.match(
    preflight(onMain).errors.join("\n"),
    /expected branch release\/desktop-v1\.2\.3 or tag desktop-v1\.2\.3 at HEAD, found branch main/,
  );

  // A tag at HEAD is the release commit, whatever the branch.
  git(onMain, ["tag", TAG]);
  assert.deepEqual(preflight(onMain).errors, []);

  const moved = releaseRepo();
  git(moved, ["tag", TAG]);
  git(moved, ["commit", "-q", "--allow-empty", "-m", "after the tag"]);
  assert.match(
    preflight(moved).errors.join("\n"),
    /Tag desktop-v1\.2\.3 points to \w+, but HEAD is \w+/,
  );
});

test("preflight stops when the version does not match the tag", () => {
  const repo = releaseRepo({ version: "1.2.2" });
  const { errors } = preflight(repo);
  assert.ok(
    errors.includes("package.json has version 1.2.2, but desktop-v1.2.3 needs 1.2.3."),
    errors.join("\n"),
  );
  assert.ok(
    errors.includes(
      "packages/desktop/package.json has version 1.2.2, but desktop-v1.2.3 needs 1.2.3.",
    ),
  );
  assert.ok(errors.includes("CHANGELOG.md has no entry for 1.2.3."));
});

test("preflight stops when Docker is not running", () => {
  const repo = releaseRepo();
  const deps = fakeDeps(repo, {
    docker: () => {
      const error = new Error("exit 1");
      error.stderr = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n";
      throw error;
    },
  });
  assert.deepEqual(preflight(repo, { deps }).errors, [
    "Docker is not running (docker info: Cannot connect to the Docker daemon at unix:///var/run/docker.sock.). Start Docker Desktop.",
  ]);
  // macOS-only steps do not need Docker.
  assert.deepEqual(preflight(repo, { deps, steps: ["mac-x64"] }).errors, []);
});

test("preflight stops when free disk is below what the remaining steps need, and says what it found", () => {
  const repo = releaseRepo();
  assert.equal(requiredDiskGb(pendingSteps(null)), 20);
  const deps = fakeDeps(repo, { freeBytes: () => 10.4 * 1024 ** 3 });
  assert.deepEqual(preflight(repo, { deps }).errors, [
    "Free disk is 10.4 GB; the steps mac-arm64, mac-x64, linux, windows need about 20 GB. " +
      "Free space yourself (see docs/release.md#disk-space) and rerun. This script deletes nothing to make room.",
  ]);
  // Resuming with only the Windows build left needs less.
  assert.deepEqual(preflight(repo, { deps, steps: ["windows", "verify"] }).errors, []);
  const missingImage = fakeDeps(repo, {
    freeBytes: () => 8 * 1024 ** 3,
    docker: (args) => {
      if (args[0] === "image") throw new Error("No such image");
      return "29.0.0";
    },
  });
  assert.match(
    preflight(repo, { deps: missingImage, steps: ["windows"] }).errors[0],
    /need about 9 GB/,
  );
});

test("preflight stops on a host that cannot build macOS or lacks actool", () => {
  const repo = releaseRepo();
  assert.match(
    preflight(repo, { deps: fakeDeps(repo, { platform: "linux", arch: "x64" }) }).errors[0],
    /need an Apple silicon Mac; this is linux x64/,
  );
  assert.match(
    preflight(repo, { deps: fakeDeps(repo, { hasCommand: () => false }) }).errors[0],
    /cannot find actool/,
  );
  const signed = preflight(repo, { deps: fakeDeps(repo, { env: { CSC_LINK: "cert.p12" } }) });
  assert.equal(
    signed.warnings.some((warning) => warning.includes("ad-hoc")),
    false,
  );
});

test("preflight stops when a native the cross builds swap in is not pinned in the lockfile", () => {
  const repo = releaseRepo();
  const lockPath = path.join(repo, "package-lock.json");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  delete lock.packages["node_modules/sherpa-onnx-win-x64"];
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  git(repo, ["commit", "-q", "-am", "drop sherpa win"]);
  assert.deepEqual(preflight(repo).errors, [
    "windows: package-lock.json has no version and integrity for node_modules/sherpa-onnx-win-x64",
  ]);
});

// ---------------------------------------------------------------------------------------------
// Commands, state and publishing checks

test("every build passes the channel, and macOS builds without a certificate are ad-hoc signed", () => {
  const ctx = (tag, env = {}) => ({
    repo: "/repo",
    outDir: "/out",
    info: releaseInfo(tag),
    env,
    state: { commit: "abc" },
  });
  const [arm64] = stepCommands("mac-arm64", ctx("desktop-v0.23.0"));
  assert.deepEqual(arm64.args, [
    "run",
    "build:desktop",
    "--",
    "--publish",
    "never",
    "--mac",
    "--arm64",
    "-c.publish.channel=latest",
    "-c.directories.output=release/mac-arm64",
    "-c.mac.identity=-",
    "-c.mac.hardenedRuntime=false",
    "-c.mac.notarize=false",
  ]);
  const [, x64] = stepCommands("mac-x64", ctx("desktop-v0.23.0-beta.2", { CSC_LINK: "cert" }));
  assert.equal(x64.cwd, "/repo/packages/desktop");
  assert.equal(x64.swap, "mac-x64");
  assert.ok(x64.args.includes("-c.publish.channel=beta"));
  assert.ok(x64.args.includes("--x64"));
  assert.equal(x64.args.includes("-c.mac.identity=-"), false);

  const [docker] = stepCommands("windows", ctx("desktop-v0.23.0"));
  assert.equal(docker.cmd, "docker");
  assert.deepEqual(docker.args.slice(-4), ["bash", "/tools/docker-build.sh", "latest", "windows"]);
  assert.ok(docker.args.includes("--platform") && docker.args.includes("linux/amd64"));
  assert.ok(docker.args.includes("/out/docker-src:/src:ro"));
  assert.ok(docker.args.includes("/out/windows:/out/windows"));
});

test("GitHub digests must equal the local sha256 for exactly the built files", () => {
  const local = new Map([
    ["Alp-x86_64.AppImage", "aa"],
    ["latest.yml", "bb"],
  ]);
  assert.deepEqual(
    compareReleaseAssets(
      [
        { name: "Alp-x86_64.AppImage", digest: "sha256:aa" },
        { name: "latest.yml", digest: "sha256:bb" },
      ],
      local,
    ),
    [],
  );
  assert.deepEqual(
    compareReleaseAssets(
      [
        { name: "Alp-x86_64.AppImage", digest: "sha256:ff" },
        { name: "Alp-Setup.exe", digest: "sha256:cc" },
      ],
      local,
    ),
    [
      "Alp-x86_64.AppImage: GitHub sha256:ff, local sha256:aa",
      "latest.yml is not on the release",
      "Alp-Setup.exe is on the release but was not built locally",
    ],
  );
});

async function captureOutput(fn) {
  const lines = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...args) => lines.push(args.join(" "));
  try {
    return { result: await fn(), output: lines.join("\n") };
  } finally {
    Object.assign(console, original);
  }
}

test("a dry run prints every pending step and records nothing", async () => {
  const repo = releaseRepo();
  const outDir = path.join(tempDir(), "out");
  const { result, output } = await captureOutput(() =>
    main(["run", "--tag", TAG, "--repo", repo, "--out", outDir, "--dry-run"], fakeDeps(repo)),
  );
  assert.equal(result, 0, output);
  assert.match(
    output,
    /npm run build:desktop -- --publish never --mac --arm64 -c\.publish\.channel=latest/,
  );
  assert.match(output, /swap natives for mac-x64, restored afterwards/);
  assert.match(
    output,
    /electron-builder --config electron-builder\.yml --publish never --mac --x64/,
  );
  assert.match(output, /=== linux \+ windows/);
  assert.match(output, /docker-build\.sh latest linux windows/);
  assert.equal(fs.existsSync(outDir), false);
});

test("a step refuses to run before the steps it depends on", async () => {
  const repo = releaseRepo();
  const outDir = path.join(tempDir(), "out");
  await assert.rejects(
    main(["mac-x64", "--tag", TAG, "--repo", repo, "--out", outDir], fakeDeps(repo)),
    /Run mac-arm64 before mac-x64\./,
  );
});

test("a run stops after preflight errors and continues from the recorded state", async () => {
  const repo = releaseRepo();
  const outDir = path.join(tempDir(), "out");
  const low = fakeDeps(repo, { freeBytes: () => 1024 ** 3 });
  const blocked = await captureOutput(() =>
    main(["run", "--tag", TAG, "--repo", repo, "--out", outDir], low),
  );
  assert.equal(blocked.result, 1);
  assert.match(blocked.output, /Free disk is 1\.0 GB/);
  assert.equal(fs.existsSync(path.join(outDir, "state.json")), false);

  const done = await captureOutput(() =>
    main(["preflight", "--tag", TAG, "--repo", repo, "--out", outDir], fakeDeps(repo)),
  );
  assert.equal(done.result, 0, done.output);
  const state = JSON.parse(fs.readFileSync(path.join(outDir, "state.json"), "utf8"));
  assert.equal(state.commit, git(repo, ["rev-parse", "HEAD"]));
  assert.deepEqual(pendingSteps(state), [
    "mac-arm64",
    "mac-x64",
    "linux",
    "windows",
    "verify",
    "manifests",
    "notes",
  ]);

  git(repo, ["commit", "-q", "--allow-empty", "-m", "moved on"]);
  const moved = await captureOutput(() =>
    main(["notes", "--tag", TAG, "--repo", repo, "--out", outDir], fakeDeps(repo)),
  );
  assert.equal(moved.result, 1);
  assert.match(moved.output, /was built from \w+, but HEAD is \w+/);
});
