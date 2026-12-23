import { describe, expect, test, vi } from "vitest";
import {
  BROWSER_CERTIFICATE_ALLOW_CHANNEL,
  BROWSER_CERTIFICATE_STATUS_CHANNEL,
  BROWSER_CERTIFICATE_WARNING_CHANNEL,
  createBrowserCertificateController,
  inspectElectronCertificate,
  type CertificateBrowserGuest,
  type ElectronCertificateLike,
} from "./index.js";

// Self-signed for localhost and 127.0.0.1, valid until 2036.
const LOCALHOST_CERTIFICATE_PEM = `-----BEGIN CERTIFICATE-----
MIIBmTCCAT+gAwIBAgIUMpl1N5GgMpBWWtAXZpXZO6uNFh4wCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMzA4MzEwNVoXDTM2MTIyMDA4
MzEwNVowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAE+f25knf+hIh7Se7TJcL8PtjZ+yccI9DHZ3MrVwDDxVDJPfX38takqt/L
ZuR3bobC8XJQxmHncPqty8OkNJtpm6NvMG0wHQYDVR0OBBYEFEAOF68Iy8Q49IKP
T9XTKKiApxVuMB8GA1UdIwQYMBaAFEAOF68Iy8Q49IKPT9XTKKiApxVuMA8GA1Ud
EwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0hwR/AAABMAoGCCqGSM49
BAMCA0gAMEUCID5Cd5/WLlyds7aMtEMbexf7WPRoWBbStSJ3YtqdnlRWAiEAt+do
NtggaSn96DgVSAPeIvuXcOzxB1T/5MdHj/ekA/A=
-----END CERTIFICATE-----
`;

function certificate(fingerprint = "sha256/first"): ElectronCertificateLike {
  return {
    data: LOCALHOST_CERTIFICATE_PEM,
    fingerprint,
    issuerName: "localhost",
    subjectName: "localhost",
    validStart: Date.UTC(2026, 11, 23) / 1000,
    validExpiry: Date.UTC(2036, 11, 20) / 1000,
  };
}

type Listener = (...args: never[]) => void;

class FakeGuestContents implements CertificateBrowserGuest {
  public readonly listeners = new Map<string, Listener>();
  public url = "about:blank";
  public readonly loadURL = vi.fn(async (url: string) => {
    this.url = url;
  });

  public constructor(
    public readonly id: number,
    public readonly session: object,
  ) {}

  public on(event: string, listener: Listener): this {
    this.listeners.set(event, listener);
    return this;
  }

  public once(event: string, listener: Listener): this {
    this.listeners.set(event, listener);
    return this;
  }

  public getURL(): string {
    return this.url;
  }

  /** Fires `did-start-navigation` with Electron 44's event properties. */
  public startNavigation(url: string, input: { isSameDocument?: boolean } = {}): void {
    const listener = this.listeners.get("did-start-navigation") as unknown as
      | ((event: { url: string; isMainFrame: boolean; isSameDocument: boolean }) => void)
      | undefined;
    listener?.({ url, isMainFrame: true, isSameDocument: input.isSameDocument ?? false });
  }

  /** Fires `certificate-error` the way Electron does and returns what the handler answered. */
  public certificateError(input: {
    url: string;
    error?: string;
    isMainFrame?: boolean;
    fingerprint?: string;
  }): { prevented: boolean; trusted: boolean | null } {
    let prevented = false;
    let trusted: boolean | null = null;
    const listener = this.listeners.get("certificate-error") as unknown as (
      ...args: unknown[]
    ) => void;
    listener(
      { preventDefault: () => (prevented = true) },
      input.url,
      input.error ?? "net::ERR_CERT_AUTHORITY_INVALID",
      certificate(input.fingerprint),
      (value: boolean) => (trusted = value),
      input.isMainFrame ?? true,
    );
    if (input.isMainFrame ?? true) {
      this.url = input.url;
    }
    return { prevented, trusted };
  }
}

function setup(options: { remoteRoutedSessions?: Set<object> } = {}) {
  const hostWindowId = 10;
  const guests = new Map<string, FakeGuestContents>();
  const controller = createBrowserCertificateController({
    findBrowserGuest: (browserId, hostWebContentsId) =>
      hostWebContentsId === hostWindowId ? (guests.get(browserId) ?? null) : null,
    isRemoteRoutedSession: (session) => options.remoteRoutedSessions?.has(session) ?? false,
  });
  return { controller, guests, hostWindowId };
}

describe("electron certificate inspection", () => {
  test("reads self-signing and the names the certificate covers", () => {
    expect(inspectElectronCertificate(certificate(), "https://localhost:3000/")).toMatchObject({
      selfSigned: true,
      matchesHostname: true,
    });
    expect(inspectElectronCertificate(certificate(), "https://127.0.0.1/").matchesHostname).toBe(
      true,
    );
    expect(
      inspectElectronCertificate(certificate(), "https://192.168.1.69:8443/").matchesHostname,
    ).toBe(false);
    expect(inspectElectronCertificate(certificate(), "https://dev.example/").matchesHostname).toBe(
      false,
    );
  });
});

describe("browser certificate controller", () => {
  test("answers certificate errors only for enrolled guests", () => {
    const { controller } = setup();
    const guest = new FakeGuestContents(1, {});
    controller.enroll(guest);

    expect(guest.certificateError({ url: "https://localhost:5173/" })).toEqual({
      prevented: true,
      trusted: true,
    });
    expect(guest.certificateError({ url: "https://192.168.1.69:8443/" })).toEqual({
      prevented: true,
      trusted: false,
    });
  });

  test("the owning window can read the warning and continue; the page then loads", async () => {
    const { controller, guests, hostWindowId } = setup();
    const guest = new FakeGuestContents(1, {});
    guests.set("browser-a", guest);
    controller.enroll(guest);
    guest.certificateError({ url: "https://192.168.1.69:8443/" });

    expect(controller.getWarning(hostWindowId, "browser-a")).toMatchObject({
      host: "192.168.1.69:8443",
      problems: ["name-mismatch", "self-signed"],
      canProceed: true,
    });
    expect(controller.getStatus(hostWindowId, "browser-a")).toEqual({
      certificateBypassed: false,
    });

    expect(
      controller.allow(hostWindowId, { browserId: "browser-a", url: "https://192.168.1.69:8443/" }),
    ).toBe(true);
    expect(guest.loadURL).toHaveBeenCalledWith("https://192.168.1.69:8443/");
    expect(guest.certificateError({ url: "https://192.168.1.69:8443/" }).trusted).toBe(true);
    expect(controller.getStatus(hostWindowId, "browser-a")).toEqual({
      certificateBypassed: true,
    });
  });

  test("another window or an unknown browser id cannot read or allow anything", () => {
    const { controller, guests } = setup();
    const guest = new FakeGuestContents(1, {});
    guests.set("browser-a", guest);
    controller.enroll(guest);
    guest.certificateError({ url: "https://dev.internal/" });

    expect(controller.getWarning(11, "browser-a")).toBeNull();
    expect(controller.allow(11, { browserId: "browser-a", url: "https://dev.internal/" })).toBe(
      false,
    );
    expect(controller.allow(10, { browserId: "browser-b", url: "https://dev.internal/" })).toBe(
      false,
    );
    expect(controller.allow(10, { browserId: "browser-a" })).toBe(false);
    expect(controller.allow(10, "browser-a")).toBe(false);
    expect(guest.loadURL).not.toHaveBeenCalled();
    expect(guest.certificateError({ url: "https://dev.internal/" }).trusted).toBe(false);
  });

  test("registers the three invoke channels against the sender window", async () => {
    const { controller, guests, hostWindowId } = setup();
    const guest = new FakeGuestContents(1, {});
    guests.set("browser-a", guest);
    controller.enroll(guest);
    guest.certificateError({ url: "https://dev.internal/" });

    const handlers = new Map<
      string,
      (event: { sender: { id: number } }, ...args: unknown[]) => unknown
    >();
    controller.registerIpc({ handle: (channel, listener) => handlers.set(channel, listener) });

    const owner = { sender: { id: hostWindowId } };
    const page = { sender: { id: guest.id } };
    expect(handlers.get(BROWSER_CERTIFICATE_WARNING_CHANNEL)?.(page, "browser-a")).toBeNull();
    expect(
      handlers.get(BROWSER_CERTIFICATE_ALLOW_CHANNEL)?.(page, {
        browserId: "browser-a",
        url: "https://dev.internal/",
      }),
    ).toBe(false);
    expect(handlers.get(BROWSER_CERTIFICATE_STATUS_CHANNEL)?.(page, "browser-a")).toBeNull();
    expect(handlers.get(BROWSER_CERTIFICATE_WARNING_CHANNEL)?.(owner, "browser-a")).toMatchObject({
      host: "dev.internal",
    });
    expect(
      handlers.get(BROWSER_CERTIFICATE_ALLOW_CHANNEL)?.(owner, {
        browserId: "browser-a",
        url: "https://dev.internal/",
      }),
    ).toBe(true);
  });

  test("a destroyed guest is released", () => {
    const { controller } = setup();
    const guest = new FakeGuestContents(1, {});
    controller.enroll(guest);
    (guest.listeners.get("destroyed") as unknown as () => void)();

    expect(guest.certificateError({ url: "https://localhost/" }).trusted).toBe(false);
  });

  test("a warning goes away once its tab navigates, so a remounted pane does not cover a good page", () => {
    const { controller, guests, hostWindowId } = setup();
    const session = {};
    const first = new FakeGuestContents(1, session);
    const second = new FakeGuestContents(2, session);
    guests.set("browser-a", first);
    guests.set("browser-b", second);
    controller.enroll(first);
    controller.enroll(second);
    const url = "https://192.168.1.69:8443/";
    first.certificateError({ url });
    second.certificateError({ url });

    expect(controller.allow(hostWindowId, { browserId: "browser-a", url })).toBe(true);
    // Tab 2 reloads: its connection may be reused, so no certificate-error fires.
    second.startNavigation(url);

    expect(controller.getWarning(hostWindowId, "browser-b")).toBeNull();
  });

  test("an in-page navigation keeps the warning", () => {
    const { controller, guests, hostWindowId } = setup();
    const guest = new FakeGuestContents(1, {});
    guests.set("browser-a", guest);
    controller.enroll(guest);
    guest.certificateError({ url: "https://dev.internal/#/login" });
    guest.startNavigation("https://dev.internal/#/other", { isSameDocument: true });

    expect(controller.getWarning(hostWindowId, "browser-a")?.url).toBe(
      "https://dev.internal/#/login",
    );
  });

  test("continuing keeps the fragment and credentials of the address that failed", () => {
    const { controller, guests, hostWindowId } = setup();
    const guest = new FakeGuestContents(1, {});
    guests.set("browser-a", guest);
    controller.enroll(guest);
    const url = "https://admin:secret@192.168.1.69:8443/console?tab=1#/login";
    guest.certificateError({ url });

    expect(controller.getWarning(hostWindowId, "browser-a")?.url).toBe(url);
    expect(controller.allow(hostWindowId, { browserId: "browser-a", url })).toBe(true);
    expect(guest.loadURL).toHaveBeenCalledWith(url);
  });

  test("behind a host's proxy only the names the host cannot remap open without asking", () => {
    const remote = {};
    const { controller } = setup({ remoteRoutedSessions: new Set([remote]) });
    const guest = new FakeGuestContents(1, remote);
    controller.enroll(guest);

    expect(guest.certificateError({ url: "https://localhost:3000/" }).trusted).toBe(true);
    expect(guest.certificateError({ url: "https://127.0.0.2:3000/" }).trusted).toBe(true);
    expect(guest.certificateError({ url: "https://[::1]:3000/" }).trusted).toBe(true);
    expect(guest.certificateError({ url: "https://app.localhost:3000/" }).trusted).toBe(false);

    const local = new FakeGuestContents(2, {});
    controller.enroll(local);
    expect(local.certificateError({ url: "https://app.localhost:3000/" }).trusted).toBe(true);
  });
});
