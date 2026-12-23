import { describe, expect, it } from "vitest";
import { utracodeEn } from "./resources/utracode";
import { utracodeVi } from "./resources/utracode-vi";

function flattenStrings(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") return { [prefix]: value };
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) =>
      Object.entries(flattenStrings(child, prefix ? `${prefix}.${key}` : key)),
    ),
  );
}

function interpolations(value: string): string[] {
  return (value.match(/\{\{[^}]+\}\}/g) ?? []).sort();
}

// Names and code that read the same in Vietnamese.
const SAME_AS_ENGLISH = new Set([
  "section",
  "library.kind.agent",
  "library.kind.guide",
  "library.kind.script",
  "library.kind.skill",
  "runs.workspace",
  "runs.agents_one",
]);

describe("UtraCode Vietnamese strings", () => {
  const en = flattenStrings(utracodeEn);
  const vi = flattenStrings(utracodeVi);

  it("has every English key and no others", () => {
    expect(Object.keys(vi).sort()).toEqual(Object.keys(en).sort());
  });

  it("keeps every interpolation variable", () => {
    const mismatches = Object.keys(en).filter(
      (key) => interpolations(en[key]).join() !== interpolations(vi[key] ?? "").join(),
    );
    expect(mismatches).toEqual([]);
  });

  it("translates everything except names", () => {
    const untranslated = Object.keys(en).filter(
      (key) => en[key] === vi[key] && !SAME_AS_ENGLISH.has(key),
    );
    expect(untranslated).toEqual([]);
  });
});
