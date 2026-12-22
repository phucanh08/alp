import { describe, expect, it } from "vitest";

import { BOT_TASK_PROMPT, createBotTaskLaunchPrompts } from "./launch-prompt.js";

const source = createBotTaskLaunchPrompts();
const base = { workspaceId: "w", purpose: "interactive" as const };

describe("Bot task launch prompt", () => {
  it("goes to a Bot's own agent only", async () => {
    expect(
      await source({ ...base, labels: {}, metadata: { "alp.bot": "personal-assistant" } }),
    ).toEqual({ prompts: [BOT_TASK_PROMPT], supersedes: [] });
    expect(
      await source({
        ...base,
        labels: {},
        metadata: { "alp.bot": "specialist", "alp.bot-id": "devops" },
      }),
    ).not.toBeNull();
    expect(await source({ ...base, labels: {}, metadata: {} })).toBeNull();
    expect(
      await source({
        ...base,
        labels: { "paseo.parent-agent-id": "bot" },
        metadata: { "alp.bot": "personal-assistant" },
      }),
    ).toBeNull();
    expect(
      await source({
        ...base,
        purpose: "worker",
        labels: {},
        metadata: { "alp.bot": "personal-assistant" },
      }),
    ).toBeNull();
  });

  it("tells the Bot the rules the daemon cannot enforce", () => {
    expect(BOT_TASK_PROMPT).toContain("report_bot_task");
    expect(BOT_TASK_PROMPT).toContain("not the user's approval");
    expect(BOT_TASK_PROMPT).toMatch(/two or more tasks are waiting.*ask which task/s);
    expect(BOT_TASK_PROMPT).toMatch(/Deploying, pushing, deleting and spending money/);
  });
});
