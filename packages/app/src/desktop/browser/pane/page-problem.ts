import type { DesktopBrowserCertificateWarning } from "@/desktop/host";

/** A main-frame load failure the pane explains with its own screen instead of the error row. */
export type BrowserPageProblem =
  | {
      kind: "certificate";
      url: string;
      host: string;
      /** Main's record of the refused certificate; null until it arrives or when main has none. */
      warning: DesktopBrowserCertificateWarning | null;
    }
  | { kind: "not-tls"; url: string; host: string; httpUrl: string };

// Chromium numbers certificate errors -200 through -299 (net/base/net_error_list.h).
const FIRST_CERTIFICATE_ERROR = -200;
const LAST_CERTIFICATE_ERROR = -299;
const ERR_SSL_PROTOCOL_ERROR = -107;

export function isCertificateErrorCode(code: unknown): boolean {
  return (
    typeof code === "number" && code <= FIRST_CERTIFICATE_ERROR && code >= LAST_CERTIFICATE_ERROR
  );
}

/** The same host and port over plain HTTP. An implicit 443 stays explicit. */
export function toPlainHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return null;
    }
    const port = parsed.port || "443";
    parsed.protocol = "http:";
    parsed.port = port;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function classifyBrowserLoadFailure(details: {
  errorCode?: unknown;
  isMainFrame?: unknown;
  validatedURL?: unknown;
}): BrowserPageProblem | null {
  if (details.isMainFrame === false || typeof details.validatedURL !== "string") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(details.validatedURL);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") {
    return null;
  }
  const url = parsed.toString();
  if (isCertificateErrorCode(details.errorCode)) {
    return { kind: "certificate", url, host: parsed.host, warning: null };
  }
  if (details.errorCode === ERR_SSL_PROTOCOL_ERROR) {
    const httpUrl = toPlainHttpUrl(url);
    return httpUrl ? { kind: "not-tls", url, host: parsed.host, httpUrl } : null;
  }
  return null;
}

/** `loadURL` rejections the pane already explains through `did-fail-load`. */
export function isExplainedLoadRejection(message: string): boolean {
  return /\bERR_CERT_[A-Z_]+\b/.test(message) || message.includes("ERR_SSL_PROTOCOL_ERROR");
}
