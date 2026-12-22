import { getErrorMessage } from "@alp/protocol/error-utils";
import { isNightlyVersion } from "@alp/protocol/release-track";
import {
  daemonInstallOriginRuntime,
  resolveNpmGlobalPrefix,
  validateDaemonInstallOrigin,
  type DaemonInstallOriginRuntime,
} from "./install-origin.js";
import { npmGlobalAlpCli, type NpmDistTag, type NpmGlobalAlpCli } from "./npm-global-cli.js";

export type DaemonSelfUpdatePhase = "starting" | "downloading" | "installing" | "complete";

export interface DaemonSelfUpdateResult {
  success: boolean;
  error: string | null;
  newVersion: string | null;
}

export interface DaemonSelfUpdateInput {
  daemonVersion: string | null;
  desktopManaged: boolean;
  onProgress: (phase: DaemonSelfUpdatePhase) => void;
  logger: DaemonSelfUpdateLogger;
}

export interface DaemonSelfUpdateLogger {
  error(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export interface DaemonSelfUpdateRuntime {
  npm: NpmGlobalAlpCli;
  installOrigin: DaemonInstallOriginRuntime;
}

export class DaemonSelfUpdateInProgressError extends Error {
  constructor() {
    super("An update is already in progress");
    this.name = "DaemonSelfUpdateInProgressError";
  }
}

// alp is a personal fork that is never published to npm. "npm install -g <cli>@latest" would pull
// whatever the public registry holds under that name, so the default runtime never installs.
const SELF_UPDATE_DISABLED_ERROR =
  "Self-update is disabled: this daemon is a fork that is not published to npm. Rebuild it from source.";

const defaultRuntime: DaemonSelfUpdateRuntime = {
  npm: {
    inspect: (options) => npmGlobalAlpCli.inspect(options),
    install: async () => ({ exitCode: 1, stdout: "", stderr: SELF_UPDATE_DISABLED_ERROR }),
  },
  installOrigin: daemonInstallOriginRuntime,
};

const DESKTOP_MANAGED_UPDATE_ERROR =
  "This daemon is managed by Alp Desktop. Update Alp Desktop on the host.";

export class DaemonSelfUpdater {
  private inProgress = false;

  constructor(private readonly runtime: DaemonSelfUpdateRuntime = defaultRuntime) {}

  async update(input: DaemonSelfUpdateInput): Promise<DaemonSelfUpdateResult> {
    if (input.desktopManaged) {
      return { success: false, error: DESKTOP_MANAGED_UPDATE_ERROR, newVersion: null };
    }

    if (this.inProgress) {
      throw new DaemonSelfUpdateInProgressError();
    }

    this.inProgress = true;
    try {
      input.onProgress("starting");
      const npmOptions = {
        prefix: resolveNpmGlobalPrefix(
          this.runtime.installOrigin.resolveCurrentServerPackageRoot(),
        ),
      };
      const install = await this.runtime.npm.inspect(npmOptions);
      const unsupportedReason = validateDaemonInstallOrigin(
        install,
        input.daemonVersion,
        this.runtime.installOrigin,
      );
      if (unsupportedReason) {
        return { success: false, error: unsupportedReason, newVersion: null };
      }

      input.onProgress("downloading");
      input.onProgress("installing");

      const result = await this.runtime.npm.install(distTagFor(install.version), npmOptions);
      if (result.exitCode !== 0) {
        const error =
          result.stderr.trim() || result.stdout.trim() || `npm exited with code ${result.exitCode}`;
        input.logger.error(
          { exitCode: result.exitCode, stderr: result.stderr },
          "Daemon self-update failed",
        );
        return { success: false, error, newVersion: null };
      }

      const updatedInstall = await this.runtime.npm.inspect(npmOptions).catch((error: unknown) => {
        input.logger.warn({ err: error }, "Unable to read updated npm package version");
        return null;
      });

      input.onProgress("complete");
      return { success: true, error: null, newVersion: updatedInstall?.version ?? null };
    } catch (error) {
      input.logger.error({ err: error }, "Daemon self-update failed with exception");
      return { success: false, error: getErrorMessage(error), newVersion: null };
    } finally {
      this.inProgress = false;
    }
  }
}

/** A daemon updates along the track it was installed from: Stable or Nightly. */
function distTagFor(installedVersion: string): NpmDistTag {
  return isNightlyVersion(installedVersion) ? "nightly" : "latest";
}

export const daemonSelfUpdater = new DaemonSelfUpdater();
