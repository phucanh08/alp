import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_PROVIDER_DEFINITIONS } from "@alp/protocol/provider-manifest";
import { ALP_DOCS, ALP_REPO_URL } from "./alp-links";

const REPO_ROOT = join(__dirname, "../../../..");
const DOCS_PREFIX = `${ALP_REPO_URL}/blob/main/`;

// GitHub's heading slug for ASCII headings: lowercase, drop punctuation other than "-" and "_",
// spaces become "-", repeats get "-1", "-2".
function githubHeadingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    const match = inFence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const base = match[1]
      .replace(/`/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
      .replace(/ /g, "-");
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

describe("Alp docs links", () => {
  it.each(Object.entries(ALP_DOCS))("%s points at a file and heading in public-docs", (_, url) => {
    expect(url.startsWith(`${DOCS_PREFIX}public-docs/`)).toBe(true);
    const [path, anchor] = url.slice(DOCS_PREFIX.length).split("#");
    const file = join(REPO_ROOT, path);
    expect(existsSync(file), `${path} exists`).toBe(true);
    if (anchor) {
      expect(githubHeadingSlugs(readFileSync(file, "utf8"))).toContain(anchor);
    }
  });

  it("every built-in provider's help link points at a file in public-docs", () => {
    const urls = AGENT_PROVIDER_DEFINITIONS.flatMap((provider) => provider.docsUrl ?? []);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(`${DOCS_PREFIX}public-docs/providers/`), url).toBe(true);
      expect(existsSync(join(REPO_ROOT, url.slice(DOCS_PREFIX.length))), url).toBe(true);
    }
  });
});
