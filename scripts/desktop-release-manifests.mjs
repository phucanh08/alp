import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { load } from "js-yaml";
import { isMainModule } from "./is-main-module.mjs";
import { mergeMacManifest } from "./merge-mac-manifest.mjs";

// Alp Desktop releases are tagged desktop-vX.Y.Z (Stable) and desktop-vX.Y.Z-beta.N (Beta).
// electron-builder names the update manifests after the version: X.Y.Z-beta.N writes beta*.yml and
// X.Y.Z writes latest*.yml. The app reads that name, so a release with the wrong ones is invisible.
const DESKTOP_TAG = /^desktop-v(\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?)$/;

export function versionFromDesktopTag(tag) {
  const version = DESKTOP_TAG.exec(tag)?.[1];
  if (!version) {
    throw new Error(`Expected a desktop-vX.Y.Z or desktop-vX.Y.Z-beta.N tag, got "${tag}"`);
  }
  return version;
}

export function manifestNamesForVersion(version) {
  const channel = version.includes("-beta.") ? "beta" : "latest";
  return {
    channel,
    mac: `${channel}-mac.yml`,
    linux: `${channel}-linux.yml`,
    windows: `${channel}.yml`,
  };
}

function sha512Base64(file) {
  const hash = createHash("sha512");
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
  return hash.digest("base64");
}

function readManifest(manifestPath) {
  const manifest = load(fs.readFileSync(manifestPath, "utf8"));
  if (!manifest || typeof manifest !== "object") {
    throw new Error(`${manifestPath}: not a manifest`);
  }
  return manifest;
}

function manifestFiles(manifestPath, manifest) {
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error(`${manifestPath}: lists no files`);
  }
  for (const file of manifest.files) {
    if (typeof file?.url !== "string" || typeof file.sha512 !== "string") {
      throw new Error(`${manifestPath}: a file entry has no url or sha512`);
    }
  }
  return manifest.files;
}

function checkManifestShape(manifestPath, manifest, files, version, { requireMacArchs }) {
  if (version !== undefined && manifest.version !== version) {
    throw new Error(`${manifestPath}: version=${manifest.version}, expected ${version}`);
  }
  const first = files.find((file) => file.url === manifest.path);
  if (!first) {
    throw new Error(`${manifestPath}: path=${manifest.path} is not one of its files`);
  }
  if (manifest.sha512 !== first.sha512) {
    throw new Error(`${manifestPath}: top-level sha512 does not match ${manifest.path}`);
  }
  if (requireMacArchs) {
    for (const arch of ["arm64", "x64"]) {
      if (!files.some((file) => file.url.endsWith(`-${arch}.zip`))) {
        throw new Error(`${manifestPath}: no ${arch} zip, so ${arch} Macs get no update`);
      }
    }
  }
}

/**
 * Checks a manifest against the installers it names. `requireMacArchs` asks for both macOS
 * architectures, which only the merged macOS manifest has; each build writes its own. `assetDirs` are local directories holding the
 * files, so the check covers file name, size and sha512. `assets` is a Map of release asset name to
 * size, for a release whose files are no longer on disk, and covers name and size.
 */
export function validateManifestAssets(
  manifestPath,
  { version, assetDirs = [], assets, requireMacArchs = false } = {},
) {
  const manifest = readManifest(manifestPath);
  const files = manifestFiles(manifestPath, manifest);
  checkManifestShape(manifestPath, manifest, files, version, { requireMacArchs });

  for (const file of files) {
    // GitHub stores an asset whose name has a space under a dashed name, and electron-updater asks
    // for the dashed one.
    const name = file.url.replace(/ /g, "-");
    if (assets) {
      if (!assets.has(name)) {
        throw new Error(`${manifestPath}: ${name} is not an asset of the release`);
      }
      if (file.size !== undefined && assets.get(name) !== file.size) {
        throw new Error(
          `${manifestPath}: ${name} is ${assets.get(name)} bytes in the release, ${file.size} in the manifest`,
        );
      }
      continue;
    }
    const local = assetDirs.map((dir) => path.join(dir, file.url)).find((p) => fs.existsSync(p));
    if (!local) {
      throw new Error(`${manifestPath}: ${file.url} is not in ${assetDirs.join(", ")}`);
    }
    if (file.size !== undefined && fs.statSync(local).size !== file.size) {
      throw new Error(`${manifestPath}: ${file.url} size differs from the manifest`);
    }
    if (sha512Base64(local) !== file.sha512) {
      throw new Error(`${manifestPath}: ${file.url} sha512 differs from the manifest`);
    }
  }
  return files.map((file) => file.url);
}

/**
 * Builds the three manifests of one release from what electron-builder wrote per build: one
 * manifest for each of the macOS arm64 and x64 builds, merged into one, plus Linux and Windows.
 * Throws when any is missing or does not match the files it names. Returns the output paths.
 */
export function assembleDesktopReleaseManifests({
  tag,
  macArm64,
  macX64,
  linux,
  windows,
  outDir,
  assetDirs = [],
  assets,
}) {
  const version = versionFromDesktopTag(tag);
  const names = manifestNamesForVersion(version);
  const inputs = { macArm64, macX64, linux, windows };
  for (const [label, file] of Object.entries(inputs)) {
    if (!file || !fs.existsSync(file)) {
      throw new Error(`Missing ${label} manifest${file ? `: ${file}` : ""}`);
    }
  }
  for (const [label, file] of Object.entries(inputs)) {
    const expected = label.startsWith("mac") ? names.mac : names[label];
    if (path.basename(file) !== expected) {
      throw new Error(`${label} manifest is named ${path.basename(file)}, expected ${expected}`);
    }
    // Each input is checked before the merge: the merge keeps one input's version, so a stale
    // manifest from an earlier build would otherwise pass as part of the result.
    validateManifestAssets(file, { version, assetDirs, assets });
  }
  for (const [label, file, arch] of [
    ["macArm64", macArm64, "arm64"],
    ["macX64", macX64, "x64"],
  ]) {
    const files = manifestFiles(file, readManifest(file));
    if (!files.every((entry) => entry.url.includes(`-${arch}.`))) {
      throw new Error(`${label} manifest ${file} lists files that are not ${arch} builds`);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outputs = {
    mac: path.join(outDir, names.mac),
    linux: path.join(outDir, names.linux),
    windows: path.join(outDir, names.windows),
  };
  mergeMacManifest(macArm64, macX64, outputs.mac);
  fs.copyFileSync(linux, outputs.linux);
  fs.copyFileSync(windows, outputs.windows);

  for (const output of Object.values(outputs)) {
    validateManifestAssets(output, {
      version,
      assetDirs,
      assets,
      requireMacArchs: output === outputs.mac,
    });
  }
  return Object.values(outputs);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, assetDirs: [], positional: [] };
  const flags = {
    "--tag": "tag",
    "--version": "version",
    "--out": "outDir",
    "--mac-arm64": "macArm64",
    "--mac-x64": "macX64",
    "--linux": "linux",
    "--windows": "windows",
    "--release-assets": "releaseAssets",
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--assets") {
      options.assetDirs.push(rest[++index]);
    } else if (flags[arg]) {
      options[flags[arg]] = rest[++index];
    } else {
      options.positional.push(arg);
    }
  }
  return options;
}

// `gh release view --json assets --jq '.assets[] | "\(.name)\t\(.size)"'` prints one asset a line.
function readReleaseAssets(file) {
  return new Map(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, size] = line.split("\t");
        return [name, Number(size)];
      }),
  );
}

const USAGE = `Usage:
  node scripts/desktop-release-manifests.mjs verify --version <X.Y.Z[-beta.N]> --assets <dir>... <manifest>...
  node scripts/desktop-release-manifests.mjs assemble --tag <desktop-vX.Y.Z[-beta.N]> --out <dir> \\
    --mac-arm64 <yml> --mac-x64 <yml> --linux <yml> --windows <yml> (--assets <dir>... | --release-assets <file>)`;

if (isMainModule(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const assets = options.releaseAssets ? readReleaseAssets(options.releaseAssets) : undefined;
  if (options.command === "verify" && options.version && options.positional.length > 0) {
    for (const manifest of options.positional) {
      const urls = validateManifestAssets(manifest, {
        version: options.version,
        assetDirs: options.assetDirs,
        assets,
      });
      console.log(`${manifest}: ${urls.length} files match`);
    }
  } else if (options.command === "assemble" && options.tag && options.outDir) {
    for (const output of assembleDesktopReleaseManifests({ ...options, assets })) {
      console.log(`Wrote ${output}`);
    }
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}
