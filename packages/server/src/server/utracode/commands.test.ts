import { describe, expect, it } from "vitest";
import {
  expandUtracodeCommand,
  utracodeCommandListing,
  UTRACODE_SLASH_COMMANDS,
} from "./commands.js";

describe("utracode slash commands", () => {
  it("bundles the three documentation commands with their hints", () => {
    expect(UTRACODE_SLASH_COMMANDS.map((c) => c.name)).toEqual([
      "docs-init",
      "docs-migrate",
      "docs-update",
    ]);
    expect(utracodeCommandListing()[0]).toMatchObject({ name: "docs-init", kind: "command" });
  });

  it("substitutes the user's text for $ARGUMENTS", () => {
    const prompt = expandUtracodeCommand("/docs-update only the server package");
    expect(prompt).toContain("only the server package");
    expect(prompt).not.toContain("$ARGUMENTS");
  });

  it("falls back to the command default when there are no arguments", () => {
    const prompt = expandUtracodeCommand("/docs-init");
    expect(prompt).toContain("mặc định toàn bộ repo");
  });

  it("leaves other text and unknown commands alone", () => {
    expect(expandUtracodeCommand("hello /docs-init")).toBeNull();
    expect(expandUtracodeCommand("/compact")).toBeNull();
    expect(expandUtracodeCommand("/docs-initx")).toBeNull();
  });
});
