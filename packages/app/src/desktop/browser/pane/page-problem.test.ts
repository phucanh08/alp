import { describe, expect, test } from "vitest";
import {
  classifyBrowserLoadFailure,
  hostOfUrl,
  isCertificateErrorCode,
  isExplainedLoadRejection,
  toPlainHttpUrl,
} from "./page-problem";

describe("browser page problems", () => {
  test("certificate errors on the main frame become a certificate warning", () => {
    expect(
      classifyBrowserLoadFailure({
        errorCode: -202,
        isMainFrame: true,
        validatedURL: "https://192.168.1.69:8443/app",
      }),
    ).toEqual({
      kind: "certificate",
      url: "https://192.168.1.69:8443/app",
      host: "192.168.1.69:8443",
      warning: null,
    });
  });

  test("an HTTPS URL on a port without TLS offers plain HTTP on the same port", () => {
    expect(
      classifyBrowserLoadFailure({
        errorCode: -107,
        isMainFrame: true,
        validatedURL: "https://192.168.1.69:8080/",
      }),
    ).toEqual({
      kind: "not-tls",
      url: "https://192.168.1.69:8080/",
      host: "192.168.1.69:8080",
      httpUrl: "http://192.168.1.69:8080/",
    });
    expect(toPlainHttpUrl("https://dev.internal/path?q=1")).toBe(
      "http://dev.internal:443/path?q=1",
    );
    expect(toPlainHttpUrl("http://dev.internal/")).toBeNull();
  });

  test("other failures keep the error row", () => {
    expect(
      classifyBrowserLoadFailure({
        errorCode: -202,
        isMainFrame: false,
        validatedURL: "https://cdn.internal/",
      }),
    ).toBeNull();
    expect(
      classifyBrowserLoadFailure({
        errorCode: -102,
        isMainFrame: true,
        validatedURL: "https://dev.internal/",
      }),
    ).toBeNull();
    expect(
      classifyBrowserLoadFailure({
        errorCode: -107,
        isMainFrame: true,
        validatedURL: "http://dev.internal/",
      }),
    ).toBeNull();
    expect(isCertificateErrorCode(-199)).toBe(false);
    expect(isCertificateErrorCode(-300)).toBe(false);
    expect(isCertificateErrorCode(-217)).toBe(true);
  });

  test("loadURL rejections for these failures are not shown twice", () => {
    expect(
      isExplainedLoadRejection("ERR_CERT_AUTHORITY_INVALID (-202) loading 'https://x:8443/'"),
    ).toBe(true);
    expect(isExplainedLoadRejection("ERR_SSL_PROTOCOL_ERROR (-107) loading 'https://x/'")).toBe(
      true,
    );
    expect(isExplainedLoadRejection("ERR_CONNECTION_REFUSED (-102) loading 'https://x/'")).toBe(
      false,
    );
  });

  test("a network change mid-load is explained by the pane, not printed as a raw error", () => {
    expect(
      isExplainedLoadRejection(
        "ERR_NETWORK_CHANGED (-21) loading 'https://sso.example.test/auth?SAMLRequest=secret'",
      ),
    ).toBe(true);
  });

  test("the explanation names the host only, never the path or query of a login URL", () => {
    expect(hostOfUrl("https://sso.example.test/auth?SAMLRequest=secret&RelayState=more")).toBe(
      "sso.example.test",
    );
    expect(hostOfUrl("http://127.0.0.1:8080/flaky")).toBe("127.0.0.1:8080");
    expect(hostOfUrl("not a url")).toBeNull();
  });
});
