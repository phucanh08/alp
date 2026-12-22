import { isElectronRuntime } from "@/desktop/host";
import { listenToDesktopEvent, type DesktopEventUnlisten } from "@/desktop/electron/events";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { isWeb } from "@/constants/platform";
import { i18n } from "@/i18n/i18next";

export interface DesktopAppUpdateDownloadProgress {
  version: string | null;
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface DesktopAppUpdateCheckResult {
  /**
   * Present on macOS, where Alp does not install updates itself: an update is a notice, and the
   * Update button opens its GitHub Release page.
   */
  installMethod?: "release-page";
  hasUpdate: boolean;
  readyToInstall: boolean;
  downloading: boolean;
  currentVersion: string | null;
  latestVersion: string | null;
  body: string | null;
  date: string | null;
  errorMessage: string | null;
}

export interface DesktopAppUpdateInstallResult {
  installed: boolean;
  version: string | null;
  message: string;
  errorMessage?: string | null;
  /** The release page was opened in the browser; nothing was downloaded or installed. */
  openedReleasePage?: boolean;
}

export interface DesktopRuntimeInfo {
  appVersion: string | null;
  runningUnderARM64Translation: boolean;
}

export type DesktopReleaseChannel = "stable" | "beta";

/**
 * What the release channel setting means for this install. Updates never downgrade, so a user who
 * leaves Beta keeps the installed Beta until a newer Stable ships.
 */
export type ReleaseChannelStatus = "stable" | "beta" | "leavingBeta";

export function resolveReleaseChannelStatus(
  releaseChannel: DesktopReleaseChannel,
  appVersion: string | null,
): ReleaseChannelStatus {
  if (releaseChannel === "beta") {
    return "beta";
  }
  if (appVersion && isBetaVersion(appVersion)) {
    return "leavingBeta";
  }
  return "stable";
}

function isBetaVersion(version: string): boolean {
  return /^v?\d+\.\d+\.\d+-beta\.\d+$/.test(version.trim());
}
export type DesktopAppUpdateCheckIntent = "automatic" | "manual";

export interface LocalDaemonUpdateResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface LocalDaemonVersionResult {
  version: string | null;
  error: string | null;
}

const RELEASES_BASE_URL = "https://github.com/phucanh08/alp/releases";
const RELEASE_DOWNLOAD_BASE_URL = `${RELEASES_BASE_URL}/download`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toStringOrNull(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toStringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toNumberOr(defaultValue: number, value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : defaultValue;
}

export function shouldShowDesktopUpdateSection(): boolean {
  return isWeb && isElectronRuntime();
}

export function parseLocalDaemonVersionResult(raw: unknown): LocalDaemonVersionResult {
  if (!isRecord(raw)) {
    return { version: null, error: "Unexpected response from version check." };
  }

  return {
    version: toStringOrNull(raw.version),
    error: toStringOrNull(raw.error),
  };
}

export async function getLocalDaemonVersion(): Promise<LocalDaemonVersionResult> {
  const result = await invokeDesktopCommand<unknown>("get_local_daemon_version");
  return parseLocalDaemonVersionResult(result);
}

export function parseDesktopRuntimeInfo(raw: unknown): DesktopRuntimeInfo {
  if (!isRecord(raw)) {
    return {
      appVersion: null,
      runningUnderARM64Translation: false,
    };
  }

  return {
    appVersion: toStringOrNull(raw.appVersion),
    runningUnderARM64Translation: raw.runningUnderARM64Translation === true,
  };
}

export async function getDesktopRuntimeInfo(): Promise<DesktopRuntimeInfo> {
  const result = await invokeDesktopCommand<unknown>("desktop_get_runtime_info");
  return parseDesktopRuntimeInfo(result);
}

export async function checkDesktopAppUpdate({
  releaseChannel,
  intent,
}: {
  releaseChannel: DesktopReleaseChannel;
  intent: DesktopAppUpdateCheckIntent;
}): Promise<DesktopAppUpdateCheckResult> {
  const result = await invokeDesktopCommand<unknown>("check_app_update", {
    releaseChannel,
    intent,
  });
  if (!isRecord(result)) {
    throw new Error("Unexpected response while checking desktop updates.");
  }

  const hasUpdate = result.hasUpdate === true;
  const readyToInstall = result.readyToInstall === true;
  return {
    ...(result.installMethod === "release-page" ? { installMethod: "release-page" as const } : {}),
    hasUpdate,
    readyToInstall,
    downloading:
      typeof result.downloading === "boolean" ? result.downloading : hasUpdate && !readyToInstall,
    currentVersion: toStringOrNull(result.currentVersion),
    latestVersion: toStringOrNull(result.latestVersion),
    body: toStringOrNull(result.body),
    date: toStringOrNull(result.date),
    errorMessage: toStringOrNull(result.errorMessage),
  };
}

export function parseDesktopAppUpdateDownloadProgress(
  raw: unknown,
): DesktopAppUpdateDownloadProgress | null {
  if (!isRecord(raw)) {
    return null;
  }
  const percent = toNumberOr(Number.NaN, raw.percent);
  if (!Number.isFinite(percent)) {
    return null;
  }
  return {
    version: toStringOrNull(raw.version),
    percent: Math.max(0, Math.min(100, percent)),
    transferred: toNumberOr(0, raw.transferred),
    total: toNumberOr(0, raw.total),
    bytesPerSecond: toNumberOr(0, raw.bytesPerSecond),
  };
}

export async function subscribeDesktopAppUpdateDownloadProgress(
  handler: (progress: DesktopAppUpdateDownloadProgress | null) => void,
): Promise<DesktopEventUnlisten> {
  if (!shouldShowDesktopUpdateSection()) {
    return () => {};
  }
  return listenToDesktopEvent<unknown>("app-update-download-progress", (payload) => {
    handler(payload === null ? null : parseDesktopAppUpdateDownloadProgress(payload));
  });
}

export async function installDesktopAppUpdate({
  releaseChannel,
}: {
  releaseChannel: DesktopReleaseChannel;
}): Promise<DesktopAppUpdateInstallResult> {
  const result = await invokeDesktopCommand<unknown>("install_app_update", { releaseChannel });
  if (!isRecord(result)) {
    throw new Error("Unexpected response while installing desktop update.");
  }

  const errorMessage = toStringOrNull(result.errorMessage);
  return {
    installed: result.installed === true,
    version: toStringOrNull(result.version),
    message: toStringOrNull(result.message) ?? i18n.t("desktop.updates.status.installed"),
    ...(errorMessage ? { errorMessage } : {}),
    ...(result.openedReleasePage === true ? { openedReleasePage: true } : {}),
  };
}

export async function runLocalDaemonUpdate(): Promise<LocalDaemonUpdateResult> {
  const result = await invokeDesktopCommand<unknown>("run_local_daemon_update");
  if (!isRecord(result)) {
    throw new Error("Unexpected response while updating local daemon.");
  }

  return {
    exitCode: toNumberOr(1, result.exitCode),
    stdout: toStringOrEmpty(result.stdout),
    stderr: toStringOrEmpty(result.stderr),
  };
}

export function normalizeVersionForComparison(version: string | null | undefined): string | null {
  const value = version?.trim();
  if (!value) {
    return null;
  }

  return value.replace(/^v/i, "");
}

export function isVersionMismatch(
  appVersion: string | null | undefined,
  daemonVersion: string | null | undefined,
): boolean {
  const app = normalizeVersionForComparison(appVersion);
  const daemon = normalizeVersionForComparison(daemonVersion);

  if (!app || !daemon) {
    return false;
  }

  return app !== daemon;
}

export function formatVersionWithPrefix(version: string | null | undefined): string {
  const value = version?.trim();
  if (!value) {
    return "\u2014";
  }

  return value.startsWith("v") ? value : `v${value}`;
}

export function buildMacAppleSiliconDownloadUrl(version: string | null | undefined): string | null {
  const normalizedVersion = normalizeVersionForComparison(version);
  if (!normalizedVersion || !isDesktopReleaseVersion(normalizedVersion)) {
    return null;
  }

  return `${RELEASE_DOWNLOAD_BASE_URL}/desktop-v${normalizedVersion}/Alp-${normalizedVersion}-arm64.dmg`;
}

/** The release page of the installed Beta, or the release list when the install is not a Beta. */
export function buildBetaChangesUrl(appVersion: string | null | undefined): string {
  const normalizedVersion = normalizeVersionForComparison(appVersion);
  if (normalizedVersion && isBetaVersion(normalizedVersion)) {
    return `${RELEASES_BASE_URL}/tag/desktop-v${normalizedVersion}`;
  }
  return RELEASES_BASE_URL;
}

function isDesktopReleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(version);
}

export function buildDaemonUpdateDiagnostics(result: LocalDaemonUpdateResult): string {
  const stdout = result.stdout.length > 0 ? result.stdout : "(empty)";
  const stderr = result.stderr.length > 0 ? result.stderr : "(empty)";

  return [`Exit code: ${result.exitCode}`, "", "STDOUT:", stdout, "", "STDERR:", stderr].join("\n");
}
