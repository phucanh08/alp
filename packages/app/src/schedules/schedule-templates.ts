import type { ScheduleFormDraft } from "@/schedules/schedule-form-model";

export type ScheduleTemplateIcon =
  | "standup"
  | "pull-request"
  | "tests"
  | "changelog"
  | "dependencies"
  | "security";

export interface ScheduleTemplate {
  id: string;
  name: string;
  description: string;
  icon: ScheduleTemplateIcon;
  prompt: string;
  expression: string;
}

/**
 * Starting points shown under the Templates tab and below an empty schedule
 * list. Picking one opens the New schedule form prefilled; the user still picks
 * the project and model.
 */
export const SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
  {
    id: "daily-standup",
    name: "Daily standup",
    description: "What changed since yesterday, what is open, and what is blocked.",
    icon: "standup",
    expression: "0 9 * * 1-5",
    prompt:
      "Write a short standup note for this project. Summarize the commits since yesterday, list open pull requests and branches with work in progress, and call out anything that looks blocked or broken. Keep it under 200 words.",
  },
  {
    id: "review-pull-requests",
    name: "Review pull requests",
    description: "Read open pull requests and flag anything risky.",
    icon: "pull-request",
    expression: "0 10 * * 1-5",
    prompt:
      "Review the open pull requests in this repository. For each one, summarize the change, point out risky code, missing tests or breaking changes, and suggest what to fix before merging. Do not push or merge anything.",
  },
  {
    id: "test-health",
    name: "Test health check",
    description: "Run the tests and report or fix what breaks.",
    icon: "tests",
    expression: "0 8 * * *",
    prompt:
      "Run the project's type check, lint and test commands. If something fails, find the cause. Fix it when the fix is small and safe; otherwise write up the failure, the likely cause and a suggested fix.",
  },
  {
    id: "weekly-changelog",
    name: "Weekly changelog",
    description: "A Friday summary of what shipped this week.",
    icon: "changelog",
    expression: "0 16 * * 5",
    prompt:
      "Write a changelog for the past week from the git history of this project. Group the changes into Features, Fixes and Internal, write each entry in plain language, and link the commit or pull request.",
  },
  {
    id: "dependency-updates",
    name: "Dependency updates",
    description: "Find outdated or vulnerable dependencies and propose upgrades.",
    icon: "dependencies",
    expression: "0 9 * * 1",
    prompt:
      "Check this project's dependencies for available updates and known vulnerabilities. List what is outdated, which upgrades are safe, and which need code changes. Do not change the lockfile unless an upgrade is a patch release.",
  },
  {
    id: "security-review",
    name: "Security review",
    description: "A monthly pass over secrets, auth and risky code.",
    icon: "security",
    expression: "0 9 1 * *",
    prompt:
      "Do a security review of this repository. Look for committed secrets, unsafe input handling, missing auth checks and risky shell or SQL usage. Report each finding with the file, the risk and a suggested fix.",
  },
];

export function scheduleTemplateDraft(
  template: ScheduleTemplate,
  timezone: string,
): ScheduleFormDraft {
  return {
    name: template.name,
    prompt: template.prompt,
    cadence: { type: "cron", expression: template.expression, timezone },
  };
}
