export const BROWSER_LOAD_FAILURE_CHANNEL = "alp:browser:get-load-failure";

/** The request behind a guest's last failed main-frame load, as the network layer saw it. */
export interface BrowserLoadFailure {
  url: string;
  /** The request method after any redirect: a 302 from a POST is a GET by then. */
  method: string;
  /** Chromium's error name, such as `net::ERR_NETWORK_CHANGED`. */
  error: string;
}

/** The fields of Electron's `OnErrorOccurredListenerDetails` this reads. */
interface ErrorOccurredDetails {
  url: string;
  method: string;
  error: string;
  resourceType: string;
  webContentsId?: number;
}

/** The parts of an Electron `Session` this needs. */
export interface LoadFailureSession {
  webRequest: {
    onErrorOccurred(
      filter: { urls: string[]; types: Array<"mainFrame"> },
      listener: (details: ErrorOccurredDetails) => void,
    ): void;
  };
}

/** The parts of a guest's `WebContents` this needs. */
export interface LoadFailureGuestContents {
  readonly id: number;
  readonly session: LoadFailureSession;
  on(
    event: "did-start-navigation",
    listener: (event: { isMainFrame: boolean; isSameDocument: boolean }) => void,
  ): unknown;
  once(event: "destroyed", listener: () => void): unknown;
}

interface IpcInvokeRegistry {
  handle(
    channel: string,
    listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown,
  ): void;
}

function readBrowserId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Remembers the request behind each browser guest's last failed main-frame load, so the pane can
 * tell a page it may reload (GET) from a form submission it must not send again. `did-fail-load`
 * carries no method; the network layer does, and reports it before `did-fail-load` reaches the
 * pane. A session holds one `onErrorOccurred` listener, so this owns that event for the browser
 * sessions; it only observes and never changes a request.
 */
export function createBrowserLoadFailureTracker(options: {
  /** Resolves a browser id only when the caller's window owns that guest. */
  findBrowserGuest(browserId: string, hostWebContentsId: number): { readonly id: number } | null;
}) {
  const failures = new Map<number, BrowserLoadFailure>();
  const tracked = new Set<number>();
  const watchedSessions = new WeakSet<object>();

  const watchSession = (session: LoadFailureSession): void => {
    if (watchedSessions.has(session)) {
      return;
    }
    watchedSessions.add(session);
    session.webRequest.onErrorOccurred(
      { urls: ["http://*/*", "https://*/*"], types: ["mainFrame"] },
      (details) => {
        if (details.resourceType !== "mainFrame" || typeof details.webContentsId !== "number") {
          return;
        }
        // Only enrolled guests are tracked; another contents on the session is not ours.
        if (!tracked.has(details.webContentsId)) {
          return;
        }
        failures.set(details.webContentsId, {
          url: details.url,
          method: details.method,
          error: details.error,
        });
      },
    );
  };

  /** Call for each Alp browser guest once it is attached. */
  const enroll = (contents: LoadFailureGuestContents): void => {
    const contentsId = contents.id;
    tracked.add(contentsId);
    watchSession(contents.session);
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        failures.delete(contentsId);
      }
    });
    contents.once("destroyed", () => {
      tracked.delete(contentsId);
      failures.delete(contentsId);
    });
  };

  const getFailure = (
    hostWebContentsId: number,
    rawBrowserId: unknown,
  ): BrowserLoadFailure | null => {
    const browserId = readBrowserId(rawBrowserId);
    const guest = browserId ? options.findBrowserGuest(browserId, hostWebContentsId) : null;
    return guest ? (failures.get(guest.id) ?? null) : null;
  };

  const registerIpc = (ipc: IpcInvokeRegistry): void => {
    ipc.handle(BROWSER_LOAD_FAILURE_CHANNEL, (event, browserId) =>
      getFailure(event.sender.id, browserId),
    );
  };

  return { enroll, getFailure, registerIpc };
}
