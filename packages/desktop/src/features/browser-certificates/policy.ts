/**
 * Certificate exceptions for the in-app browser.
 *
 * Only guests enrolled here (Alp browser webviews and their popups) can load a page whose
 * certificate failed verification. Everything else in the app keeps Electron's default, which
 * denies. Exceptions live in memory, so they last until Alp quits.
 */

export type BrowserCertificateProblem =
  | "self-signed"
  | "untrusted-issuer"
  | "expired"
  | "not-yet-valid"
  | "name-mismatch"
  | "other";

/** What main read from the certificate Chromium rejected. */
export interface InspectedCertificate {
  fingerprint: string;
  /** Seconds since the epoch, as Electron reports them. */
  validStart: number;
  validExpiry: number;
  selfSigned: boolean;
  matchesHostname: boolean;
}

export interface BrowserCertificateErrorInput {
  contentsId: number;
  url: string;
  /** Electron's error string, for example `net::ERR_CERT_AUTHORITY_INVALID`. */
  error: string;
  isMainFrame: boolean;
  certificate: InspectedCertificate;
}

export type BrowserCertificateDecision =
  | { kind: "allow"; reason: "loopback" | "exception" }
  | { kind: "deny"; reason: "not-browser" | "invalid-url" | "not-overridable" | "needs-user" };

export interface BrowserCertificateWarning {
  url: string;
  host: string;
  errorCode: string;
  problems: BrowserCertificateProblem[];
  canProceed: boolean;
}

interface CertificateSite {
  host: string;
  hostname: string;
  key: string;
}

interface PendingCertificateError extends BrowserCertificateWarning {
  siteKey: string;
  fingerprint: string;
}

// Chrome lets the user proceed past these and treats every other certificate error as fatal.
const OVERRIDABLE_CERTIFICATE_ERRORS = new Set([
  "ERR_CERT_AUTHORITY_INVALID",
  "ERR_CERT_COMMON_NAME_INVALID",
  "ERR_CERT_DATE_INVALID",
  "ERR_CERT_WEAK_SIGNATURE_ALGORITHM",
  "ERR_CERT_WEAK_KEY",
  "ERR_CERT_NON_UNIQUE_NAME",
]);

const DEFAULT_PORTS: Record<string, string> = {
  "https:": "443",
  "wss:": "443",
  "http:": "80",
  "ws:": "80",
};

export function normalizeCertificateErrorCode(error: string): string {
  return error.trim().replace(/^net::/, "");
}

export function isOverridableCertificateError(error: string): boolean {
  return OVERRIDABLE_CERTIFICATE_ERRORS.has(normalizeCertificateErrorCode(error));
}

/**
 * The names Chromium always resolves to this machine. Behind a host's browser proxy they reach
 * the host instead, because the proxy session removes the implicit loopback bypass, and the host
 * daemon resolves `*.localhost` with its own resolver first, which may map it elsewhere. Pass
 * `localhostSubdomains: false` for such a session.
 */
export function isLoopbackHostname(
  hostname: string,
  options: { localhostSubdomains?: boolean } = {},
): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost") {
    return true;
  }
  if (host.endsWith(".localhost")) {
    return options.localhostSubdomains ?? true;
  }
  if (host === "[::1]" || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)) {
    return true;
  }
  const octets = host.split(".");
  return (
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  );
}

function readCertificateSite(url: string): CertificateSite | null {
  try {
    const parsed = new URL(url);
    const defaultPort = DEFAULT_PORTS[parsed.protocol];
    if (!defaultPort || !parsed.hostname) {
      return null;
    }
    const port = parsed.port || defaultPort;
    const hostname = parsed.hostname.toLowerCase();
    return {
      host: parsed.host.toLowerCase(),
      hostname,
      key: `${hostname}:${port}`,
    };
  } catch {
    return null;
  }
}

export function describeCertificateProblems(input: {
  error: string;
  certificate: InspectedCertificate;
  nowMs: number;
}): BrowserCertificateProblem[] {
  const code = normalizeCertificateErrorCode(input.error);
  const problems: BrowserCertificateProblem[] = [];
  const nowSeconds = input.nowMs / 1000;
  if (input.certificate.validExpiry > 0 && input.certificate.validExpiry < nowSeconds) {
    problems.push("expired");
  } else if (input.certificate.validStart > nowSeconds) {
    problems.push("not-yet-valid");
  }
  if (!input.certificate.matchesHostname || code === "ERR_CERT_COMMON_NAME_INVALID") {
    problems.push("name-mismatch");
  }
  if (input.certificate.selfSigned) {
    problems.push("self-signed");
  } else if (code === "ERR_CERT_AUTHORITY_INVALID") {
    problems.push("untrusted-issuer");
  }
  if (problems.length === 0) {
    problems.push("other");
  }
  return problems;
}

interface EnrolledGuest<TScope> {
  scope: TScope;
  localhostSubdomains: boolean;
}

function sameAddress(left: string, right: string): boolean {
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return left === right;
  }
}

export class BrowserCertificateTrust<TScope extends object> {
  private readonly guestsByContentsId = new Map<number, EnrolledGuest<TScope>>();
  private readonly exceptionsByScope = new WeakMap<TScope, Set<string>>();
  private readonly bypassedSitesByScope = new WeakMap<TScope, Set<string>>();
  private readonly pendingByContentsId = new Map<number, PendingCertificateError>();

  public constructor(private readonly now: () => number = Date.now) {}

  /**
   * `scope` is the guest's session: exceptions are shared within a browser profile only. A
   * session routed through a host's proxy sets `remoteRouted`.
   */
  public enroll(contentsId: number, scope: TScope, options: { remoteRouted?: boolean } = {}): void {
    this.guestsByContentsId.set(contentsId, {
      scope,
      localhostSubdomains: options.remoteRouted !== true,
    });
  }

  public release(contentsId: number): void {
    this.guestsByContentsId.delete(contentsId);
    this.pendingByContentsId.delete(contentsId);
  }

  /** The guest started another main-frame document, so its old warning no longer applies. */
  public clearWarning(contentsId: number): void {
    this.pendingByContentsId.delete(contentsId);
  }

  public decide(input: BrowserCertificateErrorInput): BrowserCertificateDecision {
    const guest = this.guestsByContentsId.get(input.contentsId);
    if (!guest) {
      return { kind: "deny", reason: "not-browser" };
    }
    const { scope } = guest;
    const site = readCertificateSite(input.url);
    if (!site) {
      return { kind: "deny", reason: "invalid-url" };
    }
    const overridable = isOverridableCertificateError(input.error);
    if (
      overridable &&
      isLoopbackHostname(site.hostname, { localhostSubdomains: guest.localhostSubdomains })
    ) {
      this.markBypassed(scope, site.key);
      return { kind: "allow", reason: "loopback" };
    }
    if (overridable && this.hasException(scope, site.key, input.certificate.fingerprint)) {
      this.markBypassed(scope, site.key);
      return { kind: "allow", reason: "exception" };
    }
    if (input.isMainFrame) {
      this.pendingByContentsId.set(input.contentsId, {
        url: input.url,
        host: site.host,
        errorCode: normalizeCertificateErrorCode(input.error),
        problems: describeCertificateProblems({
          error: input.error,
          certificate: input.certificate,
          nowMs: this.now(),
        }),
        canProceed: overridable,
        siteKey: site.key,
        fingerprint: input.certificate.fingerprint,
      });
    }
    return { kind: "deny", reason: overridable ? "needs-user" : "not-overridable" };
  }

  /** The warning for the page the guest is showing, or null once it shows something else. */
  public getWarning(contentsId: number, currentUrl: string): BrowserCertificateWarning | null {
    const pending = this.pendingByContentsId.get(contentsId);
    if (!pending || !sameAddress(pending.url, currentUrl)) {
      return null;
    }
    return {
      url: pending.url,
      host: pending.host,
      errorCode: pending.errorCode,
      problems: [...pending.problems],
      canProceed: pending.canProceed,
    };
  }

  /**
   * Records the user's choice to continue. The certificate comes from main's own record of the
   * failed load, never from the caller, so the exception covers exactly what the user was shown.
   * Returns the URL to load, or null when there is nothing to allow.
   */
  public allowPending(contentsId: number, url: string): string | null {
    const scope = this.guestsByContentsId.get(contentsId)?.scope;
    const pending = this.pendingByContentsId.get(contentsId);
    if (!scope || !pending || !pending.canProceed) {
      return null;
    }
    const site = readCertificateSite(url);
    if (!site || site.key !== pending.siteKey) {
      return null;
    }
    let exceptions = this.exceptionsByScope.get(scope);
    if (!exceptions) {
      exceptions = new Set();
      this.exceptionsByScope.set(scope, exceptions);
    }
    exceptions.add(exceptionKey(pending.siteKey, pending.fingerprint));
    this.pendingByContentsId.delete(contentsId);
    return pending.url;
  }

  /** Whether the guest's current site was loaded past a certificate error in its profile. */
  public isCertificateBypassed(contentsId: number, currentUrl: string): boolean {
    const scope = this.guestsByContentsId.get(contentsId)?.scope;
    const site = readCertificateSite(currentUrl);
    if (!scope || !site) {
      return false;
    }
    return this.bypassedSitesByScope.get(scope)?.has(site.key) ?? false;
  }

  private hasException(scope: TScope, siteKey: string, fingerprint: string): boolean {
    return this.exceptionsByScope.get(scope)?.has(exceptionKey(siteKey, fingerprint)) ?? false;
  }

  private markBypassed(scope: TScope, siteKey: string): void {
    let sites = this.bypassedSitesByScope.get(scope);
    if (!sites) {
      sites = new Set();
      this.bypassedSitesByScope.set(scope, sites);
    }
    sites.add(siteKey);
  }
}

function exceptionKey(siteKey: string, fingerprint: string): string {
  return `${siteKey}|${fingerprint}`;
}
