import { describe, expect, test } from "vitest";
import {
  NETWORK_CHANGE_RETRY_DELAYS_MS,
  NetworkChangeRetry,
  RELOAD_START_CHECK_MS,
  isNetworkChangedFailure,
} from "./network-change-retry";

const SSO = "https://sso.example.test/auth?SAMLRequest=secret&RelayState=more";

/** Timers the test fires by hand, and a guest that records what was asked of it. */
function harness(options: { currentUrl?: string | null } = {}) {
  const timers = new Map<number, { run: () => void; delayMs: number }>();
  let nextId = 1;
  const guest = {
    url: options.currentUrl === undefined ? SSO : options.currentUrl,
    reloads: 0,
    loading: false,
  };
  const stopped: Array<{ url: string; why: string }> = [];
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
    isLoading: () => guest.loading,
    onStopped: (url, why) => {
      stopped.push({ url, why });
    },
  });
  const fireNext = () => {
    const [id, timer] = [...timers.entries()][0] ?? [];
    if (id === undefined || !timer) throw new Error("no retry is scheduled");
    timers.delete(id);
    timer.run();
    return timer.delayMs;
  };
  return { retry, guest, timers, fireNext, stopped };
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
    const { retry, guest, timers, fireNext, stopped } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    retry.cancel();
    expect(timers.size).toBe(0);
    expect(guest.reloads).toBe(0);
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 1 });
    // Going elsewhere right after a reload drops the check on that reload too.
    fireNext();
    retry.cancel();
    expect(timers.size).toBe(0);
    expect(stopped).toEqual([]);
  });

  test("does not reload a tab that already shows another page, and says so", () => {
    const { retry, guest, fireNext, stopped } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    guest.url = "https://elsewhere.example.test/";
    fireNext();
    expect(guest.reloads).toBe(0);
    // The pane must not keep the tab loading for a try that never ran.
    expect(stopped).toEqual([{ url: SSO, why: "skipped" }]);
  });

  test("nothing runs once the tab has closed", () => {
    const { retry, guest, timers, fireNext, stopped } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    fireNext();
    retry.dispose();
    expect(timers.size).toBe(0);
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "unknown-method" });
    retry.reloadNow(SSO);
    expect(guest.reloads).toBe(1);
    expect(stopped).toEqual([]);
  });

  test("says so when a reload starts nothing, so the tab is never left blank or loading", () => {
    const { retry, guest, fireNext, stopped } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    fireNext();
    expect(guest.reloads).toBe(1);
    // Chromium ignores a reload that would send a form again: no load starts.
    expect(fireNext()).toBe(RELOAD_START_CHECK_MS);
    expect(stopped).toEqual([{ url: SSO, why: "ignored" }]);
  });

  test("stays quiet when the reload starts loading, even before the pane hears of it", () => {
    const heard = harness();
    heard.retry.onFailure({ url: SSO, method: "GET" });
    heard.fireNext();
    heard.retry.onLoadStarted();
    expect(heard.timers.size).toBe(0);
    expect(heard.stopped).toEqual([]);

    const notYetHeard = harness();
    notYetHeard.retry.onFailure({ url: SSO, method: "GET" });
    notYetHeard.fireNext();
    notYetHeard.guest.loading = true;
    notYetHeard.fireNext();
    expect(notYetHeard.stopped).toEqual([]);
  });

  test("a load that starts while a try waits drops the try, as when the agent goes Back", () => {
    const { retry, guest, timers } = harness();
    retry.onFailure({ url: SSO, method: "GET" });
    retry.onLoadStarted();
    expect(timers.size).toBe(0);
    expect(guest.reloads).toBe(0);
    // The count stays: the same page failing again is the next try.
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 2 });
  });

  test("Try again reloads at once with every try available again", () => {
    const { retry, guest, fireNext, stopped } = harness();
    for (let attempt = 1; attempt <= NETWORK_CHANGE_RETRY_DELAYS_MS.length; attempt += 1) {
      retry.onFailure({ url: SSO, method: "GET" });
      fireNext();
    }
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "exhausted" });

    retry.reloadNow(SSO);
    expect(guest.reloads).toBe(NETWORK_CHANGE_RETRY_DELAYS_MS.length + 1);
    retry.onLoadStarted();
    expect(retry.onFailure({ url: SSO, method: "GET" })).toEqual({ kind: "retrying", attempt: 1 });
    expect(stopped).toEqual([]);
  });

  test("Try again on a page Chromium will not reload says so", () => {
    const { retry, guest, fireNext, stopped } = harness();
    expect(retry.onFailure({ url: SSO, method: null })).toEqual({ kind: "unknown-method" });
    retry.reloadNow(SSO);
    expect(guest.reloads).toBe(1);
    expect(fireNext()).toBe(RELOAD_START_CHECK_MS);
    expect(stopped).toEqual([{ url: SSO, why: "ignored" }]);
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
