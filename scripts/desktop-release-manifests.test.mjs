import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dump, load } from "js-yaml";
import { afterEach, test } from "vitest";
import {
  assembleDesktopReleaseManifests,
  manifestNamesForVersion,
  validateManifestAssets,
  versionFromDesktopTag,
} from "./desktop-release-manifests.mjs";

const scriptPath = fileURLToPath(new URL("./desktop-release-manifests.mjs", import.meta.url));
const directories = [];

afterEach(() => {
  for (const dir of directories.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A release folder the way local builds leave it: installers plus one manifest per build. */
function buildRelease(version, { omit = [] } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "alp-desktop-release-manifests-"));
  directories.push(root);
  const assets = path.join(root, "assets");
  mkdirSync(assets);
  const names = manifestNamesForVersion(version);

  const writeInstaller = (name) => {
    const bytes = Buffer.from(`installer ${name}`);
    writeFileSync(path.join(assets, name), bytes);
    return {
      url: name,
      sha512: createHash("sha512").update(bytes).digest("base64"),
      size: bytes.length,
    };
  };
  const writeManifest = (file, installerNames) => {
    const files = installerNames.map(writeInstaller);
    const manifestPath = path.join(root, file);
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(
      manifestPath,
      dump({
        version,
        files,
        path: files[0].url,
        sha512: files[0].sha512,
        releaseDate: "2026-12-22T07:00:00.000Z",
      }),
    );
    return manifestPath;
  };

  return {
    root,
    assets,
    names,
    macArm64: writeManifest(`arm64/${names.mac}`, [
      `Alp-${version}-arm64.zip`,
      `Alp-${version}-arm64.dmg`,
    ]),
    macX64: writeManifest(`x64/${names.mac}`, [`Alp-${version}-x64.zip`, `Alp-${version}-x64.dmg`]),
    linux: omit.includes("linux")
      ? path.join(root, "missing", names.linux)
      : writeManifest(`linux/${names.linux}`, ["Alp-x86_64.AppImage"]),
    windows: writeManifest(`windows/${names.windows}`, [
      `Alp-Setup-${version}-x64.exe`,
      `Alp-Setup-${version}-arm64.exe`,
    ]),
  };
}

function assemble(release, tag, overrides = {}) {
  return assembleDesktopReleaseManifests({
    tag,
    macArm64: release.macArm64,
    macX64: release.macX64,
    linux: release.linux,
    windows: release.windows,
    outDir: path.join(release.root, "out"),
    assetDirs: [release.assets],
    ...overrides,
  });
}

test("names the manifests after the channel of the tag", () => {
  assert.equal(versionFromDesktopTag("desktop-v0.23.0-beta.1"), "0.23.0-beta.1");
  assert.deepEqual(manifestNamesForVersion("0.23.0-beta.1"), {
    channel: "beta",
    mac: "beta-mac.yml",
    linux: "beta-linux.yml",
    windows: "beta.yml",
  });
  assert.deepEqual(manifestNamesForVersion("0.20.3"), {
    channel: "latest",
    mac: "latest-mac.yml",
    linux: "latest-linux.yml",
    windows: "latest.yml",
  });
  for (const tag of ["v0.23.0", "desktop-v0.23", "desktop-v0.23.0-nightly.1", "android-v0.23.0"]) {
    assert.throws(() => versionFromDesktopTag(tag), /Expected a desktop-v/);
  }
});

test("merges both macOS builds and writes the three manifests of a beta", () => {
  const release = buildRelease("0.23.0-beta.1");
  const outputs = assemble(release, "desktop-v0.23.0-beta.1");

  assert.deepEqual(outputs.map((file) => path.basename(file)).sort(), [
    "beta-linux.yml",
    "beta-mac.yml",
    "beta.yml",
  ]);
  const mac = load(readFileSync(path.join(release.root, "out", "beta-mac.yml"), "utf8"));
  assert.deepEqual(mac.files.map((file) => file.url).sort(), [
    "Alp-0.23.0-beta.1-arm64.dmg",
    "Alp-0.23.0-beta.1-arm64.zip",
    "Alp-0.23.0-beta.1-x64.dmg",
    "Alp-0.23.0-beta.1-x64.zip",
  ]);
  assert.equal(mac.version, "0.23.0-beta.1");
  assert.equal(mac.minimumSystemVersion, "22.0.0");
});

test("writes latest*.yml for a stable tag", () => {
  const release = buildRelease("0.24.0");
  const outputs = assemble(release, "desktop-v0.24.0");

  assert.deepEqual(outputs.map((file) => path.basename(file)).sort(), [
    "latest-linux.yml",
    "latest-mac.yml",
    "latest.yml",
  ]);
});

test("refuses a manifest named for the other channel", () => {
  const release = buildRelease("0.23.0-beta.1");
  assert.throws(
    () => assemble(release, "desktop-v0.23.0"),
    /manifest is named beta-mac\.yml, expected latest-mac\.yml/,
  );
});

test("refuses a missing manifest", () => {
  const release = buildRelease("0.23.0-beta.1", { omit: ["linux"] });
  assert.throws(() => assemble(release, "desktop-v0.23.0-beta.1"), /Missing linux manifest/);
  assert.throws(
    () => assemble(buildRelease("0.23.0-beta.1"), "desktop-v0.23.0-beta.1", { macX64: undefined }),
    /Missing macX64 manifest/,
  );
});

test("refuses a manifest for another version than the tag", () => {
  const release = buildRelease("0.23.0-beta.1");
  assert.throws(
    () => assemble(release, "desktop-v0.23.0-beta.2"),
    /version=0\.23\.0-beta\.1, expected 0\.23\.0-beta\.2/,
  );
});

test("refuses a manifest whose installer is missing, changed or resized", () => {
  const release = buildRelease("0.23.0-beta.1");
  const installer = path.join(release.assets, "Alp-0.23.0-beta.1-x64.zip");

  writeFileSync(installer, "installer Alp-0.23.0-beta.1-x64.zip");
  assemble(release, "desktop-v0.23.0-beta.1");

  writeFileSync(installer, "installer Alp-0.23.0-beta.1-x64.ZIP");
  assert.throws(
    () => assemble(release, "desktop-v0.23.0-beta.1"),
    /Alp-0\.23\.0-beta\.1-x64\.zip sha512 differs/,
  );

  writeFileSync(installer, "short");
  assert.throws(() => assemble(release, "desktop-v0.23.0-beta.1"), /size differs/);

  rmSync(installer);
  assert.throws(
    () => assemble(release, "desktop-v0.23.0-beta.1"),
    /Alp-0\.23\.0-beta\.1-x64\.zip is not in/,
  );
});

test("refuses a macOS input that is the other architecture", () => {
  const release = buildRelease("0.23.0-beta.1");
  assert.throws(
    () => assemble(release, "desktop-v0.23.0-beta.1", { macX64: release.macArm64 }),
    /macX64 manifest .* not x64 builds/,
  );
});

test("refuses an input left over from another version before it is merged", () => {
  const release = buildRelease("0.23.0-beta.1");
  const stale = buildRelease("0.23.0-beta.0");
  assert.throws(
    () => assemble(release, "desktop-v0.23.0-beta.1", { macX64: stale.macX64 }),
    /version=0\.23\.0-beta\.0, expected 0\.23\.0-beta\.1/,
  );
});

test("checks one build's manifest on its own, before the macOS builds are merged", () => {
  const release = buildRelease("0.23.0-beta.1");
  // A single build lists one architecture only. Only the merged manifest needs both.
  validateManifestAssets(release.macArm64, {
    version: "0.23.0-beta.1",
    assetDirs: [release.assets],
  });
  assert.throws(
    () =>
      validateManifestAssets(release.macArm64, {
        version: "0.23.0-beta.1",
        assetDirs: [release.assets],
        requireMacArchs: true,
      }),
    /no x64 zip/,
  );
});

test("checks a published release by asset name and size", () => {
  const release = buildRelease("0.23.0-beta.1");
  const [mac] = assemble(release, "desktop-v0.23.0-beta.1");
  const manifest = load(readFileSync(mac, "utf8"));
  const assets = new Map(manifest.files.map((file) => [file.url, file.size]));

  assert.deepEqual(validateManifestAssets(mac, { version: "0.23.0-beta.1", assets }).length, 4);

  assets.delete("Alp-0.23.0-beta.1-x64.zip");
  assert.throws(
    () => validateManifestAssets(mac, { version: "0.23.0-beta.1", assets }),
    /Alp-0\.23\.0-beta\.1-x64\.zip is not an asset of the release/,
  );

  assets.set("Alp-0.23.0-beta.1-x64.zip", 1);
  assert.throws(
    () => validateManifestAssets(mac, { version: "0.23.0-beta.1", assets }),
    /bytes in the release/,
  );
});

test("assembles and verifies through the CLI", () => {
  const release = buildRelease("0.23.0-beta.1");
  const out = path.join(release.root, "cli-out");
  const assembled = spawnSync(
    process.execPath,
    [
      scriptPath,
      "assemble",
      "--tag",
      "desktop-v0.23.0-beta.1",
      "--out",
      out,
      "--mac-arm64",
      release.macArm64,
      "--mac-x64",
      release.macX64,
      "--linux",
      release.linux,
      "--windows",
      release.windows,
      "--assets",
      release.assets,
    ],
    { encoding: "utf8" },
  );
  assert.equal(assembled.status, 0, assembled.stderr);

  const verified = spawnSync(
    process.execPath,
    [
      scriptPath,
      "verify",
      "--version",
      "0.23.0-beta.1",
      "--assets",
      release.assets,
      path.join(out, "beta-mac.yml"),
      path.join(out, "beta-linux.yml"),
      path.join(out, "beta.yml"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(verified.status, 0, verified.stderr);

  writeFileSync(path.join(release.assets, "Alp-x86_64.AppImage"), "tampered");
  const failed = spawnSync(
    process.execPath,
    [
      scriptPath,
      "verify",
      "--version",
      "0.23.0-beta.1",
      "--assets",
      release.assets,
      path.join(out, "beta-linux.yml"),
    ],
    { encoding: "utf8" },
  );
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /size differs|sha512 differs/);
});
