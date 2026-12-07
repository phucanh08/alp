import { expect, test } from "vitest";
import { isLocalHostTarget, localListenOfHostTarget, parseHostTarget } from "./host-target.js";

test.each([
  ["127.0.0.1:6868", "tcp://127.0.0.1:6868"],
  ["4321", "tcp://127.0.0.1:4321"],
  ["[::1]:4321", "tcp://[::1]:4321"],
  ["unix:///tmp/alp.sock", "unix:///tmp/alp.sock"],
  ["pipe://\\\\.\\pipe\\alp", "pipe://\\\\.\\pipe\\alp"],
  ["wss://example.com/custom?token=secret", "wss://example.com"],
  ["tcp://example.com:6868?password=secret", "tcp://example.com:6868"],
])(
  "the shared connector accepts %s and exposes only safe display text",
  (connection, description) => {
    expect(parseHostTarget(connection).description).toBe(description);
  },
);
test("SSH daemon credentials are separate from SSH authentication and excluded from display text", () => {
  expect(parseHostTarget("ssh://deploy@build-box:2222?daemonPort=7777&password=secret")).toEqual({
    kind: "ssh",
    ssh: { host: "deploy@build-box", sshPort: 2222, daemonPort: 7777 },
    password: "secret",
    description: "ssh://build-box:2222 (daemon port 7777)",
  });
});
test.each([
  "",
  "ssh://-bad",
  "ssh://user:secret@host",
  "ssh://host?unknown=secret",
  "unix://",
  "tcp://host:0",
  "C:\\Users\\socket",
  "alice:example-secret@localhost:6868",
  "not-a-scheme://localhost:6868",
  "localhost/path:6868",
  "localhost?password=example-secret:6868",
  "localhost#example-secret:6868",
  "tcp://localhost/path:6868",
  "relay://alice:example-secret@localhost:6868/server?key=private",
])("invalid target syntax is rejected without echoing %s", (connection) => {
  expect(() => parseHostTarget(connection)).toThrow("Invalid host connection");
});

test("SSH aliases and DNS names retain their connection semantics", () => {
  expect(parseHostTarget("build-box.example.:6868").description).toBe(
    "tcp://build-box.example.:6868",
  );
  expect(parseHostTarget("ssh://deploy@my_ssh-alias")).toMatchObject({
    kind: "ssh",
    ssh: { host: "deploy@my_ssh-alias" },
  });
});

test("encoded SSH usernames cannot leak into the target description", () => {
  expect(parseHostTarget("ssh://alice%3Aexample-secret@my-alias").description).toBe(
    "ssh://my-alias (daemon port 6868)",
  );
});

test("pairing offers cannot publish a credential-bearing or malformed relay authority", () => {
  for (const endpoint of [
    "alice:example-secret@localhost:6868",
    "localhost/path:6868",
    "localhost?token=example-secret:6868",
  ]) {
    const offer = {
      v: 2,
      serverId: "srv_test",
      daemonPublicKeyB64: "private-key",
      relay: { endpoint, useTls: false },
    };
    const url = `https://app.paseo.sh/#offer=${Buffer.from(JSON.stringify(offer)).toString("base64url")}`;
    expect(() => parseHostTarget(url)).toThrow("Invalid host connection");
  }
});

test.each([
  ["127.0.0.1:6868", "127.0.0.1:6868"],
  ["4321", "127.0.0.1:4321"],
  ["tcp://[::1]:4321?password=secret", "[::1]:4321"],
  ["tcp://example.com:6868?ssl=true", "example.com:6868"],
  ["ws://localhost:6868/ws", "localhost:6868"],
  ["wss://example.com/ws", "example.com:443"],
  ["unix:///tmp/alp.sock", "unix:///tmp/alp.sock"],
  ["/tmp/alp.sock", "unix:///tmp/alp.sock"],
  ["~/alp.sock", "unix://~/alp.sock"],
  ["pipe://\\\\.\\pipe\\alp", "pipe://\\\\.\\pipe\\alp"],
  ["\\\\.\\pipe\\alp", "pipe://\\\\.\\pipe\\alp"],
])("a daemon on this machine serving %s records listen address %s", (connection, listen) => {
  expect(localListenOfHostTarget(parseHostTarget(connection))).toBe(listen);
});

test.each(["ssh://box?daemonPort=7000", "relay://relay.example.test:443/srv_test?key=public-key"])(
  "%s does not dial a listen address directly",
  (connection) => {
    expect(localListenOfHostTarget(parseHostTarget(connection))).toBeNull();
  },
);

test("only targets whose bytes never leave this machine are local", () => {
  const local = (input: string) => isLocalHostTarget(parseHostTarget(input));
  expect(local("127.0.0.1:6868")).toBe(true);
  expect(local("6868")).toBe(true);
  expect(local("localhost:6868")).toBe(true);
  expect(local("ws://[::1]:6868/ws")).toBe(true);
  expect(local("unix:///tmp/alp.sock")).toBe(true);
  expect(local("pipe://alp")).toBe(true);
  expect(local("192.168.1.12:6868")).toBe(false);
  expect(local("wss://devbox.example.com/ws")).toBe(false);
  // The SSH tunnel endpoint is loopback, but the bytes cross the SSH connection.
  expect(local("ssh://devbox.example.com")).toBe(false);
  // A relay on this machine still forwards to a daemon that may be anywhere.
  const offer = {
    v: 2,
    serverId: "srv_local_relay",
    daemonPublicKeyB64: "a".repeat(44),
    relay: { endpoint: "127.0.0.1:8787" },
  };
  expect(
    local(
      `https://app.paseo.sh/#offer=${Buffer.from(JSON.stringify(offer)).toString("base64url")}`,
    ),
  ).toBe(false);
});
