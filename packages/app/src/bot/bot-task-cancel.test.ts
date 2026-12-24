import type { BotTask } from "@alp/protocol/bot-tasks";
import { describe, expect, it, vi } from "vitest";
import { cancelTaskWithConfirm } from "./bot-task-cancel";
import { getBotCopy } from "./bot-copy";

const copy = getBotCopy("vi").tasks.cancelRunning;

function task(status: BotTask["status"]): BotTask {
  return {
    id: "t15",
    botId: "devops",
    number: 15,
    title: "Dọn image",
    description: "",
    createdBy: { kind: "user" },
    status,
    question: null,
    result: null,
    error: null,
    replies: [],
    attempts: 1,
    createdAt: "2026-12-22T10:00:00.000Z",
    updatedAt: "2026-12-22T10:00:00.000Z",
  };
}

describe("cancelTaskWithConfirm", () => {
  it("asks first for a running task, with the words that say what cancelling does", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const cancel = vi.fn().mockResolvedValue(undefined);
    expect(await cancelTaskWithConfirm({ task: task("running"), copy, confirm, cancel })).toBe(
      true,
    );
    expect(confirm).toHaveBeenCalledWith({
      title: "Huỷ việc #15?",
      message: copy.body,
      confirmLabel: copy.confirm,
      cancelLabel: copy.keep,
      destructive: true,
    });
    expect(copy.body).toContain("dừng lượt đang chạy");
    expect(cancel).toHaveBeenCalledWith("t15");
  });

  it("does nothing when the user keeps the task", async () => {
    const cancel = vi.fn();
    const confirm = vi.fn().mockResolvedValue(false);
    expect(await cancelTaskWithConfirm({ task: task("running"), copy, confirm, cancel })).toBe(
      false,
    );
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancels a task that has not started without asking, and lets a daemon error through", async () => {
    const confirm = vi.fn();
    const cancel = vi.fn().mockRejectedValue(new Error("No task t15"));
    await expect(
      cancelTaskWithConfirm({ task: task("queued"), copy, confirm, cancel }),
    ).rejects.toThrow("No task t15");
    expect(confirm).not.toHaveBeenCalled();
  });
});
