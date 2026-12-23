/**
 * @vitest-environment jsdom
 */
import type { BotTask } from "@alp/protocol/bot-tasks";
import type { ReactElement } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotTaskRequestError } from "@alp/client";
import { BOT_TASK_QUESTION_CHANGED } from "@alp/protocol/bot-tasks";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { useBotReplyIntentStore } from "@/stores/bot-reply-intent-store";
import { getBotCopy } from "./bot-copy";
import { useBotReplyController } from "./use-bot-reply";
import type { BotTasksController } from "./use-bot-tasks";

const mocks = vi.hoisted(() => ({
  reply:
    vi.fn<
      (request: { id: string; replyId: string; questionId?: string; text: string }) => Promise<void>
    >(),
}));
vi.mock("./use-bot-tasks", () => {
  const actions = { reply: (request: never) => mocks.reply(request) };
  return { useBotTaskActions: () => actions };
});
vi.mock("@/components/bot/tasks/bot-reply-chip", () => ({ BotReplyChip: () => null }));

function task(number: number, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: `t${number}`,
    botId: "devops",
    number,
    title: `Việc ${number}`,
    description: "",
    createdBy: { kind: "user" },
    status: "waiting_user",
    question: "?",
    result: null,
    error: null,
    replies: [],
    attempts: 1,
    createdAt: "2026-12-22T10:00:00.000Z",
    updatedAt: "2026-12-22T10:00:00.000Z",
    ...overrides,
  };
}

const copy = getBotCopy("en");
let refresh: () => Promise<void> = async () => {};
const controller = (tasks: BotTask[]) =>
  ({
    tasks,
    supported: true,
    status: "ready",
    error: null,
    blocked: null,
    refresh: () => refresh(),
  }) as unknown as BotTasksController;

function setup(initial: BotTask[], chatAvailable = true) {
  const onSent = vi.fn();
  const hook = renderHook(
    ({ tasks }: { tasks: BotTask[] }) =>
      useBotReplyController({
        serverId: "s1",
        botId: "devops",
        controller: controller(tasks),
        copy,
        chatAvailable,
        onSent,
      }),
    { initialProps: { tasks: initial } },
  );
  return { hook, onSent };
}

// A hook left mounted would still listen to the store and take a request meant for the next test.
afterEach(cleanup);

beforeEach(() => {
  refresh = async () => {};
  useBotReplyIntentStore.setState({ intent: null });
  useBotTaskStore.setState({ byHost: {}, changes: {} });
  mocks.reply.mockReset();
  mocks.reply.mockResolvedValue(undefined);
});

describe("useBotReplyController", () => {
  it("picks the task a Main's strip asked for, once the chat can take the answer", () => {
    useBotReplyIntentStore.getState().request({ serverId: "s1", botId: "devops", taskId: "t17" });
    const { hook } = setup([task(14), task(17)]);
    expect(hook.result.current.reply?.key).toBe("t17");
    expect(useBotReplyIntentStore.getState().intent).toBeNull();
  });

  it("keeps the request for a chat that is not there yet, and ignores one for another Bot", () => {
    useBotReplyIntentStore.getState().request({ serverId: "s1", botId: "devops", taskId: "t17" });
    const { hook } = setup([task(17)], false);
    expect(hook.result.current.reply).toBeNull();
    expect(useBotReplyIntentStore.getState().intent?.taskId).toBe("t17");
    useBotReplyIntentStore.getState().request({ serverId: "s1", botId: "other", taskId: "t17" });
    const second = setup([task(17)]);
    expect(second.hook.result.current.reply).toBeNull();
  });

  it("answers only the picked task and leaves the other waiting", async () => {
    const { hook, onSent } = setup([task(14), task(17)]);
    act(() => hook.result.current.select(task(17)));
    await act(() => hook.result.current.reply!.submit({ text: "yes", hasAttachments: false }));
    expect(mocks.reply).toHaveBeenCalledTimes(1);
    expect(mocks.reply.mock.calls[0][0]).toMatchObject({ id: "t17", text: "yes" });
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(hook.result.current.reply).toBeNull();
  });

  it("labels the chip with the question being answered, cut, and the whole question for readers", () => {
    const long = `Which of the ${"very ".repeat(30)}long options?`;
    const { hook } = setup([task(17, { question: long })]);
    act(() => hook.result.current.select(task(17, { question: long })));
    const chip = hook.result.current.reply!.slot as ReactElement<{
      label: string;
      fullLabel: string;
    }>;
    expect(chip.props.label.length).toBeLessThan(`${copy.tasks.reply.chip(17, long)}`.length);
    expect(chip.props.label.endsWith("…")).toBe(true);
    expect(chip.props.fullLabel).toBe(copy.tasks.reply.chip(17, long));
  });

  it("has no chip without a chat, and refuses files", async () => {
    expect(setup([task(17)], false).hook.result.current.reply).toBeNull();
    const { hook } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    await expect(
      hook.result.current.reply!.submit({ text: "x", hasAttachments: true }),
    ).rejects.toThrow(copy.tasks.reply.noAttachments);
    expect(mocks.reply).not.toHaveBeenCalled();
  });

  it("drops the chip when the task stops waiting, and does not bring it back", () => {
    const { hook } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    expect(hook.result.current.reply).not.toBeNull();
    hook.rerender({ tasks: [task(17, { status: "queued" })] });
    expect(hook.result.current.reply).toBeNull();
    hook.rerender({ tasks: [task(17)] });
    expect(hook.result.current.reply).toBeNull();
  });

  it("keeps the chip after a failed send, even if the task stopped waiting, so a retry is not a chat message", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("offline"));
    const { hook } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "yes", hasAttachments: false })),
    ).rejects.toThrow("offline");

    hook.rerender({ tasks: [task(17, { status: "queued" })] });
    const chip = hook.result.current.reply;
    expect(chip).not.toBeNull();
    // The daemon did not save it: the text stays and nothing goes to chat.
    await expect(act(() => chip!.submit({ text: "yes", hasAttachments: false }))).rejects.toThrow(
      copy.tasks.reply.notWaiting,
    );
    expect(mocks.reply).toHaveBeenCalledTimes(1);
  });

  it("finishes a retry when the daemon had saved the answer after all", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("lost response"));
    const { hook, onSent } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "yes", hasAttachments: false })),
    ).rejects.toThrow();
    const replyId = mocks.reply.mock.calls[0][0].replyId;

    hook.rerender({
      tasks: [task(17, { status: "queued", replies: [{ id: replyId, text: "yes", at: "x" }] })],
    });
    await act(() => hook.result.current.reply!.submit({ text: "yes", hasAttachments: false }));
    expect(mocks.reply).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(hook.result.current.reply).toBeNull();
  });

  it("ignores another pick while an answer is out, and a slow success does not remove it", async () => {
    let finish: () => void = () => {};
    mocks.reply.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const { hook } = setup([task(14), task(17)]);
    act(() => hook.result.current.select(task(17)));
    let sending: Promise<void> = Promise.resolve();
    act(() => {
      sending = hook.result.current.reply!.submit({ text: "yes", hasAttachments: false });
    });
    act(() => hook.result.current.select(task(14)));
    expect(hook.result.current.reply?.key).toBe("t17");
    await act(async () => {
      finish();
      await sending;
    });
    expect(mocks.reply.mock.calls[0][0].id).toBe("t17");
    expect(hook.result.current.reply).toBeNull();
  });

  it("keeps the pick and the unconfirmed answer while the chat is away, and brings the chip back", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("offline"));
    const tasks = [task(17)];
    const onSent = vi.fn();
    const hook = renderHook(
      ({ chat }: { chat: boolean }) =>
        useBotReplyController({
          serverId: "s1",
          botId: "devops",
          controller: controller(tasks),
          copy,
          chatAvailable: chat,
          onSent,
        }),
      { initialProps: { chat: true } },
    );
    act(() => hook.result.current.select(task(17)));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "yes", hasAttachments: false })),
    ).rejects.toThrow("offline");

    hook.rerender({ chat: false });
    expect(hook.result.current.reply).toBeNull();
    hook.rerender({ chat: true });
    expect(hook.result.current.reply?.key).toBe("t17");
  });

  it("sends the questionId of the question the user was reading", async () => {
    const { hook } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply.mock.calls[0][0]).toMatchObject({ id: "t17", questionId: "q1" });
  });

  it("treats a retry as done when its answer was saved, even if the Bot now asks something else", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("lost response"));
    const { hook, onSent } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow();
    const firstId = mocks.reply.mock.calls[0][0].replyId;

    // The first "ok" got through; the Bot has asked again, so the task waits on question q2.
    hook.rerender({
      tasks: [task(17, { questionId: "q2", replies: [{ id: firstId, text: "ok", at: "x" }] })],
    });
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("retries a lost response with the same replyId and the original questionId", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("lost response"));
    const { hook } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow();
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    const [first, second] = mocks.reply.mock.calls.map((call) => call[0]);
    expect(second).toEqual(first);
  });

  it("keeps the text and shows the new question when the daemon says it changed", async () => {
    mocks.reply.mockRejectedValueOnce(
      new BotTaskRequestError({
        requestId: "r",
        error: "The Bot asked a new question",
        code: BOT_TASK_QUESTION_CHANGED,
      }),
    );
    const { hook, onSent } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(onSent).not.toHaveBeenCalled();
    // The list catches up with the new question: the notice named the old one on the chip, so the
    // user is told again before anything goes out.
    hook.rerender({ tasks: [task(17, { questionId: "q2", question: "Which region?" })] });
    const chip = hook.result.current.reply!.slot as ReactElement<{ label: string }>;
    expect(chip.props.label).toContain("Which region?");
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(mocks.reply).toHaveBeenCalledTimes(1);
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply).toHaveBeenCalledTimes(2);
    expect(mocks.reply.mock.calls[1][0]).toMatchObject({ questionId: "q2" });
    expect(mocks.reply.mock.calls[1][0].replyId).not.toBe(mocks.reply.mock.calls[0][0].replyId);
  });

  it("after a refusal reads the new question first, so the next send needs no second notice", async () => {
    mocks.reply.mockRejectedValueOnce(
      new BotTaskRequestError({
        requestId: "r",
        error: "The Bot asked a new question",
        code: BOT_TASK_QUESTION_CHANGED,
      }),
    );
    // The read the refusal triggers brings the daemon's new question into the store.
    refresh = async () =>
      useBotTaskStore.getState().setList("s1", [task(17, { questionId: "q2" })], []);
    const { hook } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    hook.rerender({ tasks: [task(17, { questionId: "q2" })] });
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply).toHaveBeenCalledTimes(2);
    expect(mocks.reply.mock.calls[1][0]).toMatchObject({ questionId: "q2" });
  });

  it("answers the question on the chip at the next send, and announces one that changes after the notice", async () => {
    const { hook } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    hook.rerender({ tasks: [task(17, { questionId: "q2" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    // The Bot asks a third question after the user saw the notice.
    hook.rerender({ tasks: [task(17, { questionId: "q3" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(mocks.reply).not.toHaveBeenCalled();
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply.mock.calls[0][0]).toMatchObject({ questionId: "q3" });
  });

  it("starts a Main-strip pick from a clean state, even right after a question-changed notice", async () => {
    const { hook } = setup([task(14, { questionId: "a1" }), task(17, { questionId: "b1" })]);
    act(() => hook.result.current.select(task(14, { questionId: "a1" })));
    hook.rerender({ tasks: [task(14, { questionId: "a2" }), task(17, { questionId: "b1" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    // The strip sends the user to #17, whose question moves before the first send.
    act(() =>
      useBotReplyIntentStore.getState().request({ serverId: "s1", botId: "devops", taskId: "t17" }),
    );
    expect(hook.result.current.reply?.key).toBe("t17");
    hook.rerender({ tasks: [task(14, { questionId: "a2" }), task(17, { questionId: "b2" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(mocks.reply).not.toHaveBeenCalled();
  });

  it("does not send an answer to a question the list already shows as changed", async () => {
    const { hook, onSent } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    hook.rerender({ tasks: [task(17, { questionId: "q2" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(mocks.reply).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    await act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }));
    expect(mocks.reply.mock.calls[0][0]).toMatchObject({ questionId: "q2" });
  });
});
