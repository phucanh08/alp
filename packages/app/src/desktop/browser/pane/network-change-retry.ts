// Chromium's ERR_NETWORK_CHANGED (net/base/net_error_list.h): the network changed while the
// request was in flight, as when a VPN connects or Wi-Fi switches during a sign-in redirect.
export const ERR_NETWORK_CHANGED = -21;

/** How long each automatic try waits; one entry per try. */
export const NETWORK_CHANGE_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];

/**
 * How long after a reload the tab must be loading. Chromium ignores a reload that would send a
 * form again and starts nothing, so a tab still idle by then would stay blank.
 */
export const RELOAD_START_CHECK_MS = 500;

export function isNetworkChangedFailure(details: {
  errorCode?: unknown;
  isMainFrame?: unknown;
  validatedURL?: unknown;
}): boolean {
  if (details.isMainFrame === false || details.errorCode !== ERR_NETWORK_CHANGED) {
    return false;
  }
  if (typeof details.validatedURL !== "string") {
    return false;
  }
  try {
    const protocol = new URL(details.validatedURL).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * What the pane does with one network-change failure:
 * - `retrying`: a reload is scheduled; the pane keeps loading.
 * - `exhausted`: every try failed; the pane explains and offers Try again.
 * - `form-not-resent`: the page was a form submission, which is never sent again by itself.
 * - `unknown-method`: the pane cannot tell GET from POST, so it does not guess.
 */
export type NetworkChangeOutcome =
  | { kind: "retrying"; attempt: number }
  | { kind: "exhausted" }
  | { kind: "form-not-resent" }
  | { kind: "unknown-method" };

export interface NetworkChangeRetryDeps {
  schedule(run: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
  /** The guest's current URL; null once it is gone. */
  currentUrl(): string | null;
  /**
   * Reloads the failed entry. Chromium reloads a failed GET with GET, and ignores a reload of a
   * failed POST rather than send the form again, so a reload never turns a form into a GET.
   */
  reload(): void;
  /** Whether the guest is loading now. */
  isLoading(): boolean;
  /**
   * The tries ended with no load for the pane to show: `ignored` when a reload started nothing,
   * `skipped` when the tab no longer showed the failed URL as its try came up.
   */
  onStopped(url: string, why: "ignored" | "skipped"): void;
}

/**
 * Automatic reloads after `ERR_NETWORK_CHANGED`, for one browser tab. Only a page main saw
 * requested with GET is reloaded, a few times with growing waits. The count starts over when a
 * page loads, when the user goes elsewhere (`cancel`), or when another URL fails. Every reload is
 * checked: one that starts nothing is reported, so the tab is never left blank or loading.
 */
export class NetworkChangeRetry {
  private url: string | null = null;
  private attempts = 0;
  /** The try waiting to reload. */
  private pending: unknown = null;
  /** The check that a reload started loading. */
  private check: unknown = null;
  private disposed = false;

  constructor(private readonly deps: NetworkChangeRetryDeps) {}

  onFailure(input: { url: string; method: string | null }): NetworkChangeOutcome {
    this.clearTimers();
    if (this.disposed || input.method === null) {
      return { kind: "unknown-method" };
    }
    if (input.method.toUpperCase() !== "GET") {
      return { kind: "form-not-resent" };
    }
    if (this.url !== input.url) {
      this.url = input.url;
      this.attempts = 0;
    }
    const delayMs = NETWORK_CHANGE_RETRY_DELAYS_MS[this.attempts];
    if (delayMs === undefined) {
      return { kind: "exhausted" };
    }
    this.attempts += 1;
    const url = input.url;
    this.pending = this.deps.schedule(() => {
      this.pending = null;
      if (this.disposed) {
        return;
      }
      // A load that started meanwhile already dropped this try, so another URL here means the
      // tab cannot be matched to the failed page: explain rather than reload something else.
      if (this.deps.currentUrl() !== url) {
        this.deps.onStopped(url, "skipped");
        return;
      }
      this.reloadAndCheck(url);
    }, delayMs);
    return { kind: "retrying", attempt: this.attempts };
  }

  /** The user's Try again: reloads now, with every automatic try available again. */
  reloadNow(url: string): void {
    if (this.disposed) {
      return;
    }
    this.reset();
    this.reloadAndCheck(url);
  }

  /**
   * A load began. A waiting try is dropped, since something else is loading (the agent's Back,
   * a keyboard reload). The count stays, so a reload that fails again is the next try.
   */
  onLoadStarted(): void {
    this.clearTimers();
  }

  /** A page finished loading: the next network change gets every try again. */
  onLoaded(): void {
    this.reset();
  }

  /** The user went elsewhere (typed a URL, Back, Forward, Stop, a link): drop the waiting try. */
  cancel(): void {
    this.reset();
  }

  /** The tab closed. Nothing runs after this. */
  dispose(): void {
    this.reset();
    this.disposed = true;
  }

  private reloadAndCheck(url: string): void {
    this.deps.reload();
    this.check = this.deps.schedule(() => {
      this.check = null;
      if (!this.disposed && !this.deps.isLoading()) {
        this.deps.onStopped(url, "ignored");
      }
    }, RELOAD_START_CHECK_MS);
  }

  private reset(): void {
    this.clearTimers();
    this.url = null;
    this.attempts = 0;
  }

  private clearTimers(): void {
    if (this.pending !== null) {
      this.deps.cancel(this.pending);
      this.pending = null;
    }
    if (this.check !== null) {
      this.deps.cancel(this.check);
      this.check = null;
    }
  }
}
