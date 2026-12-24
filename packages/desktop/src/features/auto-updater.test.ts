import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UUID } from "builder-util-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { autoUpdaterMock, getAllWindowsMock, desktopSettingsMock, netFetchMock, listReleases } =
  vi.hoisted(() => {
    const handlers = new Map<string, Set<(value: unknown) => void>>();
    const releaseTag = (tag: string) =>
      `<entry><link href="https://github.com/phucanh08/alp/releases/tag/${tag}"/></entry>`;
    const serveReleaseList = async (url: string) => {
      const tags = ["desktop-v9.9.9", "desktop-v9.9.10-beta.1"];
      if (url.endsWith("/releases/latest")) {
        return new Response(JSON.stringify({ tag_name: tags[0] }));
      }
      return new Response(`<feed>${tags.map(releaseTag).join("")}</feed>`);
    };
    return {
      listReleases: serveReleaseList,
      getAllWindowsMock: vi.fn<() => unknown[]>(() => []),
      // The release list github.com/phucanh08/alp serves: one Stable and one Beta, whatever the
      // tests pretend electron-updater read from their manifests.
      netFetchMock: vi.fn(async (url: string) => serveReleaseList(url)),
      desktopSettingsMock: {
        mode: "automatic" as "automatic" | "notify" | "off",
        error: null as Error | null,
      },
      autoUpdaterMock: {
        handlers: {
          get: (event: string) => (value: unknown) => {
            for (const listener of handlers.get(event) ?? []) {
              listener(value);
            }
          },
        },
        logger: {
          debug: vi.fn(),
          error: vi.fn((message: unknown) => console.error(message)),
          info: vi.fn(),
          warn: vi.fn(),
        },
        checkForUpdates: vi.fn(),
        downloadUpdate: vi.fn(),
        setFeedURL: vi.fn(),
        on: vi.fn((event: string, handler: (value: unknown) => void) => {
          let set = handlers.get(event);
          if (!set) {
            set = new Set();
            handlers.set(event, set);
          }
          set.add(handler);
        }),
        removeListener: vi.fn((event: string, handler: (value: unknown) => void) => {
          handlers.get(event)?.delete(handler);
        }),
        quitAndInstall: vi.fn(),
      },
    };
  });

vi.mock("electron", () => ({
  app: {
    // No userData path: update pacing has no state file here, so it paces nothing.
    getPath: vi.fn(),
    isPackaged: true,
  },
  autoUpdater: undefined,
  BrowserWindow: {
    getAllWindows: getAllWindowsMock,
  },
  net: { fetch: netFetchMock },
  shell: { openExternal: vi.fn() },
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => {
      if (desktopSettingsMock.error) {
        throw desktopSettingsMock.error;
      }
      return {
        releaseChannel: "stable",
        updates: { mode: desktopSettingsMock.mode },
        notifications: { playSound: true },
        daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
      };
    },
  }),
}));

vi.mock("electron-updater", () => ({
  autoUpdater: autoUpdaterMock,
}));

import {
  checkForAppUpdate,
  createAppUpdateLifecycleLogger,
  downloadAndInstallUpdate,
  installAppUpdateOnQuit,
  openAppReleasePage,
  resolveStagingUserId,
  runElectronQuitAndInstall,
  shouldInstallAppUpdateOnQuit,
  shouldUseWindowProgressBar,
  usesReleasePageUpdates,
} from "./auto-updater";

describe("checkForAppUpdate", () => {
  // The tests below exercise the in-app install path. macOS opens a release page instead and has
  // its own describe block.
  beforeEach(() => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("treats a missing manifest on the release this install already runs as no update", async () => {
    const error = Object.assign(new Error("Cannot find latest-linux.yml"), {
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "9.9.9",
      releaseChannel: "stable",
      intent: "manual",
    });

    expect(result).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "9.9.9",
      latestVersion: "9.9.9",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("treats ERR_UPDATER_NO_PUBLISHED_VERSIONS on Beta as an unavailable update", async () => {
    const error = Object.assign(new Error("No published versions on GitHub"), {
      code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "0.21.7",
      releaseChannel: "beta",
      intent: "manual",
    });

    expect(result).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "0.21.7",
      latestVersion: "0.21.7",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("keeps genuine updater failures visible", async () => {
    const error = new Error("network down");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.logger.error(error);
      autoUpdaterMock.handlers.get("error")?.(error);
      throw error;
    });

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });

    expect(result.errorMessage).toBe("network down");
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("configures electron-updater autoDownload from checkForAppUpdate options", async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.5" },
    });

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "automatic",
      autoDownload: false,
    });

    expect((autoUpdaterMock as unknown as { autoDownload?: boolean }).autoDownload).toBe(false);
    expect(result).toMatchObject({
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      latestVersion: "1.2.5",
    });
  });

  it("forwards download-progress to window progress bars on non-darwin platforms and avoids idle clears", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const setProgressBar = vi.fn();
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        { isDestroyed: () => false, setProgressBar, webContents: { send } },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.6" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      expect(setProgressBar).not.toHaveBeenCalled();

      autoUpdaterMock.handlers.get("download-progress")?.({
        percent: 42,
        transferred: 420,
        total: 1000,
        bytesPerSecond: 100,
      });

      expect(setProgressBar).toHaveBeenCalledWith(0.42);
      expect(send).toHaveBeenCalledWith("alp:event:app-update-download-progress", {
        version: "1.2.6",
        percent: 42,
        transferred: 420,
        total: 1000,
        bytesPerSecond: 100,
      });

      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.6" });
      expect(setProgressBar).toHaveBeenLastCalledWith(-1);
      expect(setProgressBar).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith("alp:event:app-update-download-progress", null);

      // A subsequent idle clear (e.g., switching channels) must not call setProgressBar(-1) again.
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: false,
        updateInfo: { version: "1.2.3" },
      });
      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "beta",
        intent: "manual",
      });
      expect(setProgressBar).toHaveBeenCalledTimes(2);
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("skips window progress bars on darwin while still forwarding renderer events", async () => {
    expect(shouldUseWindowProgressBar("darwin")).toBe(false);
    expect(shouldUseWindowProgressBar("win32")).toBe(true);
    expect(shouldUseWindowProgressBar("linux")).toBe(true);

    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const setProgressBar = vi.fn();
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        { isDestroyed: () => false, setProgressBar, webContents: { send } },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.11" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      autoUpdaterMock.handlers.get("download-progress")?.({
        percent: 55,
        transferred: 550,
        total: 1000,
        bytesPerSecond: 100,
      });
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.11" });

      expect(setProgressBar).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledWith("alp:event:app-update-download-progress", {
        version: "1.2.11",
        percent: 55,
        transferred: 550,
        total: 1000,
        bytesPerSecond: 100,
      });
      expect(send).toHaveBeenLastCalledWith("alp:event:app-update-download-progress", null);
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("gates automatic checks and autoDownload from desktop settings and falls back to automatic on read failure", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      autoUpdaterMock.checkForUpdates.mockClear();
      desktopSettingsMock.mode = "off";
      const offAuto = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
      });
      expect(offAuto.hasUpdate).toBe(false);
      expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled();

      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.9" },
      });
      const offManual = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
      });
      expect(offManual).toMatchObject({
        hasUpdate: true,
        downloading: false,
        latestVersion: "1.2.9",
      });

      desktopSettingsMock.mode = "automatic";
      desktopSettingsMock.error = new SyntaxError("Unexpected token } in JSON");
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.10" },
      });
      const fallbackResult = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
      });
      expect(fallbackResult).toMatchObject({
        hasUpdate: true,
        downloading: true,
        latestVersion: "1.2.10",
      });
      expect(consoleWarn).toHaveBeenCalled();
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.10" });
    } finally {
      desktopSettingsMock.mode = "automatic";
      desktopSettingsMock.error = null;
      consoleWarn.mockRestore();
    }
  });

  it("does not fail update events when setProgressBar throws", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const send = vi.fn();
    try {
      getAllWindowsMock.mockReturnValue([
        {
          isDestroyed: () => false,
          setProgressBar: () => {
            throw new Error("unsupported desktop environment");
          },
          webContents: { send },
        },
      ]);
      autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
        isUpdateAvailable: true,
        updateInfo: { version: "1.2.7" },
      });

      await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
        autoDownload: true,
      });
      expect(() => {
        autoUpdaterMock.handlers.get("download-progress")?.({
          percent: 50,
          transferred: 50,
          total: 100,
          bytesPerSecond: 10,
        });
      }).not.toThrow();
      expect(send).toHaveBeenCalledWith(
        "alp:event:app-update-download-progress",
        expect.objectContaining({ version: "1.2.7", percent: 50 }),
      );
    } finally {
      getAllWindowsMock.mockReturnValue([]);
      platformSpy.mockRestore();
    }
  });

  it("downloads again when electron-updater hands back a download of another release", async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.3.0" },
    });
    // The first call returns the download that was already running, a Beta chosen before the
    // channel changed. The second starts the release the last check selected.
    autoUpdaterMock.downloadUpdate
      .mockImplementationOnce(async () => {
        autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.3.0-beta.1" });
      })
      .mockImplementationOnce(async () => {
        autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.3.0" });
      });
    autoUpdaterMock.quitAndInstall.mockClear();

    const result = await downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });

    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ installed: true, version: "1.3.0" });
  });

  it("refuses to install a download that is not the requested release", async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.3.1" },
    });
    autoUpdaterMock.downloadUpdate.mockImplementation(async () => {
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.3.1-beta.1" });
    });
    autoUpdaterMock.quitAndInstall.mockClear();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });

    expect(result.installed).toBe(false);
    expect(result.errorMessage).toMatch(/not 1\.3\.1/);
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled();
    autoUpdaterMock.downloadUpdate.mockReset();
    consoleError.mockRestore();
  });

  it("reports a failure when quitAndInstall emits an installer error and returns normally", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.8" },
    });
    autoUpdaterMock.downloadUpdate.mockImplementationOnce(async () => {
      autoUpdaterMock.handlers.get("update-downloaded")?.({ version: "1.2.8" });
    });
    autoUpdaterMock.quitAndInstall.mockImplementationOnce(() => {
      autoUpdaterMock.handlers.get("error")?.(new Error("EROFS: read-only file system"));
    });

    const result = await downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });

    expect(result).toMatchObject({
      installed: false,
      errorMessage: "EROFS: read-only file system",
    });
    consoleError.mockRestore();
  });

  it("waits on macOS explicit installs until Squirrel reports an error or signals quit, while returning immediately on quit-time handoff", async () => {
    const updater = Object.assign(new EventEmitter(), {
      quitAndInstall: vi.fn(),
    });
    const nativeUpdater = new EventEmitter();

    const failedInstall = runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
    });
    expect(
      await Promise.race([failedInstall.then(() => "settled"), Promise.resolve("pending")]),
    ).toBe("pending");

    nativeUpdater.emit("error", new Error("Code signature invalid"));
    await expect(failedInstall).resolves.toEqual({
      started: false,
      errorMessage: "Code signature invalid",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    const restartInstall = runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
    });
    nativeUpdater.emit("before-quit-for-update");
    await expect(restartInstall).resolves.toEqual({ started: true });

    // Quit-time install (isForceRunAfter: false) returns immediately so
    // quit-lifecycle owns its separate handoff deadline.
    await expect(
      runElectronQuitAndInstall({
        platform: "darwin",
        updater,
        nativeUpdater,
        isSilent: true,
        isForceRunAfter: false,
      }),
    ).resolves.toEqual({ started: true });
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    // Explicit install times out cleanly instead of hanging forever if Squirrel never emits.
    await expect(
      runElectronQuitAndInstall({
        platform: "darwin",
        updater,
        nativeUpdater,
        isSilent: false,
        isForceRunAfter: true,
        timeoutMs: 10,
      }),
    ).resolves.toEqual({
      started: false,
      errorMessage: "Timed out waiting for the update installer to start.",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);
  });

  it("logs the update handoff with current and selected target versions", () => {
    const info = vi.fn();
    const lifecycleLog = createAppUpdateLifecycleLogger({ info });

    lifecycleLog.checkStarted({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });
    lifecycleLog.checkCompleted({
      currentVersion: "1.2.3",
      targetVersion: "1.2.5",
      releaseChannel: "stable",
      intent: "manual",
      hasUpdate: true,
      readyToInstall: true,
      errorMessage: null,
    });
    lifecycleLog.updateDownloaded("1.2.4");
    lifecycleLog.downloadRequested("1.2.5");
    lifecycleLog.quitAndInstallRequested({
      targetVersion: "1.2.5",
      isSilent: false,
      isForceRunAfter: true,
    });

    expect(info).toHaveBeenCalledWith("[auto-updater] check started", {
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] update downloaded", {
      targetVersion: "1.2.4",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] download requested", {
      targetVersion: "1.2.5",
    });
    expect(info).toHaveBeenCalledWith("[auto-updater] quitAndInstall requested", {
      targetVersion: "1.2.5",
      isSilent: false,
      isForceRunAfter: true,
    });
  });
});

describe("shouldInstallAppUpdateOnQuit", () => {
  it("keeps Linux AppImage updates on the manual install path", () => {
    expect(shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: true })).toBe(false);
    expect(shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: false })).toBe(true);
    expect(shouldInstallAppUpdateOnQuit({ platform: "darwin", isAppImage: false })).toBe(true);
    expect(shouldInstallAppUpdateOnQuit({ platform: "win32", isAppImage: false })).toBe(true);
  });
});

describe("resolveStagingUserId", () => {
  it("creates and then reuses the on-disk staging user id", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "alp-updater-id-"));
    const filePath = path.join(tempDir, ".updaterId");

    try {
      const first = await resolveStagingUserId(filePath);
      const stored = (await readFile(filePath, "utf8")).trim();
      const second = await resolveStagingUserId(filePath);

      expect(UUID.check(stored)).toBeTruthy();
      expect(second).toBe(first);
    } finally {
      await rm(tempDir, { force: true, recursive: true });
    }
  });
});

describe("the release an update check reads", () => {
  beforeEach(() => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    autoUpdaterMock.setFeedURL.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("points electron-updater at the selected release folder before each check", async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: false,
      updateInfo: { version: "9.9.9" },
    });

    await checkForAppUpdate({
      currentVersion: "9.9.9",
      releaseChannel: "stable",
      intent: "manual",
    });
    expect(autoUpdaterMock.setFeedURL).toHaveBeenLastCalledWith({
      provider: "generic",
      url: "https://github.com/phucanh08/alp/releases/download/desktop-v9.9.9",
    });
    expect((autoUpdaterMock as unknown as { channel?: string }).channel).toBe("latest");

    await checkForAppUpdate({ currentVersion: "9.9.9", releaseChannel: "beta", intent: "manual" });
    expect(autoUpdaterMock.setFeedURL).toHaveBeenLastCalledWith({
      provider: "generic",
      url: "https://github.com/phucanh08/alp/releases/download/desktop-v9.9.10-beta.1",
    });
    expect((autoUpdaterMock as unknown as { channel?: string }).channel).toBe("beta");
    expect((autoUpdaterMock as unknown as { allowDowngrade?: boolean }).allowDowngrade).toBe(false);
    autoUpdaterMock.checkForUpdates.mockReset();
  });

  it("reports a repository with no desktop release as an unavailable update, not an error", async () => {
    netFetchMock.mockImplementation(
      async () =>
        new Response(
          '<feed><entry><link href="https://github.com/phucanh08/alp/releases/tag/v0.0.1-beta.14"/></entry></feed>',
        ),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
      });

      expect(result).toMatchObject({ hasUpdate: false, errorMessage: null });
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      netFetchMock.mockReset();
      netFetchMock.mockImplementation(listReleases);
    }
  });

  it("shows an HTTP status when GitHub's release list cannot be read", async () => {
    netFetchMock.mockImplementation(async () => new Response("rate limited", { status: 403 }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
    });

    expect(result.errorMessage).toBe("Update check failed (HTTP 403). Try again later.");
    netFetchMock.mockReset();
    netFetchMock.mockImplementation(listReleases);
    consoleError.mockRestore();
  });
});

describe("a newer release whose update manifest is missing", () => {
  const missingManifest = () =>
    Object.assign(new Error('Cannot find channel "latest.yml" update info: HttpError: 404'), {
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });

  beforeEach(() => {
    desktopSettingsMock.mode = "automatic";
    autoUpdaterMock.downloadUpdate.mockClear();
    autoUpdaterMock.quitAndInstall.mockClear();
  });
  afterEach(() => {
    autoUpdaterMock.checkForUpdates.mockReset();
    vi.restoreAllMocks();
  });

  it.each([
    { platform: "linux", releaseChannel: "stable", version: "9.9.9" },
    { platform: "linux", releaseChannel: "beta", version: "9.9.10-beta.1" },
    { platform: "win32", releaseChannel: "stable", version: "9.9.9" },
    { platform: "win32", releaseChannel: "beta", version: "9.9.10-beta.1" },
    { platform: "darwin", releaseChannel: "stable", version: "9.9.9" },
    { platform: "darwin", releaseChannel: "beta", version: "9.9.10-beta.1" },
  ] as const)(
    "reports $version on $platform $releaseChannel and opens its release page",
    async ({ platform, releaseChannel, version }) => {
      vi.spyOn(process, "platform", "get").mockReturnValue(platform);
      const { shell } = await import("electron");
      const openExternal = vi.mocked(shell.openExternal);
      openExternal.mockClear();
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      autoUpdaterMock.checkForUpdates.mockImplementation(async () => {
        const error = missingManifest();
        autoUpdaterMock.handlers.get("error")?.(error);
        throw error;
      });

      const result = await checkForAppUpdate({
        currentVersion: "9.9.8",
        releaseChannel,
        intent: "automatic",
        autoDownload: true,
      });

      expect(result).toEqual({
        installMethod: "release-page",
        hasUpdate: true,
        readyToInstall: false,
        downloading: false,
        currentVersion: "9.9.8",
        latestVersion: version,
        body: null,
        date: null,
        errorMessage: null,
      });

      const install = await downloadAndInstallUpdate({ currentVersion: "9.9.8", releaseChannel });
      expect(install).toMatchObject({ installed: false, openedReleasePage: true });
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(
        `https://github.com/phucanh08/alp/releases/tag/desktop-v${version}`,
      );
      expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled();
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled();
      await expect(
        installAppUpdateOnQuit({
          currentVersion: "9.9.8",
          releaseChannel,
          signal: new AbortController().signal,
        }),
      ).resolves.toBe(false);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );
});

describe("updates on macOS", () => {
  beforeEach(() => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    autoUpdaterMock.downloadUpdate.mockClear();
    autoUpdaterMock.quitAndInstall.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("only macOS opens a release page instead of installing", () => {
    expect(usesReleasePageUpdates("darwin")).toBe(true);
    expect(usesReleasePageUpdates("win32")).toBe(false);
    expect(usesReleasePageUpdates("linux")).toBe(false);
  });

  it("reports the update without downloading it, even in Auto mode", async () => {
    desktopSettingsMock.mode = "automatic";
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "9.9.9" },
    });

    const result = await checkForAppUpdate({
      currentVersion: "9.9.8",
      releaseChannel: "stable",
      intent: "automatic",
      autoDownload: true,
    });

    expect(result).toMatchObject({
      installMethod: "release-page",
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      latestVersion: "9.9.9",
    });
    expect((autoUpdaterMock as unknown as { autoDownload?: boolean }).autoDownload).toBe(false);
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled();
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled();
  });

  it("opens the release page of the new version instead of downloading or installing", async () => {
    const { shell } = await import("electron");
    const openExternal = vi.mocked(shell.openExternal);
    openExternal.mockClear();
    autoUpdaterMock.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "9.9.10-beta.1" },
    });

    const result = await downloadAndInstallUpdate({
      currentVersion: "9.9.8",
      releaseChannel: "beta",
    });

    expect(result).toMatchObject({ installed: false, openedReleasePage: true });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://github.com/phucanh08/alp/releases/tag/desktop-v9.9.10-beta.1",
    );
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled();
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled();
  });

  it("never installs on quit", async () => {
    desktopSettingsMock.mode = "automatic";
    autoUpdaterMock.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: true,
      updateInfo: { version: "9.9.9" },
    });
    await checkForAppUpdate({
      currentVersion: "9.9.8",
      releaseChannel: "stable",
      intent: "automatic",
    });

    await expect(
      installAppUpdateOnQuit({
        currentVersion: "9.9.8",
        releaseChannel: "stable",
        signal: new AbortController().signal,
      }),
    ).resolves.toBe(false);
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled();
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled();
    autoUpdaterMock.checkForUpdates.mockReset();
  });

  it("opens only the release page of an Alp desktop version", async () => {
    const openExternal = vi.fn(async () => undefined);

    await openAppReleasePage("0.23.0-beta.1", openExternal);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://github.com/phucanh08/alp/releases/tag/desktop-v0.23.0-beta.1",
    );

    openExternal.mockClear();
    for (const version of ["", "../../evil", "0.23.0/../x", "latest", "0.23.0-nightly.1"]) {
      await expect(openAppReleasePage(version, openExternal)).rejects.toThrow(
        /not an Alp desktop version/,
      );
    }
    expect(openExternal).not.toHaveBeenCalled();
  });
});
