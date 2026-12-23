import { describe, expect, it } from "vitest";
import { botTasksEn, botTasksVi } from "./bot-tasks-copy";

describe("English counts of tasks that need the user", () => {
  it("say one in the singular", () => {
    expect(botTasksEn.sidebarNeedsUser(1)).toBe("1 task needs you");
    expect(botTasksEn.sidebarNeedsUser(3)).toBe("3 tasks need you");
    expect(botTasksEn.open(1)).toBe("Tasks, 1 needs you");
    expect(botTasksEn.open(2)).toBe("Tasks, 2 need you");
    expect(botTasksEn.delegated.waitingMany(1)).toBe("1 task needs you");
  });
});

describe("Vietnamese copy", () => {
  it("writes the Bot as the glossary does, never as a lower-case noun", () => {
    const text = JSON.stringify(botTasksVi, (_key, value) =>
      typeof value === "function" ? value(1, 2, 3) : value,
    );
    expect(text).not.toMatch(/(^|[^\w-])bot([^\w-]|$)/u);
  });
});
