import { webContents as allWebContents, type WebContents } from "electron";
import { getBrowserPartition, parseBrowserPartition } from "../browser-partition.js";
import {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  buildBrowserPopupWebPreferences,
  decideBrowserWindowOpenRequest,
  isAllowedBrowserWebviewUrl,
  PendingBrowserWindowOpenRequests,
} from "./window-open.js";
import { AlpBrowserWebviewRegistry, type BrowserWorkspaceScope } from "./registry.js";

export {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  buildBrowserPopupWebPreferences,
  decideBrowserWindowOpenRequest,
  PendingBrowserWindowOpenRequests,
};
export type { BrowserWorkspaceScope };

const browserRegistry = new AlpBrowserWebviewRegistry();

interface BrowserWebContentsIdentity {
  readonly id: number;
  isDestroyed(): boolean;
}

interface RegisteredBrowserWebContents extends BrowserWebContentsIdentity {
  readonly hostWebContents: BrowserWebContentsIdentity | null;
  readonly session: object;
  once(event: "destroyed", listener: () => void): void;
}

interface AttachedBrowserRegistration extends BrowserWorkspaceScope {
  browserId: string;
  webContentsId: number;
}

interface RegisterAttachedBrowserInput extends AttachedBrowserRegistration {
  sender: BrowserWebContentsIdentity;
  partition: string;
  sessionFromPartition(partition: string): object;
  isAllowedHostSession?: (session: object) => boolean;
  findWebContents(webContentsId: number): RegisteredBrowserWebContents | null;
}

export function isAlpBrowserWebviewAttach(input: {
  src?: string;
  partition?: string;
  isAllowedHostPartition?: (partition: string) => boolean;
}): boolean {
  if (!isAllowedBrowserWebviewUrl(input.src)) {
    return false;
  }
  const parsed = parseBrowserPartition(input.partition);
  if (!parsed || !input.partition) {
    return false;
  }
  // A host-routed partition attaches only once main bound its session to the host proxy.
  return parsed.route === "local" || (input.isAllowedHostPartition?.(input.partition) ?? false);
}

/**
 * A guest page is transparent by default, so a page that sets no background showed its text on
 * Alp's own surface: black on black in a dark theme. With transparency off Chromium paints the
 * canvas a browser paints, white unless the page declares `color-scheme: dark`. The app keeps the
 * webview see-through while it has no page, so an empty tab or a failed load does not flash white.
 */
export function setOpaqueBrowserPageCanvas(webPreferences: { transparent?: boolean }): void {
  webPreferences.transparent = false;
}

export function listRegisteredAlpBrowserIds(): string[] {
  return browserRegistry.listBrowserIds();
}

export function getAlpBrowserWebviewRegistry(): AlpBrowserWebviewRegistry {
  return browserRegistry;
}

export function prepareAlpBrowserWebContents(contents: RegisteredBrowserWebContents): void {
  const webContentsId = contents.id;
  // Preserve Chromium throttling when the host window is hidden. Browser
  // residency and screenshot capture do not require a lifetime override.
  contents.once("destroyed", () => {
    browserRegistry.unregisterWebContents(webContentsId);
  });
}

export function registerAttachedAlpBrowser(input: RegisterAttachedBrowserInput): boolean {
  const serverId = input.serverId.trim();
  const workspaceId = input.workspaceId.trim();
  const browserId = input.browserId.trim();
  if (!serverId || !workspaceId || !browserId) {
    return false;
  }
  const guest = input.findWebContents(input.webContentsId);
  if (!guest || guest.isDestroyed() || guest.hostWebContents !== input.sender) {
    return false;
  }
  const parsed = parseBrowserPartition(input.partition);
  if (!parsed || guest.session !== input.sessionFromPartition(input.partition)) {
    return false;
  }
  if (parsed.route === "host") {
    const expectedPartition = getBrowserPartition({ kind: "host", serverId }, parsed.profileSlug);
    if (
      input.partition !== expectedPartition ||
      !(input.isAllowedHostSession?.(guest.session) ?? false)
    ) {
      return false;
    }
  }

  browserRegistry.registerWebContents({
    webContentsId: input.webContentsId,
    browserId,
    hostWebContentsId: input.sender.id,
  });
  browserRegistry.registerWorkspace({
    browserId,
    serverId,
    workspaceId,
  });
  return true;
}

export function getAlpBrowserIdForWebContents(
  contents: BrowserWebContentsIdentity | null,
): string | null {
  if (!contents || contents.isDestroyed()) {
    return null;
  }
  return browserRegistry.getBrowserIdForWebContents(contents.id);
}

export function unregisterAlpBrowser(browserId: string): void {
  browserRegistry.unregisterBrowser(browserId);
}

export function unregisterAlpBrowserFromHost(hostWebContentsId: number, browserId: string): void {
  browserRegistry.unregisterBrowserFromHost(hostWebContentsId, browserId);
}

export function unregisterAlpBrowserHost(hostWebContentsId: number): void {
  browserRegistry.unregisterHostWebContents(hostWebContentsId);
}

export function getAlpBrowserScope(browserId: string): BrowserWorkspaceScope | null {
  return browserRegistry.getScope(browserId);
}

export function listRegisteredAlpBrowserIdsForWorkspace(scope: BrowserWorkspaceScope): string[] {
  return browserRegistry.listBrowserIdsForWorkspace(scope);
}

export function setWorkspaceActiveAlpBrowserId(input: {
  hostWebContentsId: number;
  serverId: string;
  workspaceId: string;
  browserId: string | null;
}): void {
  browserRegistry.setWorkspaceActiveBrowser(input);
}

export function getWorkspaceActiveAlpBrowserId(scope: BrowserWorkspaceScope): string | null {
  return browserRegistry.getMostRecentActiveBrowserIdForWorkspace(scope);
}

export function getWorkspaceActiveAlpBrowserIdForHostWindow(
  scope: BrowserWorkspaceScope,
  hostWebContentsId: number,
): string | null {
  return browserRegistry.getActiveBrowserIdForWorkspaceInHostWindow(hostWebContentsId, scope);
}

export function getAlpBrowserWebContentsForHostWindow(
  browserId: string,
  hostWebContentsId: number,
): WebContents | null {
  const contentsId = browserRegistry.getWebContentsIdForBrowserInHostWindow(
    hostWebContentsId,
    browserId,
  );
  if (contentsId === null) {
    return null;
  }
  const contents = allWebContents.fromId(contentsId);
  if (contents && !contents.isDestroyed()) {
    return contents;
  }
  browserRegistry.unregisterWebContents(contentsId);
  return null;
}

export function getActiveAlpBrowserWebContentsForHostWindow(
  hostWebContentsId: number,
): WebContents | null {
  const browserId = browserRegistry.getActiveBrowserIdForHostWindow(hostWebContentsId);
  if (!browserId) {
    return null;
  }
  const contentsId = browserRegistry.getWebContentsIdForBrowserInHostWindow(
    hostWebContentsId,
    browserId,
  );
  if (contentsId === null) {
    return null;
  }
  const contents = allWebContents.fromId(contentsId);
  if (contents && !contents.isDestroyed()) {
    return contents;
  }
  browserRegistry.unregisterWebContents(contentsId);
  return null;
}

function preventUnsafeBrowserWebviewNavigation(
  event: { preventDefault: () => void },
  url: string | undefined,
): void {
  if (!isAllowedBrowserWebviewUrl(url)) {
    event.preventDefault();
  }
}

export function registerBrowserWebviewNavigationGuards(contents: WebContents): void {
  contents.on("will-navigate", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
  contents.on("will-frame-navigate", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
  contents.on("will-redirect", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
}
