import type { BotTask } from "@alp/protocol/bot-tasks";
import { describe, expect, it } from "vitest";
import {
  DELEGATED_FINISHED_VISIBLE_MS,
  delegatedPillSegments,
  delegatedStatusLabel,
  mismatchedBotHost,
  msUntilNextDelegatedExpiry,
  selectDelegatedTasks,
  summarizeDelegated,
} from "./bot-delegated";

const NOW = Date.parse("2026-12-23T10:00:00.000Z");

function task(number: number, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: `t${number}`,
    botId: "devops",
    number,
    title: `Việc ${number}`,
    description: "",
    createdBy: { kind: "agent", agentId: "main-1" },
    status: "queued",
    question: null,
    result: null,
    error: null,
    replies: [],
    attempts: 0,
    createdAt: "2026-12-23T09:59:00.000Z",
    updatedAt: "2026-12-23T09:59:00.000Z",
    ...overrides,
  };
}

const copy = {
  waitingOne: (bot: string) => `${bot} · Chờ anh`,
  waitingMany: (count: number) => `${count} việc chờ anh`,
  failed: (count: number) => `${count} việc lỗi`,
  given: (count: number) => `${count} việc đã giao`,
};
const names = (id: string) => (id === "devops" ? "DevOps" : id);
const segments = (tasks: BotTask[]) =>
  delegatedPillSegments(
    summarizeDelegated(selectDelegatedTasks(tasks, "main-1", NOW)),
    names,
    copy,
  );

describe("selectDelegatedTasks", () => {
  it("keeps only tasks that this session, and no other, gave to a Bot", () => {
    const tasks = [
      task(1),
      task(2, { createdBy: { kind: "agent", agentId: "main-2" } }),
      task(3, { createdBy: { kind: "user" } }),
    ];
    expect(selectDelegatedTasks(tasks, "main-1", NOW).map((t) => t.number)).toEqual([1]);
    expect(selectDelegatedTasks(tasks, "main-2", NOW).map((t) => t.number)).toEqual([2]);
    expect(selectDelegatedTasks(tasks, "nobody", NOW)).toEqual([]);
  });

  it("lists waiting, then failed, running, queued and finished work, newest finished first", () => {
    const tasks = [
      task(1, { status: "done", updatedAt: "2026-12-23T09:50:00.000Z" }),
      task(2, { status: "queued" }),
      task(3, { status: "running" }),
      task(4, { status: "failed" }),
      task(5, { status: "waiting_user" }),
      task(6, { status: "done", updatedAt: "2026-12-23T09:55:00.000Z" }),
    ];
    expect(selectDelegatedTasks(tasks, "main-1", NOW).map((t) => t.number)).toEqual([
      5, 4, 3, 2, 6, 1,
    ]);
  });

  it("drops finished work after a while, and never open work", () => {
    const old = new Date(NOW - DELEGATED_FINISHED_VISIBLE_MS - 1000).toISOString();
    const tasks = [
      task(1, { status: "done", updatedAt: old }),
      task(2, { status: "cancelled", updatedAt: old }),
      task(3, { status: "waiting_user", updatedAt: old }),
      task(4, { status: "queued", updatedAt: old }),
    ];
    expect(selectDelegatedTasks(tasks, "main-1", NOW).map((t) => t.number)).toEqual([3, 4]);
  });

  it("drops a failed task after a while too, and brings it back when it is run again", () => {
    const old = new Date(NOW - DELEGATED_FINISHED_VISIBLE_MS - 1000).toISOString();
    const recent = new Date(NOW - 60_000).toISOString();
    expect(
      selectDelegatedTasks([task(1, { status: "failed", updatedAt: old })], "main-1", NOW),
    ).toEqual([]);
    expect(
      selectDelegatedTasks([task(1, { status: "failed", updatedAt: recent })], "main-1", NOW).map(
        (t) => t.number,
      ),
    ).toEqual([1]);
    // Run again: the daemon queues it and stamps it anew.
    expect(
      selectDelegatedTasks([task(1, { status: "queued", updatedAt: recent })], "main-1", NOW).map(
        (t) => t.number,
      ),
    ).toEqual([1]);
  });
});

describe("mismatchedBotHost", () => {
  it("names the Bot's host only when it is another one than the Main's", () => {
    expect(mismatchedBotHost("host-b", "host-a")).toBe("host-b");
    expect(mismatchedBotHost("host-a", "host-a")).toBeNull();
    expect(mismatchedBotHost(null, "host-a")).toBeNull();
  });
});

describe("the pill", () => {
  it("is nothing when the session gave no task", () => {
    expect(segments([])).toEqual([]);
    expect(segments([task(1, { createdBy: { kind: "user" } })])).toEqual([]);
  });

  it("names the Bot of a single waiting task, with the orange mark", () => {
    expect(
      segments([task(14, { status: "waiting_user" }), task(15, { status: "running" })]),
    ).toEqual([{ bucket: "needs_input", text: "DevOps · Chờ anh" }]);
  });

  it("merges several waiting tasks into a count, and marks failures apart", () => {
    expect(
      segments([
        task(1, { status: "waiting_user" }),
        task(2, { status: "waiting_user", botId: "cafe" }),
        task(3, { status: "failed" }),
      ]),
    ).toEqual([
      { bucket: "needs_input", text: "2 việc chờ anh" },
      { bucket: "failed", text: "1 việc lỗi" },
    ]);
  });

  it("says how many were given when nothing needs the user", () => {
    expect(segments([task(1, { status: "done" }), task(2, { status: "running" })])).toEqual([
      { bucket: null, text: "2 việc đã giao" },
    ]);
  });
});

describe("a Bot waiting at a permission box", () => {
  const awaiting = new Set(["devops"]);
  const words = {
    waiting: "Chờ anh",
    permission: "Chờ anh cho phép",
    failed: "Lỗi",
    running: "Đang làm",
    queued: "Chờ",
    done: "Xong",
    cancelled: "Đã huỷ",
  };

  it("makes its running task read as waiting, first in the list, named by its Bot", () => {
    const rows = selectDelegatedTasks(
      [task(1, { status: "queued" }), task(2, { status: "running" })],
      "main-1",
      NOW,
      awaiting,
    );
    expect(rows.map((row) => row.number)).toEqual([2, 1]);
    const summary = summarizeDelegated(rows, awaiting);
    expect(summary).toMatchObject({ waiting: 1, onlyWaitingBotId: "devops" });
    expect(
      delegatedPillSegments(summary, () => "DevOps", {
        waitingOne: (name) => `${name} · Chờ anh`,
        waitingMany: (count) => `${count} việc chờ anh`,
        failed: (count) => `${count} việc lỗi`,
        given: (count) => `${count} việc đã giao`,
      }),
    ).toEqual([{ bucket: "needs_input", text: "DevOps · Chờ anh" }]);
  });

  it("says it waits for permission, and only for a running task of that Bot", () => {
    expect(delegatedStatusLabel(task(1, { status: "running" }), words, awaiting)).toBe(
      "Chờ anh cho phép",
    );
    expect(delegatedStatusLabel(task(1, { status: "running" }), words)).toBe("Đang làm");
    expect(
      delegatedStatusLabel(task(1, { status: "running", botId: "cafe" }), words, awaiting),
    ).toBe("Đang làm");
    expect(delegatedStatusLabel(task(1, { status: "queued" }), words, awaiting)).toBe("Chờ");
  });
});

describe("msUntilNextDelegatedExpiry", () => {
  const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

  it("waits for the nearest done, cancelled or failed task of this Main to expire", () => {
    const tasks = [
      task(1, { status: "done", updatedAt: at(10 * 60_000) }),
      task(2, { status: "failed", updatedAt: at(25 * 60_000) }),
      task(3, { status: "cancelled", updatedAt: at(5 * 60_000) }),
    ];
    expect(msUntilNextDelegatedExpiry(tasks, "main-1", NOW)).toBe(
      DELEGATED_FINISHED_VISIBLE_MS - 25 * 60_000,
    );
  });

  it("is null with nothing finished, ignores other Mains, and skips tasks already gone", () => {
    expect(msUntilNextDelegatedExpiry([task(1, { status: "running" })], "main-1", NOW)).toBeNull();
    expect(
      msUntilNextDelegatedExpiry(
        [task(1, { status: "failed", createdBy: { kind: "agent", agentId: "main-2" } })],
        "main-1",
        NOW,
      ),
    ).toBeNull();
    expect(
      msUntilNextDelegatedExpiry(
        [task(1, { status: "failed", updatedAt: at(DELEGATED_FINISHED_VISIBLE_MS + 1) })],
        "main-1",
        NOW,
      ),
    ).toBeNull();
  });
});
