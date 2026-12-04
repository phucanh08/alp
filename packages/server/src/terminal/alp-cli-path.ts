import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve as resolvePath } from "node:path";

// Where the Alp CLI lives, for the PATH entry and ALP_HOOK_CLI every terminal gets. Kept
// apart from terminal.ts so the daemon can resolve it without loading node-pty.

const require = createRequire(import.meta.url);
const ALP_CLI_BIN_ENTRY = "@alp/cli/bin/alp";

export function resolveExternalProcessPath(filePath: string): string {
  return filePath.replace(/\.asar(?=[/\\]|$)/, ".asar.unpacked");
}

export function resolveAlpCliBinDir(): string | null {
  const cliExecutable = resolveAlpCliExecutablePath();
  return cliExecutable ? dirname(cliExecutable) : null;
}

export function resolveAlpCliExecutablePath(): string | null {
  const configuredCli = process.env.ALP_CLI?.trim();
  if (configuredCli) {
    return resolvePath(configuredCli);
  }

  const cliEntrypoint = resolveAlpCliBinEntrypoint();
  if (!cliEntrypoint) {
    return null;
  }

  const externalCliEntrypoint = resolveExternalProcessPath(cliEntrypoint);
  const npmBinDir = findNpmBinDir(dirname(externalCliEntrypoint));
  if (npmBinDir) {
    const shim = resolveAlpCliShim(npmBinDir);
    if (shim) {
      return shim;
    }
  }

  return externalCliEntrypoint;
}

function resolveAlpCliBinEntrypoint(): string | null {
  try {
    return require.resolve(ALP_CLI_BIN_ENTRY);
  } catch {
    return null;
  }
}

function findNpmBinDir(startPath: string): string | null {
  let current = startPath;
  while (true) {
    const candidate = join(current, "node_modules", ".bin");
    if (hasAlpCliShim(candidate)) {
      return candidate;
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function hasAlpCliShim(binDir: string): boolean {
  return resolveAlpCliShim(binDir) !== null;
}

function resolveAlpCliShim(binDir: string): string | null {
  for (const name of alpCliShimNames()) {
    const candidate = join(binDir, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function alpCliShimNames(): string[] {
  return process.platform === "win32" ? ["alp.cmd", "alp.exe", "alp"] : ["alp"];
}
