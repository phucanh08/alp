import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: {}, shell: {}, systemPreferences: {} }));

const { readMicrophoneAccessStatus, resolveSystemSettingsUrl } =
  await import("./system-permissions.js");

describe("system permissions", () => {
  it("links the macOS Notifications and Microphone panes only", () => {
    expect(resolveSystemSettingsUrl("darwin", "notifications")).toBe(
      "x-apple.systempreferences:com.apple.preference.notifications",
    );
    expect(resolveSystemSettingsUrl("darwin", "microphone")).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
    expect(resolveSystemSettingsUrl("darwin", "camera")).toBeNull();
    expect(resolveSystemSettingsUrl("linux", "notifications")).toBeNull();
    expect(resolveSystemSettingsUrl("win32", "microphone")).toBeNull();
  });

  it("reads microphone consent from the OS on macOS and Windows", () => {
    expect(readMicrophoneAccessStatus("darwin", () => "denied")).toBe("denied");
    expect(readMicrophoneAccessStatus("win32", () => "granted")).toBe("granted");
    expect(readMicrophoneAccessStatus("darwin", () => "something-new")).toBe("unknown");
    const read = vi.fn(() => "granted");
    expect(readMicrophoneAccessStatus("linux", read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
