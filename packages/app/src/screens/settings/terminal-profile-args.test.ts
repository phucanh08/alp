import { describe, expect, it } from "vitest";
import { formatProfileArgs, parseProfileArgs } from "./terminal-profile-args";

describe("terminal profile arguments", () => {
  it("splits on whitespace like before", () => {
    expect(parseProfileArgs("  -l   --login ")).toEqual(["-l", "--login"]);
    expect(parseProfileArgs("   ")).toBeUndefined();
  });

  it("keeps quoted spaces inside one argument", () => {
    expect(parseProfileArgs(`-c 'echo hello world' --name "my shell"`)).toEqual([
      "-c",
      "echo hello world",
      "--name",
      "my shell",
    ]);
    expect(parseProfileArgs(`--title="a b" ''`)).toEqual(["--title=a b", ""]);
    expect(parseProfileArgs(`"say \\"hi\\"" it\\'s 'C:\\path'`)).toEqual([
      'say "hi"',
      "it's",
      "C:\\path",
    ]);
  });

  it("reads an unclosed quote to the end of the line", () => {
    expect(parseProfileArgs(`-c 'echo hi`)).toEqual(["-c", "echo hi"]);
  });

  it("shows saved arguments so that editing them keeps the same list", () => {
    const lists = [
      ["-l"],
      ["-c", "echo hello world"],
      ["--name", "it's mine"],
      ['say "hi"', "C:\\path\\to dir", ""],
      ["'already-quoted'", "plain"],
    ];
    for (const args of lists) {
      expect(parseProfileArgs(formatProfileArgs(args)) ?? []).toEqual(args);
    }
    expect(formatProfileArgs(["-l", "--login"])).toBe("-l --login");
    expect(formatProfileArgs(["-c", "echo hello world"])).toBe("-c 'echo hello world'");
    expect(formatProfileArgs(undefined)).toBe("");
  });
});
