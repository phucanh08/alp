import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bundledAgentSources, bundledWorkflowSources } from "./bundled.gen.js";
import { MODEL_FAMILIES, parseAgentSource, parseGuideSource } from "./definitions.js";

describe("bundled UtraCode assets", () => {
  it("matches the sources in ./assets", () => {
    const script = fileURLToPath(
      new URL("../../../scripts/sync-utracode-assets.mjs", import.meta.url),
    );
    expect(() =>
      execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" }),
    ).not.toThrow();
  });

  it("keeps bundled model defaults independent of release versions", () => {
    for (const [id, source] of Object.entries(bundledAgentSources)) {
      const { provider, model } = parseAgentSource(id, source);
      if (id === "worker") continue;
      expect(provider && MODEL_FAMILIES[provider], id).toContain(model);
    }
  });

  it("parses every agent and workflow, and every workflow names agents that exist", () => {
    for (const [id, source] of Object.entries(bundledAgentSources)) parseAgentSource(id, source);
    for (const [id, source] of Object.entries(bundledWorkflowSources)) {
      const guide = parseGuideSource(id, source);
      expect(bundledAgentSources[guide.agent], `${id} lead ${guide.agent}`).toBeDefined();
      for (const member of guide.team) {
        expect(bundledAgentSources[member.agent], `${id} member ${member.agent}`).toBeDefined();
      }
    }
  });
});
