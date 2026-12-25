// Chromium's ERR_NETWORK_CHANGED (net/base/net_error_list.h): the network changed while the
// request was in flight, as when a VPN connects or Wi-Fi switches during a sign-in redirect.
export const ERR_NETWORK_CHANGED = -21;

/** How long each automatic try waits; one entry per try. */
export const NETWORK_CHANGE_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];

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
   * Reloads the failed entry. Chromium reloads a failed GET with GET and does not send a failed
   * POST again, so a reload can never turn a form submission into a GET.
   */
  reload(): void;
}

/**
 * Automatic reloads after `ERR_NETWORK_CHANGED`, for one browser tab. Only a page main saw
 * requested with GET is reloaded, a few times with growing waits. The count starts over when a
 * page loads, when the user goes elsewhere (`cancel`), or when another URL fails.
 */
export class NetworkChangeRetry {
  private url: string | null = null;
  private attempts = 0;
  private pending: unknown = null;
  private disposed = false;

  constructor(private readonly deps: NetworkChangeRetryDeps) {}

  onFailure(input: { url: string; method: string | null }): NetworkChangeOutcome {
    this.clearPending();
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
      // The tab went to another page, or closed, while this try waited.
      if (this.disposed || this.deps.currentUrl() !== url) {
        return;
      }
      this.deps.reload();
    }, delayMs);
    return { kind: "retrying", attempt: this.attempts };
  }

  /** A page finished loading: the next network change gets every try again. */
  onLoaded(): void {
    this.clearPending();
    this.url = null;
    this.attempts = 0;
  }

  /** The user went elsewhere (typed a URL, Back, Forward, Stop, a link): drop the waiting try. */
  cancel(): void {
    this.onLoaded();
  }

  /** The tab closed. Nothing runs after this. */
  dispose(): void {
    this.onLoaded();
    this.disposed = true;
  }

  private clearPending(): void {
    if (this.pending !== null) {
      this.deps.cancel(this.pending);
      this.pending = null;
    }
  }
}
