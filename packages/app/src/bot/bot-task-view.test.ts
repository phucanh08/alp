import type { BotTask } from "@alp/protocol/bot-tasks";
import { describe, expect, it } from "vitest";
import {
  countTasksNeedingUser,
  describeRowNote,
  describeTaskAuthor,
  describeTaskNote,
  groupBotTasks,
  replySubject,
  describeBlocked,
  resolveReplyTask,
  taskCanCancel,
  taskCanEdit,
  taskCanMoveFirst,
  taskCanRetry,
} from "./bot-task-view";

function task(number: number, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: `t${number}`,
    botId: "devops",
    number,
    title: `Việc ${number}`,
    description: "",
    createdBy: { kind: "user" },
    status: "queued",
    question: null,
    result: null,
    error: null,
    replies: [],
    attempts: 0,
    createdAt: `2026-12-22T10:00:0${number % 10}.000Z`,
    updatedAt: `2026-12-22T10:00:0${number % 10}.000Z`,
    ...overrides,
  };
}

const idsOf = (tasks: readonly BotTask[], id: string, botId = "devops") =>
  groupBotTasks(tasks, botId)
    .find((group) => group.id === id)
    ?.rows.map((row) => row.task.number);

describe("groupBotTasks", () => {
  it("puts waiting and failed tasks under 'needs you', then running, queued, done in that order", () => {
    const tasks = [
      task(1, { status: "done" }),
      task(2, { status: "queued" }),
      task(3, { status: "running" }),
      task(4, { status: "waiting_user", question: "Deploy?" }),
      task(5, { status: "failed", error: "boom" }),
    ];
    const groups = groupBotTasks(tasks, "devops");
    expect(groups.map((group) => group.id)).toEqual(["needs_you", "running", "queued", "done"]);
    expect(idsOf(tasks, "needs_you")).toEqual([4, 5]);
    expect(groups[0].rows.map((row) => row.state)).toEqual(["waiting", "failed"]);
  });

  it("leaves out empty groups and returns nothing for a Bot with no tasks", () => {
    expect(groupBotTasks([task(1, { status: "done" })], "devops").map((g) => g.id)).toEqual([
      "done",
    ]);
    expect(groupBotTasks([task(1)], "other")).toEqual([]);
    expect(groupBotTasks([], "devops")).toEqual([]);
  });

  it("keeps the daemon's queue order for waiting and queued tasks", () => {
    const tasks = [task(9), task(3), task(7)];
    expect(idsOf(tasks, "queued")).toEqual([9, 3, 7]);
  });

  it("lists finished work newest first and shows cancelled tasks there", () => {
    const tasks = [
      task(1, { status: "done", updatedAt: "2026-12-22T09:00:00.000Z" }),
      task(2, { status: "cancelled", updatedAt: "2026-12-22T11:00:00.000Z" }),
      task(3, { status: "done", updatedAt: "2026-12-22T10:00:00.000Z" }),
    ];
    expect(idsOf(tasks, "done")).toEqual([2, 3, 1]);
    const states = groupBotTasks(tasks, "devops")[0].rows.map((row) => row.state);
    expect(states).toEqual(["cancelled", "done", "done"]);
  });

  it("marks only the first queued task as next, and only after the user answered it", () => {
    const answered = task(14, { replies: [{ id: "r1", text: "ok", at: "2026-12-22T10:00:00Z" }] });
    const states = (tasks: BotTask[]) =>
      groupBotTasks(tasks, "devops")[0].rows.map((row) => row.state);
    expect(states([answered, task(16), task(18)])).toEqual(["next", "queued", "queued"]);
    // An answered task that is not first is not "next"; a first task nobody answered is not either.
    expect(states([task(16), answered])).toEqual(["queued", "queued"]);
    expect(states([task(16), task(18)])).toEqual(["queued", "queued"]);
  });

  it("only groups the tasks of the asked Bot", () => {
    const tasks = [task(1), task(2, { botId: "cafe", status: "waiting_user" })];
    expect(groupBotTasks(tasks, "cafe").map((group) => group.id)).toEqual(["needs_you"]);
  });
});

describe("countTasksNeedingUser", () => {
  it("counts waiting and failed tasks per Bot, and agrees with the 'needs you' group", () => {
    const tasks = [
      task(1, { status: "waiting_user" }),
      task(2, { status: "failed" }),
      task(3, { status: "running" }),
      task(4, { botId: "cafe", status: "waiting_user" }),
      task(5, { botId: "cafe", status: "done" }),
    ];
    const counts = countTasksNeedingUser(tasks);
    expect(counts.get("devops")).toBe(2);
    expect(counts.get("cafe")).toBe(1);
    expect(counts.get("none")).toBeUndefined();
    expect(groupBotTasks(tasks, "devops")[0].rows).toHaveLength(counts.get("devops")!);
  });
});

describe("resolveReplyTask", () => {
  const tasks = [
    task(14, { status: "waiting_user" }),
    task(17, { status: "waiting_user" }),
    task(15, { status: "running" }),
  ];

  it("returns only the picked task, so answering #17 never touches #14", () => {
    expect(resolveReplyTask(tasks, "devops", "t17")?.number).toBe(17);
    expect(resolveReplyTask(tasks, "devops", "t14")?.number).toBe(14);
  });

  it("drops the pick once the task no longer waits, or belongs to another Bot", () => {
    expect(resolveReplyTask(tasks, "devops", "t15")).toBeNull();
    expect(resolveReplyTask(tasks, "devops", "gone")).toBeNull();
    expect(resolveReplyTask(tasks, "cafe", "t17")).toBeNull();
    expect(resolveReplyTask(tasks, "devops", null)).toBeNull();
    const answered = [task(17, { status: "queued" })];
    expect(resolveReplyTask(answered, "devops", "t17")).toBeNull();
  });
});

describe("task actions", () => {
  it("allows each action only where the daemon does", () => {
    expect(taskCanEdit(task(1, { status: "queued" }))).toBe(true);
    expect(taskCanEdit(task(1, { status: "running" }))).toBe(false);
    expect(taskCanCancel(task(1, { status: "running" }))).toBe(true);
    expect(taskCanCancel(task(1, { status: "done" }))).toBe(false);
    expect(taskCanRetry(task(1, { status: "failed" }))).toBe(true);
    expect(taskCanRetry(task(1, { status: "cancelled" }))).toBe(true);
    expect(taskCanRetry(task(1, { status: "done" }))).toBe(false);
  });

  it("offers 'make first' only to a queued task that is not already first", () => {
    const tasks = [task(1), task(2), task(3, { status: "running" })];
    expect(taskCanMoveFirst(tasks[0], tasks)).toBe(false);
    expect(taskCanMoveFirst(tasks[1], tasks)).toBe(true);
    expect(taskCanMoveFirst(tasks[2], tasks)).toBe(false);
  });
});

describe("describeBlocked", () => {
  const tasks = [task(1)];
  it("asks the user only for the codes they can act on", () => {
    for (const code of [
      "not_set_up",
      "no_ready_provider",
      "provider_not_ready",
      "model_not_found",
      "open_failed",
    ]) {
      expect(describeBlocked(tasks, "devops", code)).toEqual({ kind: "card", code });
    }
  });

  it("says nothing for no agent yet or no block, and only a light line while opening", () => {
    expect(describeBlocked(tasks, "devops", null)).toBeNull();
    expect(describeBlocked(tasks, "devops", "no_agent")).toBeNull();
    expect(describeBlocked(tasks, "devops", "opening")).toEqual({ kind: "line", code: "opening" });
  });

  it("reads a code it does not know as a plain wait", () => {
    expect(describeBlocked(tasks, "devops", "something_new")).toEqual({
      kind: "line",
      code: "unknown",
    });
  });

  it("is silent when the Bot has no queued work or the queue is another Bot's", () => {
    expect(describeBlocked([task(1, { status: "done" })], "devops", "open_failed")).toBeNull();
    expect(describeBlocked(tasks, "cafe", "open_failed")).toBeNull();
  });
});

const reasons = {
  known: { no_report: "Bot dừng mà chưa báo kết quả", stopped: "Lượt làm việc bị dừng" },
  unknown: "Đang chờ anh",
};
const withReason = (code: string | null, overrides: Partial<BotTask> = {}): BotTask =>
  task(1, { status: "waiting_user", waitingReason: code, ...overrides });

describe("describeTaskNote", () => {
  it("shows the error of a failed task and the question of a Bot that asked", () => {
    expect(describeTaskNote(task(1, { status: "failed", error: "hết hạn mức" }), reasons)).toBe(
      "hết hạn mức",
    );
    expect(describeTaskNote(withReason(null, { question: "Deploy?" }), reasons)).toBe("Deploy?");
    expect(describeTaskNote(task(3, { status: "done" }), reasons)).toBeNull();
  });

  it("translates the code the daemon set, and never shows a code it does not know", () => {
    expect(describeTaskNote(withReason("no_report"), reasons)).toBe("Bot dừng mà chưa báo kết quả");
    expect(describeTaskNote(withReason("stopped"), reasons)).toBe("Lượt làm việc bị dừng");
    expect(describeTaskNote(withReason("later_code"), reasons)).toBe("Đang chờ anh");
  });

  it("reads an older daemon that sends no code as the Bot's question", () => {
    expect(describeTaskNote(withReason(null, { question: "câu cũ" }), reasons)).toBe("câu cũ");
    const older = { ...withReason(null, { question: "câu cũ" }) };
    delete older.waitingReason;
    expect(describeTaskNote(older, reasons)).toBe("câu cũ");
  });
});

describe("describeRowNote", () => {
  it("shows why a task failed, and a daemon wait reason, but not the Bot's question", () => {
    expect(describeRowNote(task(1, { status: "failed", error: "hết hạn mức" }), reasons)).toBe(
      "hết hạn mức",
    );
    expect(describeRowNote(withReason(null, { question: "Deploy?" }), reasons)).toBeNull();
    expect(describeRowNote(withReason("stopped"), reasons)).toBe("Lượt làm việc bị dừng");
    expect(describeRowNote(withReason("zzz"), reasons)).toBe("Đang chờ anh");
    expect(describeRowNote(task(4, { status: "queued" }), reasons)).toBeNull();
  });
});

describe("describeTaskAuthor", () => {
  const copy = {
    user: "Anh giao",
    agent: "Main giao",
    agentNamed: (title: string) => `Main “${title}”`,
  };

  it("names the user, or a Main by its session title when known", () => {
    expect(describeTaskAuthor(task(1), copy, () => null)).toBe("Anh giao");
    const fromMain = task(2, { createdBy: { kind: "agent", agentId: "a1" } });
    expect(describeTaskAuthor(fromMain, copy, () => "Sửa giỏ hàng")).toBe("Main “Sửa giỏ hàng”");
    expect(describeTaskAuthor(fromMain, copy, () => null)).toBe("Main giao");
    expect(describeTaskAuthor(fromMain, copy, () => "  ")).toBe("Main giao");
  });
});

describe("a Bot at a permission box", () => {
  const running = task(1, { status: "running" });
  const queued = task(2);

  it("moves its running task into the group that needs the user", () => {
    const groups = groupBotTasks([running, queued], "devops", true);
    expect(groups.map((group) => group.id)).toEqual(["needs_you", "queued"]);
    expect(groups[0].rows).toEqual([{ task: running, state: "permission" }]);
  });

  it("leaves a running task in Working when the Bot is not waiting", () => {
    expect(groupBotTasks([running], "devops").map((group) => group.id)).toEqual(["running"]);
  });

  it("counts the Bot once more, with or without a task", () => {
    const waiting = task(3, { status: "waiting_user" });
    expect(countTasksNeedingUser([running, waiting], new Set(["devops"])).get("devops")).toBe(2);
    expect(countTasksNeedingUser([], new Set(["default"])).get("default")).toBe(1);
    expect(countTasksNeedingUser([running]).get("devops")).toBeUndefined();
  });
});

describe("replySubject", () => {
  it("names the question being answered, not the task title", () => {
    const asked = task(1, { status: "waiting_user", question: "Deploy to staging or prod?" });
    expect(replySubject(asked)).toEqual({
      shown: "Deploy to staging or prod?",
      full: "Deploy to staging or prod?",
    });
  });

  it("cuts a long question for the chip and keeps all of it for the full label", () => {
    const long = `Which of the ${"very ".repeat(30)}long options do you want?`;
    const { shown, full } = replySubject(task(1, { status: "waiting_user", question: long }));
    expect(full).toBe(long);
    expect(shown.length).toBeLessThanOrEqual(60);
    expect(shown.endsWith("…")).toBe(true);
  });

  it("collapses line breaks and falls back to the title when the Bot asked nothing", () => {
    expect(replySubject(task(1, { status: "waiting_user", question: "A\n\nB" })).shown).toBe("A B");
    expect(
      replySubject(task(1, { status: "waiting_user", question: null, title: "Deploy" })).shown,
    ).toBe("Deploy");
  });
});
