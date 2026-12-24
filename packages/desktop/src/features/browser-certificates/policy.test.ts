import { describe, expect, test } from "vitest";
import {
  BrowserCertificateTrust,
  describeCertificateProblems,
  isLoopbackHostname,
  type InspectedCertificate,
} from "./policy.js";

const NOW_MS = Date.UTC(2026, 11, 23);
const NOW_SECONDS = NOW_MS / 1000;
const DAY = 24 * 60 * 60;

function selfSigned(fingerprint = "sha256/first"): InspectedCertificate {
  return {
    fingerprint,
    validStart: NOW_SECONDS - DAY,
    validExpiry: NOW_SECONDS + 30 * DAY,
    selfSigned: true,
    matchesHostname: true,
  };
}

function createTrust() {
  return new BrowserCertificateTrust<object>(() => NOW_MS);
}

describe("loopback hostnames", () => {
  test.each([
    "localhost",
    "LOCALHOST",
    "localhost.",
    "app.localhost",
    "127.0.0.1",
    "127.10.20.30",
    "[::1]",
    "[::ffff:7f00:1]",
  ])("%s is this machine", (hostname) => {
    expect(isLoopbackHostname(hostname)).toBe(true);
  });

  test.each([
    "192.168.1.69",
    "10.0.0.1",
    "localhost.example.com",
    "mylocalhost",
    "128.0.0.1",
    "127.0.0",
    "[::2]",
    "example.com",
  ])("%s is not", (hostname) => {
    expect(isLoopbackHostname(hostname)).toBe(false);
  });
});

test("a session behind a host's proxy trusts only names the host cannot remap", () => {
  expect(isLoopbackHostname("app.localhost", { localhostSubdomains: false })).toBe(false);
  expect(isLoopbackHostname("localhost", { localhostSubdomains: false })).toBe(true);
  expect(isLoopbackHostname("127.0.0.1", { localhostSubdomains: false })).toBe(true);
  expect(isLoopbackHostname("[::1]", { localhostSubdomains: false })).toBe(true);
});

describe("browser certificate trust", () => {
  test("loads loopback pages without asking", () => {
    const trust = createTrust();
    const session = {};
    trust.enroll(1, session);

    for (const url of ["https://localhost:3000/", "https://127.0.0.1/", "https://[::1]:8443/x"]) {
      expect(
        trust.decide({
          contentsId: 1,
          url,
          error: "net::ERR_CERT_AUTHORITY_INVALID",
          isMainFrame: true,
          certificate: selfSigned(),
        }),
      ).toEqual({ kind: "allow", reason: "loopback" });
    }
    expect(trust.getWarning(1, "https://localhost:3000/")).toBeNull();
    expect(trust.isCertificateBypassed(1, "https://localhost:3000/next")).toBe(true);
  });

  test("blocks another host and records a warning for the main frame", () => {
    const trust = createTrust();
    trust.enroll(1, {});

    const decision = trust.decide({
      contentsId: 1,
      url: "https://192.168.1.69:8443/",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      isMainFrame: true,
      certificate: selfSigned(),
    });

    expect(decision).toEqual({ kind: "deny", reason: "needs-user" });
    expect(trust.getWarning(1, "https://192.168.1.69:8443/")).toEqual({
      url: "https://192.168.1.69:8443/",
      host: "192.168.1.69:8443",
      errorCode: "ERR_CERT_AUTHORITY_INVALID",
      problems: ["self-signed"],
      canProceed: true,
    });
    // The warning belongs to the failed page; once the guest shows another URL it is gone.
    expect(trust.getWarning(1, "https://example.com/")).toBeNull();
    expect(trust.isCertificateBypassed(1, "https://192.168.1.69:8443/")).toBe(false);
  });

  test("a subresource on an untrusted host is blocked without a warning", () => {
    const trust = createTrust();
    trust.enroll(1, {});

    expect(
      trust.decide({
        contentsId: 1,
        url: "https://cdn.internal:8444/pixel.svg",
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        isMainFrame: false,
        certificate: selfSigned(),
      }),
    ).toEqual({ kind: "deny", reason: "needs-user" });
    expect(trust.getWarning(1, "https://cdn.internal:8444/pixel.svg")).toBeNull();
  });

  test("after the user allows, the same host, port and certificate load, subresources included", () => {
    const trust = createTrust();
    trust.enroll(1, {});
    const url = "https://192.168.1.69:8443/";
    const input = {
      contentsId: 1,
      url,
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      isMainFrame: true,
      certificate: selfSigned(),
    };
    trust.decide(input);

    expect(trust.allowPending(1, url)).toBe(url);
    expect(trust.decide(input)).toEqual({ kind: "allow", reason: "exception" });
    expect(
      trust.decide({ ...input, url: "wss://192.168.1.69:8443/socket", isMainFrame: false }),
    ).toEqual({ kind: "allow", reason: "exception" });
    expect(trust.isCertificateBypassed(1, "https://192.168.1.69:8443/other")).toBe(true);
    // Another port on the same host is another site.
    expect(trust.decide({ ...input, url: "https://192.168.1.69:9443/" })).toEqual({
      kind: "deny",
      reason: "needs-user",
    });
  });

  test("a changed certificate asks again", () => {
    const trust = createTrust();
    trust.enroll(1, {});
    const url = "https://dev.internal/";
    trust.decide({
      contentsId: 1,
      url,
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      isMainFrame: true,
      certificate: selfSigned("sha256/first"),
    });
    trust.allowPending(1, url);

    expect(
      trust.decide({
        contentsId: 1,
        url,
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        isMainFrame: true,
        certificate: selfSigned("sha256/rotated"),
      }),
    ).toEqual({ kind: "deny", reason: "needs-user" });
    expect(trust.getWarning(1, url)?.canProceed).toBe(true);
  });

  test("exceptions are not shared across browser profiles", () => {
    const trust = createTrust();
    const defaultProfile = {};
    const workProfile = {};
    trust.enroll(1, defaultProfile);
    trust.enroll(2, defaultProfile);
    trust.enroll(3, workProfile);
    const input = {
      url: "https://dev.internal/",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      isMainFrame: true,
      certificate: selfSigned(),
    };
    trust.decide({ ...input, contentsId: 1 });
    trust.allowPending(1, input.url);

    expect(trust.decide({ ...input, contentsId: 2 })).toEqual({
      kind: "allow",
      reason: "exception",
    });
    expect(trust.decide({ ...input, contentsId: 3 })).toEqual({
      kind: "deny",
      reason: "needs-user",
    });
  });

  test("contents that are not an Alp browser guest are never relaxed, even on loopback", () => {
    const trust = createTrust();
    trust.enroll(1, {});

    expect(
      trust.decide({
        contentsId: 99,
        url: "https://localhost:3000/",
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        isMainFrame: true,
        certificate: selfSigned(),
      }),
    ).toEqual({ kind: "deny", reason: "not-browser" });
    expect(trust.allowPending(99, "https://localhost:3000/")).toBeNull();
  });

  test("a released guest loses its enrollment", () => {
    const trust = createTrust();
    trust.enroll(1, {});
    trust.release(1);

    expect(
      trust.decide({
        contentsId: 1,
        url: "https://localhost/",
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        isMainFrame: true,
        certificate: selfSigned(),
      }).kind,
    ).toBe("deny");
  });

  test("allowing needs a pending warning for the same site", () => {
    const trust = createTrust();
    trust.enroll(1, {});

    expect(trust.allowPending(1, "https://dev.internal/")).toBeNull();
    trust.decide({
      contentsId: 1,
      url: "https://dev.internal/",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
      isMainFrame: true,
      certificate: selfSigned(),
    });
    expect(trust.allowPending(1, "https://other.internal/")).toBeNull();
    expect(trust.allowPending(1, "https://dev.internal/path")).toBe("https://dev.internal/");
    // The warning is consumed.
    expect(trust.allowPending(1, "https://dev.internal/")).toBeNull();
  });

  test("errors Chrome treats as fatal cannot be bypassed, not even on loopback", () => {
    const trust = createTrust();
    trust.enroll(1, {});
    const input = {
      contentsId: 1,
      error: "net::ERR_CERT_REVOKED",
      isMainFrame: true,
      certificate: selfSigned(),
    };

    expect(trust.decide({ ...input, url: "https://localhost/" })).toEqual({
      kind: "deny",
      reason: "not-overridable",
    });
    expect(trust.decide({ ...input, url: "https://dev.internal/" })).toEqual({
      kind: "deny",
      reason: "not-overridable",
    });
    expect(trust.getWarning(1, "https://dev.internal/")?.canProceed).toBe(false);
    expect(trust.allowPending(1, "https://dev.internal/")).toBeNull();
  });
});

describe("certificate problems", () => {
  test("names the reasons a person can act on", () => {
    expect(
      describeCertificateProblems({
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        certificate: { ...selfSigned(), validExpiry: NOW_SECONDS - DAY },
        nowMs: NOW_MS,
      }),
    ).toEqual(["expired", "self-signed"]);
    expect(
      describeCertificateProblems({
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        certificate: { ...selfSigned(), selfSigned: false, matchesHostname: false },
        nowMs: NOW_MS,
      }),
    ).toEqual(["name-mismatch", "untrusted-issuer"]);
    expect(
      describeCertificateProblems({
        error: "net::ERR_CERT_DATE_INVALID",
        certificate: { ...selfSigned(), selfSigned: false, validStart: NOW_SECONDS + DAY },
        nowMs: NOW_MS,
      }),
    ).toEqual(["not-yet-valid"]);
    expect(
      describeCertificateProblems({
        error: "net::ERR_CERT_COMMON_NAME_INVALID",
        certificate: { ...selfSigned(), selfSigned: false },
        nowMs: NOW_MS,
      }),
    ).toEqual(["name-mismatch"]);
    expect(
      describeCertificateProblems({
        error: "net::ERR_CERT_REVOKED",
        certificate: { ...selfSigned(), selfSigned: false },
        nowMs: NOW_MS,
      }),
    ).toEqual(["other"]);
  });
});
