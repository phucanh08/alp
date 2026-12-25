import { describe, expect, test } from "vitest";
import {
  NETWORK_CHANGE_RETRY_DELAYS_MS,
  NetworkChangeRetry,
  isNetworkChangedFailure,
} from "./network-change-retry";

const SSO = "https://sso.example.test/auth?SAMLRequest=secret&RelayState=more";

/** Timers the test fires by hand, and a guest that records what was asked of it. */
function harness(options: { currentUrl?: string | null } = {}) {
  const timers = new Map<number, { run: () => void; delayMs: number }>();
  let nextId = 1;
  const guest = { url: options.currentUrl === undefined ? SSO : options.currentUrl, reloads: 0 };
  const retry = new NetworkChangeRetry({
    schedule: (run, delayMs) => {
      const id = nextId++;
      timers.set(id, { run, delayMs });
      return id;
    },
    cancel: (id) => {
      timers.delete(id as number);
    },
    currentUrl: () => guest.url,
    reload: () => {
      guest.reloads += 1;
    },
  });
  const fireNext = () => {
    const [id, timer] = [...timers.entries()][0] ?? [];
    if (id === undefined || !timer) throw new Error("no retry is scheduled");
    timers.delete(id);
    timer.run();
    return timer.delayMs;
  };
  return { retry, guest, timers, fireNext };
}

describe("isNetworkChangedFailure", () => {
  test("is a main-frame ERR_NETWORK_CHANGED on a web URL, and nothing else", () => {
    expect(isNetworkChangedFailure({ errorCode: -21, isMainFrame: true, validatedURL: SSO })).toBe(
      true,
    );
    expect(isNetworkChangedFailure({ errorCode: -21, isMainFrame: false, validatedURL: SSO })).toBe(
      false,
    );
    expect(isNetworkChangedFailure({ errorCode: -102, isMainFrame: true, validatedURL: SSO })).toBe(
      false,
    );
    expect(
      isNetworkChangedFailure({ errorCode: -21, isMainFrame: true, validatedURL: "about:blank" }),
    ).toBe(false);
  });
});

describe("NetworkChangeRetry", () => {
  test("reloads a GET page after a short wait and starts over once it loads", () => {
    const { retry, guest, fireNext } = harness();
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 1 });
    expect(guest.reloads).toBe(0);
    expect(fireNext()).toBe(NETWORK_CHANGE_RETRY_DELAYS_MS[0]);
    expect(guest.reloads).toBe(1);

    retry.onLoaded();
    // A later network change on the same page gets the full set of tries again.
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 1 });
  });

  test("stops after the last try and says so", () => {
    const { retry, guest, fireNext } = harness();
    for (let attempt = 1; attempt <= NETWORK_CHANGE_RETRY_DELAYS_MS.length; attempt += 1) {
      expect(retry.onFailure({ url: SSO, method: "get" })).toEqual({ kind: "retrying", attempt });
      fireNext();
    }
    expect(guest.reloads).toBe(NETWORK_CHANGE_RETRY_DELAYS_MS.length);
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "exhausted" });
  });

  test("never sends a form again, and never retries when the method is unknown", () => {
    const { retry, guest, timers } = harness();
    expect(retry.onFailure({ url: SSO, method: "POST" })).toEqual({ kind: "form-not-resent" });
    expect(retry.onFailure({ url: SSO, method: null })).toEqual({ kind: "unknown-method" });
    expect(timers.size).toBe(0);
    expect(guest.reloads).toBe(0);
  });

  test("drops a scheduled try when the user goes elsewhere, and counts afresh", () => {
    const { retry, guest, timers } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    retry.cancel();
    expect(timers.size).toBe(0);
    expect(guest.reloads).toBe(0);
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 1 });
  });

  test("does not reload a tab that already shows another page or has closed", () => {
    const moved = harness();
    moved.retry.onFailure({ url: SSO, method: "GET" });
    moved.guest.url = "https://elsewhere.example.test/";
    moved.fireNext();
    expect(moved.guest.reloads).toBe(0);

    const closed = harness();
    closed.retry.onFailure({ url: SSO, method: "GET" });
    closed.retry.dispose();
    expect(closed.timers.size).toBe(0);
    expect(closed.retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "unknown-method" });
    expect(closed.guest.reloads).toBe(0);
  });

  test("a failure on another URL starts its own count", () => {
    const { retry, fireNext } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    fireNext();
    retry.onFailure({ url: SSO, method: "GET" });
    fireNext();
    expect(retry.onFailure({ url: "https://pam.example.test/", method: "GET" })).toEqual({
      kind: "retrying",
      attempt: 1,
    });
  });
});
