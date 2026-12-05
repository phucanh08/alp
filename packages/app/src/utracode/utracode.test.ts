import { describe, expect, it } from "vitest";
import { decisionQuestions, isWorkspaceOptedIn } from "./index";
import { draftToChange } from "./entry-sheet";

describe("utracode app helpers", () => {
  it("reads opt-in only from workspace metadata set to true", () => {
    expect(isWorkspaceOptedIn({ metadata: { utracode: true } })).toBe(true);
    expect(isWorkspaceOptedIn({ metadata: { utracode: "yes" } })).toBe(false);
    expect(isWorkspaceOptedIn({})).toBe(false);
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
