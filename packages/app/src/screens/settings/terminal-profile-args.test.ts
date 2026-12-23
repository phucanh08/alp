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
    expect(parseProfileArgs(`"say \\"hi\\"" it\\'s 'C:\\path' a\\ b`)).toEqual([
      'say "hi"',
      "it's",
      "C:\\path",
      "a b",
    ]);
  });

  it("keeps backslashes in Windows and UNC paths", () => {
    expect(parseProfileArgs(String.raw`-File C:\scripts\init.ps1 \\server\share`)).toEqual([
      "-File",
      String.raw`C:\scripts\init.ps1`,
      String.raw`\\server\share`,
    ]);
    expect(parseProfileArgs("'C:\\Program Files\\x.exe' dir\\")).toEqual([
      "C:\\Program Files\\x.exe",
      "dir\\",
    ]);
  });

  it("reads back every list it writes", () => {
    const alphabet = ["a", "Z", " ", "\t", "'", '"', "\\", ":", "-", "=", "é"];
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const randomArg = () => {
      let arg = "";
      for (let length = random(7); length > 0; length -= 1) {
        arg += alphabet[random(alphabet.length)];
      }
      return arg;
    };
    for (let run = 0; run < 2000; run += 1) {
      const args = Array.from({ length: 1 + random(4) }, randomArg);
      expect(parseProfileArgs(formatProfileArgs(args)) ?? []).toEqual(args);
    }
    for (const args of [
      [String.raw`C:\scripts\init.ps1`],
      [String.raw`\\server\share`],
      ["it's\\"],
    ]) {
      expect(parseProfileArgs(formatProfileArgs(args))).toEqual(args);
    }
    expect(formatProfileArgs([String.raw`C:\scripts\init.ps1`])).toBe(
      String.raw`C:\scripts\init.ps1`,
    );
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
