import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

describe("supervisor lifecycle intents", () => {
  test("uses explicit shutdown and restart IPC intents", () => {
    const source = readFileSync(new URL("./supervisor.ts", import.meta.url), "utf8");
    const legacyShutdownReason = ["cli", "shutdown"].join("_");

    expect(source).toContain('"alp:shutdown"');
    expect(source).toContain('"alp:restart"');
    expect(source).toContain('"alp:fatal"');
    expect(source).not.toContain(legacyShutdownReason);
  });
});
