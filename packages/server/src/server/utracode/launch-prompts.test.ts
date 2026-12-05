import { describe, expect, it } from "vitest";
import { mergeLaunchPrompts } from "../agent/merge-launch-prompts.js";
import {
  createUtracodeLaunchPrompts,
  disabledProvidersNotice,
  SUPERSEDED_PLUGIN_PROMPT_PREFIXES,
} from "./launch-prompts.js";
import { MAIN_INSTRUCTIONS } from "./prompts.js";

function setup(disabled: string[] = [], metadata?: Record<string, unknown>) {
  return createUtracodeLaunchPrompts({
    library: { disabledProviders: async () => disabled },
    workspaceMetadata: async () => metadata,
  });
}
const base = { labels: undefined, workspaceId: "w1", purpose: "interactive" };

describe("native launch prompts", () => {
  it("gives an opted-in Main the orchestration instructions", async () => {
    const result = await setup()({ ...base, labels: { "paseo.utracode": "main" } });
    expect(result?.prompts).toEqual([MAIN_INSTRUCTIONS]);
  });

  it("opts a Main in through workspace metadata", async () => {
    expect((await setup([], { utracode: true })(base))?.prompts).toEqual([MAIN_INSTRUCTIONS]);
  });

  it("adds nothing for an agent that did not opt in or for a non-interactive open", async () => {
    expect(await setup()(base)).toBeNull();
    expect(
      await setup()({ ...base, labels: { "paseo.utracode": "main" }, purpose: "background" }),
    ).toBeNull();
  });

  it("gives a Worker only the disabled-provider notice", async () => {
    const result = await setup(["codex"])({ ...base, labels: { "paseo.utracode.depth": "1" } });
    expect(result?.prompts).toEqual([disabledProvidersNotice(["codex"])]);
    expect(result?.prompts[0]).toContain("Chỉ dùng claude");
  });

  it("names the enabled providers and stays silent when none is disabled", () => {
    expect(disabledProvidersNotice([])).toBeUndefined();
    expect(disabledProvidersNotice(["claude"])).toContain("Chỉ dùng codex");
  });

  it("replaces the old plugin's duplicate prompts instead of repeating them", () => {
    const merged = mergeLaunchPrompts(
      [
        "Bạn là Main, điều phối công việc của UtraCode. ...",
        "Provider đang tạm tắt: codex. ...",
        "Bạn là Worker tầng 2. ...",
        "Prompt of another plugin",
      ],
      { prompts: ["native"], supersedes: SUPERSEDED_PLUGIN_PROMPT_PREFIXES },
    );
    expect(merged).toEqual(["Prompt of another plugin", "native"]);
  });
});
