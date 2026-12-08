import { describe, expect, it } from "vitest";
import { decisionQuestions, hostMainModeChoice, isWorkspaceOptedIn } from "./index";
import { draftToChange } from "./entry-sheet";
import { workspaceChoice, workspaceChoicePatch } from "./use-utracode";

describe("utracode app helpers", () => {
  it("resolves a workspace from its own flag, then the host default", () => {
    expect(isWorkspaceOptedIn({ metadata: { utracode: true } })).toBe(true);
    expect(isWorkspaceOptedIn({ metadata: { utracode: "yes" } })).toBe(false);
    expect(isWorkspaceOptedIn({})).toBe(false);
    expect(isWorkspaceOptedIn({}, true)).toBe(true);
    expect(isWorkspaceOptedIn({ metadata: { utracode: false } }, true)).toBe(false);
    expect(isWorkspaceOptedIn({ metadata: { utracode: true } }, false)).toBe(true);
  });

  it("maps the three workspace choices to metadata and back, inherit removing the flag", () => {
    expect(workspaceChoicePatch("on")).toEqual({ utracode: true });
    expect(workspaceChoicePatch("off")).toEqual({ utracode: false });
    expect(workspaceChoicePatch("inherit")).toEqual({ utracode: null });
    expect(workspaceChoice({ utracode: true })).toBe("on");
    expect(workspaceChoice({ utracode: false })).toBe("off");
    expect(workspaceChoice({ utracode: "yes" })).toBe("inherit");
    expect(workspaceChoice(undefined)).toBe("inherit");
  });

  it("offers the host's UtraCode button default only when the host can store it", () => {
    expect(hostMainModeChoice(true, "workflow-first")).toBe("workflow-first");
    expect(hostMainModeChoice(true, "flexible")).toBe("flexible");
    expect(hostMainModeChoice(false, "workflow-first")).toBeUndefined();
    expect(hostMainModeChoice(true, undefined)).toBeUndefined();
  });

  it("extracts decision questions from strings and objects", () => {
    expect(decisionQuestions(undefined)).toEqual([]);
    expect(decisionQuestions(["A?", { question: "B?" }, { prompt: "C?" }])).toEqual([
      "A?",
      "B?",
      "C?",
    ]);
  });

  it("maps each draft kind to its library change", () => {
    const script = { kind: "script", value: { id: "x", content: "c" } } as const;
    expect(draftToChange(script, true)).toEqual({
      op: "save_script",
      script: { id: "x", content: "c" },
      overwrite: true,
    });
  });
});
