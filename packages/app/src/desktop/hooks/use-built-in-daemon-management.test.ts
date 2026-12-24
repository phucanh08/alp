import { describe, expect, it, vi } from "vitest";

vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: vi.fn() }));
vi.mock("@/runtime/daemon-start-service", () => ({ connectStartedDesktopDaemon: vi.fn() }));

const { pauseConfirmCopy } = await import("./use-built-in-daemon-management");

const t = (key: string) => key;

describe("pausing built-in daemon management", () => {
  it("does not say the daemon keeps running or stops when it is already stopped", () => {
    for (const ownedByDesktop of [true, false]) {
      expect(
        pauseConfirmCopy(
          { status: "stopped", ownedByDesktop } as Parameters<typeof pauseConfirmCopy>[0],
          t,
        ),
      ).toEqual({
        message: "desktop.daemon.management.pauseStoppedMessage",
        confirmLabel: "desktop.daemon.lifecycle.pause",
      });
    }
    expect(pauseConfirmCopy(null, t).message).toBe("desktop.daemon.management.pauseStoppedMessage");
  });

  it("warns that a running daemon this session launched will stop", () => {
    expect(
      pauseConfirmCopy(
        { status: "running", ownedByDesktop: true } as Parameters<typeof pauseConfirmCopy>[0],
        t,
      ),
    ).toEqual({
      message: "desktop.daemon.management.pauseMessage",
      confirmLabel: "desktop.daemon.management.pauseAndStop",
    });
    expect(
      pauseConfirmCopy(
        { status: "running", ownedByDesktop: false } as Parameters<typeof pauseConfirmCopy>[0],
        t,
      ).message,
    ).toBe("desktop.daemon.lifecycle.pauseAttached");
  });
});
