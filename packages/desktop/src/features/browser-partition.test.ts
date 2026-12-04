import { describe, expect, test } from "vitest";
import { getBrowserPartition, parseBrowserPartition } from "./browser-partition.js";

const LOCAL = { kind: "local" } as const;
const host = (serverId: string) => ({ kind: "host", serverId }) as const;

describe("browser partition naming", () => {
  test("keeps the existing local and host default partition names", () => {
    expect(getBrowserPartition(LOCAL, "default")).toBe("persist:alp-browser");
    expect(getBrowserPartition(LOCAL, "work")).toBe("persist:alp-profile-work");
    expect(getBrowserPartition(host("srv_alpha_123"), "default")).toMatch(
      /^persist:alp-browser-host-[0-9a-f]{16}$/,
    );
  });

  test("composes a host route with a named profile into its own deterministic partition", () => {
    const hostDefault = getBrowserPartition(host("srv_alpha_123"), "default");
    const hostWork = getBrowserPartition(host("srv_alpha_123"), "work");

    expect(hostWork).toBe(`${hostDefault}-profile-work`);
    expect(getBrowserPartition(host("srv_alpha_123"), "work")).toBe(hostWork);
    expect(getBrowserPartition(host("srv_beta_456"), "work")).not.toBe(hostWork);
    expect(getBrowserPartition(host("srv_alpha_123"), "customer")).not.toBe(hostWork);
  });

  test("rejects invalid routes and profile slugs", () => {
    expect(() => getBrowserPartition(host("  "), "default")).toThrow();
    expect(() => getBrowserPartition(LOCAL, "Work")).toThrow();
    expect(() => getBrowserPartition(host("srv"), "a--b")).toThrow();
  });

  test("parses every route and profile combination back", () => {
    const hostDefault = getBrowserPartition(host("srv"), "default");
    expect(parseBrowserPartition("persist:alp-browser")).toEqual({
      route: "local",
      profileSlug: "default",
    });
    expect(parseBrowserPartition("persist:alp-profile-work")).toEqual({
      route: "local",
      profileSlug: "work",
    });
    expect(parseBrowserPartition(hostDefault)).toEqual({ route: "host", profileSlug: "default" });
    expect(parseBrowserPartition(`${hostDefault}-profile-work`)).toEqual({
      route: "host",
      profileSlug: "work",
    });
    // A slug may itself look like a host suffix; the local prefix still owns it.
    expect(parseBrowserPartition("persist:alp-profile-work-host-0123456789abcdef")).toEqual({
      route: "local",
      profileSlug: "work-host-0123456789abcdef",
    });
  });

  test("rejects partitions outside the Alp browser namespace", () => {
    for (const partition of [
      undefined,
      42,
      "persist:foreign",
      "alp-browser",
      "persist:alp-profile-default",
      "persist:alp-profile-Work",
      "persist:alp-browser-tab-a",
      "persist:alp-browser-host-0123456789abcde",
      "persist:alp-browser-host-0123456789ABCDEF",
      "persist:alp-browser-host-0123456789abcdef0",
      "persist:alp-browser-host-0123456789abcdef-profile-",
      "persist:alp-browser-host-0123456789abcdef-profile-default",
      "persist:alp-browser-host-0123456789abcdef-profile-Work",
      "persist:alp-browser-11111111-1111-4111-8111-111111111111",
    ]) {
      expect(parseBrowserPartition(partition)).toBeNull();
    }
  });
});
