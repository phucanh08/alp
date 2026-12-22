import { parseHostTarget } from "@alp/protocol/host-target";
import { test, expect } from "vitest";
import { selectDaemonTarget, describeDaemonTarget } from "./daemon-target.js";
import {
  resolveDaemonPassword,
  defaultConnectTimeout,
  resolveClientAlpHome,
  buildDaemonConnectionCommandError,
} from "./client.js";
test("explicit selectors win over both environment selectors", () => {
  const env = { ALP_HOME: "/tmp/a", ALP_HOST: "unused:12345" };
  expect(selectDaemonTarget({ home: "/tmp/b" }, env)).toEqual({ kind: "instance", home: "/tmp/b" });
  expect(selectDaemonTarget({ host: "chosen:23456" }, env)).toEqual({
    kind: "endpoint",
    host: "chosen:23456",
  });
  expect(() => selectDaemonTarget({}, env)).toThrow();
  expect(() => selectDaemonTarget({ home: "/tmp/b", host: "chosen:23456" }, {})).toThrow();
});

test("slow relay connections get the full handshake budget, including status probes", () => {
  const relay = { kind: "endpoint", host: "relay://relay.example:443/srv?key=key" } as const;
  const direct = { kind: "endpoint", host: "127.0.0.1:6868" } as const;
  expect(defaultConnectTimeout(relay)).toBe(90_000);
  expect(defaultConnectTimeout(relay, 1_500)).toBe(90_000);
  expect(defaultConnectTimeout(direct)).toBe(15_000);
  expect(defaultConnectTimeout(direct, 1_500)).toBe(1_500);
});

test("endpoint connections resolve local credentials from ALP_HOME", () => {
  expect(
    resolveClientAlpHome(
      { kind: "endpoint", host: "localhost:6868" },
      { ALP_HOME: "/tmp/custom-home" },
    ),
  ).toBe("/tmp/custom-home");
});

test("local operations ignore routing environment but reject an explicit endpoint", () => {
  expect(selectDaemonTarget({}, { ALP_HOME: "/tmp/b", ALP_HOST: "unused:12345" }, true)).toEqual({
    kind: "instance",
    home: "/tmp/b",
  });
  expect(() => selectDaemonTarget({ host: "chosen:23456" }, {}, true)).toThrow();
});

test("endpoint descriptions redact pairing material and credentials", () => {
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "tcp://user:private@example.test:23456?password=secret",
    }),
  ).not.toMatch(/private|secret/);
  expect(
    describeDaemonTarget({ kind: "endpoint", host: "https://app.paseo.sh/#offer=private" }),
  ).not.toContain("private");
  const routeId = "rt-2nrmx77olntinarpfhkhs7win5pheswrd3tjcup6foc3uqkiz4dq";
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: `relay://relay.paseo.sh:443/srv_example?key=pk&route=${routeId}&ssl=true`,
    }),
  ).toBe("relay://relay.paseo.sh:443/srv_example");
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: `wss://relay.paseo.sh/ws?serverId=${routeId}&role=client&v=2`,
    }),
  ).not.toContain(routeId);
});

test("a pairing offer without a URL prefix still redacts its key", () => {
  const offer = {
    v: 2,
    serverId: "srv_example",
    daemonPublicKeyB64: "example-secret",
    relay: { endpoint: "localhost:6868", useTls: false },
  };
  const host = `#offer=${Buffer.from(JSON.stringify(offer)).toString("base64url")}`;
  expect(describeDaemonTarget({ kind: "endpoint", host })).toBe(
    "relay://localhost:6868/srv_example",
  );
});

test("malformed endpoint diagnostics never expose the supplied credential", () => {
  const target = { kind: "endpoint" as const, host: "alice:example-secret@localhost:6868" };
  expect(describeDaemonTarget(target)).not.toContain("example-secret");
  for (const message of [
    `Invalid connection ${target.host}`,
    `Cannot connect to daemon at ${target.host}`,
  ]) {
    const diagnostic = buildDaemonConnectionCommandError({ target, error: new Error(message) });
    expect(JSON.stringify(diagnostic)).not.toContain("example-secret");
  }
});

test("TLS guidance keeps port 80 from the bare endpoint", () => {
  const result = buildDaemonConnectionCommandError({
    target: { kind: "endpoint", host: "example.test:80" },
    error: new Error("Unexpected server response: 400"),
  });
  expect(result.details).toContain("wss://example.test:80/ws");
});

test("explicit network targets use the supplied password", () => {
  expect(resolveDaemonPassword("tcp://localhost:6868?password=explicit")).toBe("explicit");
});
test.each(["/tmp/alp.sock", "\\\\.\\pipe\\alp", "localhost:6868", "[::1]:6868", "6868"])(
  "validated bare target %s keeps its spelling in command hints",
  (host) => {
    expect(describeDaemonTarget({ kind: "endpoint", host })).toBe(host);
  },
);

test("validated URI command hints preserve their transport address without credentials", () => {
  const ssh = describeDaemonTarget({
    kind: "endpoint",
    host: "ssh://deploy@build-box:2222?daemonPort=7777&password=example-secret",
  });
  expect(ssh).not.toContain("example-secret");
  expect(parseHostTarget(ssh)).toMatchObject({
    kind: "ssh",
    ssh: { host: "deploy@build-box", sshPort: 2222, daemonPort: 7777 },
  });
  const ws = describeDaemonTarget({
    kind: "endpoint",
    host: "wss://example.test/custom-ws?authorization=example-secret",
  });
  expect(ws).not.toContain("example-secret");
  expect(new URL(ws).pathname).toBe("/custom-ws");
  expect(
    describeDaemonTarget({
      kind: "endpoint",
      host: "tcp://localhost:6868?daemonPort=example-secret&ssl=example-secret",
    }),
  ).not.toContain("example-secret");
});
