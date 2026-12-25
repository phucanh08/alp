import { describe, expect, test } from "vitest";
import {
  BROWSER_LOAD_FAILURE_CHANNEL,
  createBrowserLoadFailureTracker,
  type LoadFailureGuestContents,
  type LoadFailureSession,
} from "./index.js";

type ErrorListener = Parameters<LoadFailureSession["webRequest"]["onErrorOccurred"]>[1];

function fakeSession() {
  const listeners: ErrorListener[] = [];
  const filters: unknown[] = [];
  const session: LoadFailureSession = {
    webRequest: {
      onErrorOccurred(filter, listener) {
        filters.push(filter);
        listeners.push(listener);
      },
    },
  };
  const fail = (details: { webContentsId?: number; url: string; method: string; error?: string }) =>
    listeners.at(-1)?.({
      resourceType: "mainFrame",
      error: "net::ERR_NETWORK_CHANGED",
      ...details,
    });
  return { session, listeners, filters, fail };
}

function fakeGuest(id: number, session: LoadFailureSession) {
  const navigations: Array<(event: { isMainFrame: boolean; isSameDocument: boolean }) => void> = [];
  let destroyed: (() => void) | null = null;
  const contents: LoadFailureGuestContents = {
    id,
    session,
    on: (_event, listener) => navigations.push(listener),
    once: (_event, listener) => {
      destroyed = listener;
    },
  };
  return {
    contents,
    navigate: (isMainFrame = true, isSameDocument = false) =>
      navigations.forEach((listener) => listener({ isMainFrame, isSameDocument })),
    destroy: () => destroyed?.(),
  };
}

const SSO = "https://sso.example.test/auth?SAMLRequest=secret";

describe("browser load failure tracker", () => {
  test("tells the owning window the method of its guest's failed main-frame load", () => {
    const { session, fail, filters } = fakeSession();
    const tracker = createBrowserLoadFailureTracker({
      findBrowserGuest: (browserId, hostId) =>
        browserId === "browser-1" && hostId === 10 ? { id: 7 } : null,
    });
    const guest = fakeGuest(7, session);
    tracker.enroll(guest.contents);
    expect(filters).toEqual([{ urls: ["http://*/*", "https://*/*"], types: ["mainFrame"] }]);

    fail({ webContentsId: 7, url: SSO, method: "GET" });
    expect(tracker.getFailure(10, "browser-1")).toEqual({
      url: SSO,
      method: "GET",
      error: "net::ERR_NETWORK_CHANGED",
    });
    // Another window cannot read it, and an unknown id reads nothing.
    expect(tracker.getFailure(11, "browser-1")).toBeNull();
    expect(tracker.getFailure(10, "browser-2")).toBeNull();
  });

  test("forgets the failure when the guest navigates again or is destroyed", () => {
    const { session, fail } = fakeSession();
    const tracker = createBrowserLoadFailureTracker({ findBrowserGuest: () => ({ id: 7 }) });
    const guest = fakeGuest(7, session);
    tracker.enroll(guest.contents);

    fail({ webContentsId: 7, url: SSO, method: "POST" });
    guest.navigate(true, true);
    expect(tracker.getFailure(1, "b")?.method).toBe("POST");
    guest.navigate(false);
    expect(tracker.getFailure(1, "b")?.method).toBe("POST");
    guest.navigate();
    expect(tracker.getFailure(1, "b")).toBeNull();

    fail({ webContentsId: 7, url: SSO, method: "GET" });
    guest.destroy();
    expect(tracker.getFailure(1, "b")).toBeNull();
  });

  test("ignores contents it did not enroll and installs one listener per session", () => {
    const { session, listeners, fail } = fakeSession();
    const tracker = createBrowserLoadFailureTracker({ findBrowserGuest: () => ({ id: 9 }) });
    tracker.enroll(fakeGuest(7, session).contents);
    tracker.enroll(fakeGuest(8, session).contents);
    expect(listeners).toHaveLength(1);
    fail({ webContentsId: 9, url: SSO, method: "GET" });
    fail({ url: SSO, method: "GET" });
    expect(tracker.getFailure(1, "b")).toBeNull();
  });

  test("answers the pane over its IPC channel", () => {
    const { session, fail } = fakeSession();
    const tracker = createBrowserLoadFailureTracker({ findBrowserGuest: () => ({ id: 7 }) });
    tracker.enroll(fakeGuest(7, session).contents);
    fail({ webContentsId: 7, url: SSO, method: "GET" });
    const handlers = new Map<
      string,
      (event: { sender: { id: number } }, ...args: unknown[]) => unknown
    >();
    tracker.registerIpc({ handle: (channel, listener) => handlers.set(channel, listener) });
    expect(handlers.get(BROWSER_LOAD_FAILURE_CHANNEL)?.({ sender: { id: 1 } }, "b")).toMatchObject({
      method: "GET",
    });
  });
});
