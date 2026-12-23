import { ipcMain, shell, systemPreferences } from "electron";

export type SystemPermissionPane = "notifications" | "microphone";
export type MediaAccessStatus = "not-determined" | "granted" | "denied" | "restricted" | "unknown";

// Electron cannot read whether macOS lets Alp show notifications, so the app links to the
// System Settings pane instead of claiming a state.
const MAC_SETTINGS_URLS: Record<SystemPermissionPane, string> = {
  notifications: "x-apple.systempreferences:com.apple.preference.notifications",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
};

export function resolveSystemSettingsUrl(platform: NodeJS.Platform, pane: unknown): string | null {
  if (platform !== "darwin") return null;
  if (pane !== "notifications" && pane !== "microphone") return null;
  return MAC_SETTINGS_URLS[pane];
}

/** The OS-level microphone consent (macOS TCC, Windows privacy setting); null elsewhere. */
export function readMicrophoneAccessStatus(
  platform: NodeJS.Platform,
  getMediaAccessStatus: (mediaType: "microphone") => string,
): MediaAccessStatus | null {
  if (platform !== "darwin" && platform !== "win32") return null;
  const status = getMediaAccessStatus("microphone");
  switch (status) {
    case "not-determined":
    case "granted":
    case "denied":
    case "restricted":
      return status;
    default:
      return "unknown";
  }
}

export function registerSystemPermissionHandlers(): void {
  ipcMain.handle("alp:permissions:getMicrophoneAccessStatus", () =>
    readMicrophoneAccessStatus(process.platform, (mediaType) =>
      systemPreferences.getMediaAccessStatus(mediaType),
    ),
  );
  ipcMain.handle("alp:permissions:openSystemSettings", async (_event, pane: unknown) => {
    const url = resolveSystemSettingsUrl(process.platform, pane);
    if (!url) return false;
    await shell.openExternal(url);
    return true;
  });
}
