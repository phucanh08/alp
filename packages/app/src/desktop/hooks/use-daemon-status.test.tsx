/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useIsBuiltInDaemonStopped } from "./use-daemon-status";

const desktop = vi.hoisted(() => ({
  localServerId: "local" as string | null,
  status: "stopped" as "starting" | "running" | "stopped" | "errored",
}));

vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => desktop.localServerId,
}));
vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcQueryErrorToast: () => undefined,
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => true,
  getDesktopDaemonStatus: async () => ({
    serverId: "local",
    status: desktop.status,
    listen: null,
    hostname: null,
    pid: null,
    home: "/tmp/alp-home",
    version: null,
    desktopManaged: false,
    ownedByDesktop: false,
    startedAt: null,
    error: null,
  }),
  getDesktopDaemonLogs: async () => ({ logPath: "/tmp/alp-home/daemon.log", contents: "" }),
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useIsBuiltInDaemonStopped", () => {
  beforeEach(() => {
    desktop.localServerId = "local";
    desktop.status = "stopped";
  });

  it("is true for the built-in daemon when the desktop reports it stopped", async () => {
    const { result } = renderHook(() => useIsBuiltInDaemonStopped("local"), { wrapper });
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("stays false while the built-in daemon should be running or failed to start", async () => {
    for (const status of ["running", "starting", "errored"] as const) {
      desktop.status = status;
      const { result } = renderHook(() => useIsBuiltInDaemonStopped("local"), { wrapper });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(result.current).toBe(false);
    }
  });

  it("is false for any other host, whatever the built-in daemon is doing", async () => {
    const { result } = renderHook(() => useIsBuiltInDaemonStopped("remote"), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toBe(false);
  });
});
