import { describe, expect, it } from "vitest";
import { mergeLaunchPrompts } from "../agent/merge-launch-prompts.js";
import pino from "pino";
import { BOT_METADATA_KEY, BOT_METADATA_VALUE } from "../agent/bot-tool-policy.js";
import {
  createSkillsLaunchPrompts,
  createUtracodeLaunchPrompts,
  disabledProvidersNotice,
  SUPERSEDED_PLUGIN_PROMPT_PREFIXES,
} from "./launch-prompts.js";
import type { UtracodeMainMode } from "./main-mode.js";
import { MAIN_INSTRUCTIONS, mainModeInstructions } from "./prompts.js";

function setup(
  disabled: string[] = [],
  metadata?: Record<string, unknown>,
  enabledByDefault = false,
  hostMode: UtracodeMainMode = "flexible",
) {
  return createUtracodeLaunchPrompts({
    library: {
      disabledProviders: async () => disabled,
      enabledByDefault: async () => enabledByDefault,
      mainMode: async () => hostMode,
    },
    workspaceMetadata: async () => metadata,
  });
}
const FLEXIBLE_MAIN = `${MAIN_INSTRUCTIONS}\n\n${mainModeInstructions("flexible")}`;
const WORKFLOW_FIRST_MAIN = `${MAIN_INSTRUCTIONS}\n\n${mainModeInstructions("workflow-first")}`;
const base = { labels: undefined, workspaceId: "w1", purpose: "interactive" };

describe("native launch prompts", () => {
  it("gives an opted-in Main the orchestration instructions", async () => {
    const result = await setup()({ ...base, labels: { "paseo.utracode": "main" } });
    expect(result?.prompts).toEqual([FLEXIBLE_MAIN]);
  });

  it("opts a Main in through workspace metadata", async () => {
    expect((await setup([], { utracode: true })(base))?.prompts).toEqual([FLEXIBLE_MAIN]);
  });

  it("gives every workspace the Main instructions by default, except an explicit off", async () => {
    expect((await setup([], undefined, true)(base))?.prompts).toEqual([FLEXIBLE_MAIN]);
    expect(await setup([], { utracode: false }, true)(base)).toBeNull();
  });

  it("tells a Main its UtraCode mode: its own choice, then the workspace's, then the host's", async () => {
    const main = { "paseo.utracode": "main" };
    expect(
      (await setup([], undefined, false, "workflow-first")({ ...base, labels: main }))?.prompts,
    ).toEqual([WORKFLOW_FIRST_MAIN]);
    expect(
      (await setup([], { utracodeMainMode: "workflow-first" })({ ...base, labels: main }))?.prompts,
    ).toEqual([WORKFLOW_FIRST_MAIN]);
    expect(
      (
        await setup(
          [],
          { utracodeMainMode: "workflow-first" },
          false,
          "workflow-first",
        )({
          ...base,
          labels: { ...main, "paseo.utracode.mode": "flexible" },
        })
      )?.prompts,
    ).toEqual([FLEXIBLE_MAIN]);
  });

  it("keeps the Bot flexible whatever the defaults say", async () => {
    const result = await setup(
      [],
      { utracodeMainMode: "workflow-first" },
      true,
      "workflow-first",
    )({
      ...base,
      metadata: { [BOT_METADATA_KEY]: BOT_METADATA_VALUE },
    });
    expect(result?.prompts).toEqual([FLEXIBLE_MAIN]);
  });

  it("states no small-work rule outside the mode text, so the create_worker description fits both modes", () => {
    expect(MAIN_INSTRUCTIONS).not.toContain("tự làm hoặc giao đúng một Worker");
    expect(mainModeInstructions("flexible")).toContain("tự làm hoặc giao đúng một Worker");
    expect(mainModeInstructions("workflow-first")).toContain("Main không tự sửa tệp");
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

describe("skills launch prompt", () => {
  const skill = {
    status: "ok" as const,
    name: "notes",
    description: "Write release notes",
    source: "repo" as const,
    dir: "/repo/.alp/skills/notes",
  };
  function skillsSetup(metadata?: Record<string, unknown>, listSkills = async () => [skill]) {
    const seen: string[] = [];
    const source = createSkillsLaunchPrompts({
      library: {
        enabledByDefault: async () => true,
        listSkills: async (cwd: string) => {
          seen.push(cwd);
          return listSkills();
        },
        listCommands: async () => [],
      },
      workspace: async (workspaceId) =>
        workspaceId === "w1" ? { cwd: "/repo-worktree", metadata } : null,
      logger: pino({ level: "silent" }),
    });
    return { source, seen };
  }

  it("lists skill names and descriptions for an interactive agent in a workspace", async () => {
    const { source, seen } = skillsSetup();
    const result = await source({ ...base, labels: { "paseo.utracode.depth": "2" } });
    expect(result?.prompts[0]).toContain("- notes: Write release notes");
    expect(seen).toEqual(["/repo-worktree"]);
  });

  it("adds nothing where UtraCode is off or without skills", async () => {
    expect(await skillsSetup({ utracode: false }).source(base)).toBeNull();
    expect(await skillsSetup(undefined, async () => []).source(base)).toBeNull();
    expect(await skillsSetup().source({ ...base, purpose: "title" })).toBeNull();
  });

  it("gives the Bot the skills of its own directory like any project", async () => {
    const result = await skillsSetup().source({
      ...base,
      metadata: { [BOT_METADATA_KEY]: BOT_METADATA_VALUE },
    });
    expect(result?.prompts[0]).toContain("- notes: Write release notes");
  });

  it("reports a failure to load instead of blocking the launch", async () => {
    const { source } = skillsSetup(undefined, async () => {
      throw new Error("disk gone");
    });
    expect((await source(base))?.prompts[0]).toContain("could not be loaded: disk gone");
  });
});
