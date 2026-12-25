import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";
import type { HostTransportSpec } from "@alp/protocol/host-target";
import type { AlpInternalLinkTarget } from "@alp/protocol/internal-link";
import type { BrowserProxyStatusSnapshot } from "./features/browser-proxy/index.js";
import type { DesktopWindowChromeMode } from "./window/chrome.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.alpDesktop undefined (the 0.1.108 regression, #2103). Keep this literal in sync
// with ALP_BROWSER_PROFILE_PARTITION in features/browser-profile.ts; preload-sandbox.test.ts
// guards both the no-local-import rule and this drift. Type-only imports are fine (erased at emit).
const ALP_BROWSER_PROFILE_PARTITION = "persist:alp-browser";

type EventHandler = (payload: unknown) => void;

function readArgValue(prefix: string): string | undefined {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function readWindowChromeMode(): DesktopWindowChromeMode {
  const prefix = "--alp-window-chrome-mode=";
  const value = process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  if (value === "native-mac" || value === "custom-windows" || value === "custom-linux") {
    return value;
  }
  // COMPAT(windowChromeMode): added in v0.5.3; remove after 2026-11-25.
  if (process.platform === "darwin") return "native-mac";
  return process.platform === "linux" ? "custom-linux" : "custom-windows";
}

interface AttachedBrowserRegistration {
  partition: string;
  browserId: string;
  serverId: string;
  workspaceId: string;
  webContentsId: number;
}

contextBridge.exposeInMainWorld("alpDesktop", {
  platform: process.platform,
  deviceName: readArgValue("--alp-device-name="),
  osVersion: readArgValue("--alp-os-version="),
  windowChromeMode: readWindowChromeMode(),
  browserHostLabel: readArgValue("--alp-browser-host-label="),
  browserHostInstanceId: readArgValue("--alp-browser-host-instance-id="),
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("alp:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("alp:get-pending-open-project") as Promise<string | null>,
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("alp:agent-navigation:ready") as Promise<AlpInternalLinkTarget | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`alp:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`alp:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("alp:window:openNew", options),
    getCurrentWindow: () => ({
      minimize: () => ipcRenderer.invoke("alp:window:minimize"),
      close: () => ipcRenderer.invoke("alp:window:close"),
      toggleMaximize: () => ipcRenderer.invoke("alp:window:toggleMaximize"),
      isMaximized: () => ipcRenderer.invoke("alp:window:isMaximized"),
      setFullscreen: (fullscreen: boolean) =>
        ipcRenderer.invoke("alp:window:setFullscreen", fullscreen),
      isFullscreen: () => ipcRenderer.invoke("alp:window:isFullscreen"),
      updateChrome: (update: { backgroundColor?: string; trafficLightOffsetY?: number }) =>
        ipcRenderer.invoke("alp:window:updateChrome", update),
      onResized: (handler: EventHandler): (() => void) => {
        const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
          handler(payload);
        };
        ipcRenderer.on("alp:window:resized", listener);
        return () => {
          ipcRenderer.removeListener("alp:window:resized", listener);
        };
      },
      setBadgeCount: (count?: number) => ipcRenderer.invoke("alp:window:setBadgeCount", count),
    }),
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("alp:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("alp:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) => ipcRenderer.invoke("alp:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("alp:notification:isSupported"),
    sendNotification: (payload: { title: string; body?: string; data?: Record<string, unknown> }) =>
      ipcRenderer.invoke("alp:notification:send", payload),
  },
  permissions: {
    getMicrophoneAccessStatus: () =>
      ipcRenderer.invoke("alp:permissions:getMicrophoneAccessStatus") as Promise<string | null>,
    openSystemSettings: (pane: "notifications" | "microphone") =>
      ipcRenderer.invoke("alp:permissions:openSystemSettings", pane) as Promise<boolean>,
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("alp:opener:openUrl", url),
    listAllowedProtocols: () =>
      ipcRenderer.invoke("alp:opener:listAllowedProtocols") as Promise<string[]>,
    resetAllowedProtocols: () =>
      ipcRenderer.invoke("alp:opener:resetAllowedProtocols") as Promise<void>,
  },
  editor: {
    listTargets: (input?: { workspacePath?: string }) =>
      ipcRenderer.invoke("alp:editor:listTargets", input),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("alp:editor:openTarget", input),
    openDefaultApp: (input: { path: string }) =>
      ipcRenderer.invoke("alp:editor:openDefaultApp", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("alp:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("alp:menu:set-capturing-shortcut", capturing),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("alp:browser:set-shortcut-policy", input),
    profilePartition: ALP_BROWSER_PROFILE_PARTITION,
    listProfiles: () => ipcRenderer.invoke("alp:browser:list-profiles"),
    createProfile: (input: unknown) => ipcRenderer.invoke("alp:browser:create-profile", input),
    renameProfile: (input: unknown) => ipcRenderer.invoke("alp:browser:rename-profile", input),
    removeProfile: (input: unknown) => ipcRenderer.invoke("alp:browser:remove-profile", input),
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("alp:browser:register-attached", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("alp:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: {
      serverId: string;
      workspaceId: string;
      browserId: string | null;
    }) => ipcRenderer.invoke("alp:browser:set-workspace-active-browser", input),
    focus: (browserId: string) => ipcRenderer.invoke("alp:browser:focus", browserId),
    openDevTools: (browserId: string) => ipcRenderer.invoke("alp:browser:open-devtools", browserId),
    getCertificateWarning: (browserId: string) =>
      ipcRenderer.invoke("alp:browser:get-certificate-warning", browserId),
    allowCertificate: (input: { browserId: string; url: string }) =>
      ipcRenderer.invoke("alp:browser:allow-certificate", input),
    getCertificateStatus: (browserId: string) =>
      ipcRenderer.invoke("alp:browser:get-certificate-status", browserId),
    getLoadFailure: (browserId: string) =>
      ipcRenderer.invoke("alp:browser:get-load-failure", browserId),
    clearProfile: (input?: {
      slug?: string;
      legacyBrowserIds?: string[];
      hostServerIds?: string[];
    }) => ipcRenderer.invoke("alp:browser:clear-profile", input),
    ensureHostProxy: (input: {
      serverId: string;
      target: HostTransportSpec;
      profileSlug?: string;
      forceReconnect?: boolean;
    }) =>
      ipcRenderer.invoke(
        "alp:browser-proxy:ensure-host",
        input,
      ) as Promise<BrowserProxyStatusSnapshot>,
    updateHostProxyTarget: (input: { serverId: string; target: HostTransportSpec }) =>
      ipcRenderer.invoke("alp:browser-proxy:update-target", input),
    getHostProxyStatus: (serverId: string) =>
      ipcRenderer.invoke(
        "alp:browser-proxy:get-status",
        serverId,
      ) as Promise<BrowserProxyStatusSnapshot | null>,
    releaseHostProxy: (serverId: string) =>
      ipcRenderer.invoke("alp:browser-proxy:release-host", serverId),
    deliverProxyTicket: (input: { requestId: string; ticket?: string; error?: string }) =>
      ipcRenderer.invoke("alp:browser-proxy:deliver-ticket", input),
    executeAutomationCommand: (
      request: Record<string, unknown>,
      context: { serverId: string; uploadRoot: string | null },
    ) => ipcRenderer.invoke("alp:browser:execute-automation-command", request, context),
    acknowledgeFocusGuard: (input: { token: string; composing: boolean }) =>
      ipcRenderer.send("alp:browser:focus-guard-ready", input),
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("alp:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("alp:browser:copy-element", payload),
  },
});
