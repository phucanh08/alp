import { describe, expect, it, vi } from "vitest";
import type { DesktopHostBridge } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";
import {
  createDesktopPermissions,
  type DesktopPermissionEnvironment,
  type NavigatorLike,
  type NotificationConstructorLike,
} from "./desktop-permissions";

interface FakeEnvironmentInput {
  isWeb?: boolean;
  desktopHost?: DesktopHostBridge | null;
  notification?: NotificationConstructorLike | null;
  navigator?: NavigatorLike | null;
}

function fakeEnvironment(input: FakeEnvironmentInput = {}): DesktopPermissionEnvironment {
  return {
    isWeb: input.isWeb ?? true,
    getDesktopHost: () => input.desktopHost ?? null,
    getNotification: () => input.notification ?? null,
    getNavigator: () => input.navigator ?? null,
  };
}

describe("desktop-permissions", () => {
  it("shows section only in desktop web runtime", () => {
    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: false }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(false);

    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: true, desktopHost: null }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(false);

    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: true, desktopHost: {} as DesktopHostBridge }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(true);
  });

  it("reads notification and microphone status", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        notification: { permission: "default" },
        navigator: {
          permissions: {
            query: vi.fn(async () => ({ state: "granted" })),
          },
          mediaDevices: {
            getUserMedia: vi.fn(),
          },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications.state).toBe("prompt");
    expect(snapshot.microphone.state).toBe("granted");
    expect(snapshot.checkedAt).toBeTypeOf("number");
  });

  it("queries microphone permission with correct Permissions instance binding", async () => {
    const permissionsApi = {
      query(this: unknown, _descriptor: { name: string }) {
        if (this !== permissionsApi) {
          throw new TypeError("Can only call Permissions.query on instances of Permissions");
        }
        return Promise.resolve({ state: "granted" as const });
      },
    };

    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: permissionsApi,
          mediaDevices: { getUserMedia: vi.fn() },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone.state).toBe("granted");
  });

  it("returns a fallback message when runtime blocks Permissions.query", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: {
            query: vi.fn(async () => {
              throw new TypeError("Can only call Permissions.query on instances of Permissions");
            }),
          },
          mediaDevices: { getUserMedia: vi.fn() },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone.state).toBe("unknown");
    expect(snapshot.microphone.detail).toContain(
      "Microphone status API is unavailable in this runtime.",
    );
  });

  it("requests notification permission via the browser Notification API", async () => {
    const fakeNotification: NotificationConstructorLike = {
      permission: "default",
      requestPermission: vi.fn(async () => "granted"),
    };

    const permissions = createDesktopPermissions(
      fakeEnvironment({ notification: fakeNotification }),
    );
    const result = await permissions.requestDesktopPermission({ kind: "notifications" });

    expect(result.state).toBe("granted");
    expect(fakeNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it("reads browser Notification permission when available", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        notification: { permission: "denied" },
        navigator: {},
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications.state).toBe("denied");
  });

  it("requests microphone permission and stops acquired tracks", async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop }],
    }));
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: {
            query: vi.fn(async () => ({ state: "granted" })),
          },
          mediaDevices: { getUserMedia },
        },
      }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "microphone" });

    expect(result.state).toBe("granted");
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("maps microphone request denial to denied status", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => {
              throw { name: "NotAllowedError", message: "denied" };
            }),
          },
        },
      }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "microphone" });

    expect(result.state).toBe("denied");
  });

  it("uses the active app language for local status details", async () => {
    await i18n.changeLanguage("zh-CN");
    try {
      const permissions = createDesktopPermissions(
        fakeEnvironment({
          notification: { permission: "granted" },
          navigator: {
            permissions: {
              query: vi.fn(async () => ({ state: "prompt" })),
            },
            mediaDevices: { getUserMedia: vi.fn() },
          },
        }),
      );

      const snapshot = await permissions.getDesktopPermissionSnapshot();

      expect(snapshot.notifications.detail).toBe("系统已允许通知。");
      expect(snapshot.microphone.detail).toBe("麦克风权限尚未授予。");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("does not report macOS notifications as granted because Electron cannot read them", async () => {
    const isSupported = vi.fn(async () => true);
    const mac = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: {
          platform: "darwin",
          notification: { isSupported },
          permissions: { openSystemSettings: vi.fn(async () => true) },
        },
      }),
    );
    const linux = createDesktopPermissions(
      fakeEnvironment({ desktopHost: { platform: "linux", notification: { isSupported } } }),
    );

    expect((await mac.getDesktopPermissionSnapshot()).notifications.state).toBe("system-managed");
    expect(mac.canOpenSystemSettings()).toBe(true);
    expect((await linux.getDesktopPermissionSnapshot()).notifications.state).toBe("granted");
    expect(linux.canOpenSystemSettings()).toBe(false);
  });

  it("reads microphone status from the OS before Chromium's permission state", async () => {
    const query = vi.fn(async () => ({ state: "granted" }));
    const navigator = { permissions: { query } };
    const withOsStatus = (access: string | null) =>
      createDesktopPermissions(
        fakeEnvironment({
          desktopHost: {
            platform: "darwin",
            permissions: { getMicrophoneAccessStatus: vi.fn(async () => access) },
          },
          navigator,
        }),
      );

    expect((await withOsStatus("denied").getDesktopPermissionSnapshot()).microphone.state).toBe(
      "denied",
    );
    expect(
      (await withOsStatus("not-determined").getDesktopPermissionSnapshot()).microphone.state,
    ).toBe("prompt");
    expect(query).not.toHaveBeenCalled();

    expect((await withOsStatus(null).getDesktopPermissionSnapshot()).microphone.state).toBe(
      "granted",
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("opens System Settings through the desktop bridge", async () => {
    const openSystemSettings = vi.fn(async () => true);
    const permissions = createDesktopPermissions(
      fakeEnvironment({ desktopHost: { platform: "darwin", permissions: { openSystemSettings } } }),
    );

    await expect(permissions.openSystemSettings("notifications")).resolves.toBe(true);
    expect(openSystemSettings).toHaveBeenCalledWith("notifications");
  });
});
