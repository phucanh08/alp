import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import {
  BrowserCertificateTrust,
  type BrowserCertificateDecision,
  type BrowserCertificateWarning,
  type InspectedCertificate,
} from "./policy.js";

export {
  BrowserCertificateTrust,
  describeCertificateProblems,
  isLoopbackHostname,
  isOverridableCertificateError,
  type BrowserCertificateProblem,
  type BrowserCertificateWarning,
} from "./policy.js";

export const BROWSER_CERTIFICATE_WARNING_CHANNEL = "alp:browser:get-certificate-warning";
export const BROWSER_CERTIFICATE_ALLOW_CHANNEL = "alp:browser:allow-certificate";
export const BROWSER_CERTIFICATE_STATUS_CHANNEL = "alp:browser:get-certificate-status";

/** The parts of Electron's `Certificate` main reads. */
export interface ElectronCertificateLike {
  data: string;
  fingerprint: string;
  issuerName: string;
  subjectName: string;
  validStart: number;
  validExpiry: number;
}

type CertificateErrorListener = (
  event: { preventDefault(): void },
  url: string,
  error: string,
  certificate: ElectronCertificateLike,
  callback: (isTrusted: boolean) => void,
  isMainFrame: boolean,
) => void;

export interface CertificateGuestContents {
  readonly id: number;
  readonly session: object;
  on(event: "certificate-error", listener: CertificateErrorListener): unknown;
  on(
    event: "did-start-navigation",
    listener: (event: { isMainFrame: boolean; isSameDocument: boolean }) => void,
  ): unknown;
  once(event: "destroyed", listener: () => void): unknown;
}

export interface CertificateBrowserGuest {
  readonly id: number;
  getURL(): string;
  loadURL(url: string): Promise<void>;
}

interface IpcInvokeRegistry {
  handle(
    channel: string,
    listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown,
  ): void;
}

export interface BrowserCertificateStatus {
  certificateBypassed: boolean;
}

export function inspectElectronCertificate(
  certificate: ElectronCertificateLike,
  url: string,
): InspectedCertificate {
  let parsed: X509Certificate | null = null;
  try {
    parsed = new X509Certificate(certificate.data);
  } catch {
    parsed = null;
  }
  return {
    fingerprint: certificate.fingerprint,
    validStart: certificate.validStart,
    validExpiry: certificate.validExpiry,
    selfSigned: parsed
      ? parsed.checkIssued(parsed)
      : certificate.issuerName === certificate.subjectName,
    matchesHostname: parsed ? certificateMatchesHost(parsed, url) : true,
  };
}

function certificateMatchesHost(certificate: X509Certificate, url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return true;
  }
  if (isIP(hostname) !== 0) {
    return certificate.checkIP(hostname) !== undefined;
  }
  return certificate.checkHost(hostname) !== undefined;
}

function readBrowserId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function createBrowserCertificateController(options: {
  /** Resolves a browser id only when the caller's window owns that guest. */
  findBrowserGuest(browserId: string, hostWebContentsId: number): CertificateBrowserGuest | null;
  onDecision?: (details: {
    contentsId: number;
    url: string;
    error: string;
    isMainFrame: boolean;
    decision: BrowserCertificateDecision;
  }) => void;
  onLoadError?: (error: unknown) => void;
  /** Whether the session reaches the network through a host's browser proxy. */
  isRemoteRoutedSession?: (session: object) => boolean;
  trust?: BrowserCertificateTrust<object>;
}) {
  const trust = options.trust ?? new BrowserCertificateTrust<object>();

  /** Call only for Alp browser guests and their popups. Any other contents keeps the default deny. */
  const enroll = (contents: CertificateGuestContents, scope: object = contents.session): void => {
    const contentsId = contents.id;
    trust.enroll(contentsId, scope, {
      remoteRouted: options.isRemoteRoutedSession?.(scope) ?? false,
    });
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        trust.clearWarning(contentsId);
      }
    });
    contents.on("certificate-error", (event, url, error, certificate, callback, isMainFrame) => {
      event.preventDefault();
      const decision = trust.decide({
        contentsId,
        url,
        error,
        isMainFrame,
        certificate: inspectElectronCertificate(certificate, url),
      });
      options.onDecision?.({ contentsId, url, error, isMainFrame, decision });
      callback(decision.kind === "allow");
    });
    contents.once("destroyed", () => {
      trust.release(contentsId);
    });
  };

  const getWarning = (
    hostWebContentsId: number,
    rawBrowserId: unknown,
  ): BrowserCertificateWarning | null => {
    const browserId = readBrowserId(rawBrowserId);
    const guest = browserId ? options.findBrowserGuest(browserId, hostWebContentsId) : null;
    return guest ? trust.getWarning(guest.id, guest.getURL()) : null;
  };

  const allow = (hostWebContentsId: number, rawInput: unknown): boolean => {
    if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
      return false;
    }
    const input = rawInput as Record<string, unknown>;
    const browserId = readBrowserId(input.browserId);
    if (!browserId || typeof input.url !== "string") {
      return false;
    }
    const guest = options.findBrowserGuest(browserId, hostWebContentsId);
    if (!guest) {
      return false;
    }
    const url = trust.allowPending(guest.id, input.url);
    if (!url) {
      return false;
    }
    void guest.loadURL(url).catch((error: unknown) => {
      options.onLoadError?.(error);
    });
    return true;
  };

  const getStatus = (
    hostWebContentsId: number,
    rawBrowserId: unknown,
  ): BrowserCertificateStatus | null => {
    const browserId = readBrowserId(rawBrowserId);
    const guest = browserId ? options.findBrowserGuest(browserId, hostWebContentsId) : null;
    if (!guest) {
      return null;
    }
    return { certificateBypassed: trust.isCertificateBypassed(guest.id, guest.getURL()) };
  };

  const registerIpc = (ipc: IpcInvokeRegistry): void => {
    ipc.handle(BROWSER_CERTIFICATE_WARNING_CHANNEL, (event, browserId) =>
      getWarning(event.sender.id, browserId),
    );
    ipc.handle(BROWSER_CERTIFICATE_ALLOW_CHANNEL, (event, input) => allow(event.sender.id, input));
    ipc.handle(BROWSER_CERTIFICATE_STATUS_CHANNEL, (event, browserId) =>
      getStatus(event.sender.id, browserId),
    );
  };

  return { enroll, getWarning, allow, getStatus, registerIpc };
}
