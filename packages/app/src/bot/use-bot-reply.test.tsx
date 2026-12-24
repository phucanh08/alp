/**
 * @vitest-environment jsdom
 */
import type { BotTask } from "@alp/protocol/bot-tasks";
import type { ReactElement } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotTaskRequestError } from "@alp/client";
import { BOT_TASK_QUESTION_CHANGED } from "@alp/protocol/bot-tasks";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useBotReplyPickStore } from "@/stores/bot-reply-pick-store";
import { useBotReplyIntentStore } from "@/stores/bot-reply-intent-store";
import { getBotCopy } from "./bot-copy";
import { useBotReplyController } from "./use-bot-reply";
import type { BotTasksController } from "./use-bot-tasks";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => disk.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void disk.set(key, value)),
    removeItem: vi.fn(async (key: string) => void disk.delete(key)),
  },
}));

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
const controller = (tasks: BotTask[], status = "ready") =>
  ({
    tasks,
    supported: true,
    status,
    error: null,
    blocked: null,
    refresh: () => refresh(),
  }) as unknown as BotTasksController;

/** The page is loaded again: memory is empty and the saved copy is read back. */
async function reload(): Promise<void> {
  const saved = new Map(disk);
  useBotReplyPickStore.setState({ picks: {}, attempts: {} }, false);
  disk.clear();
  for (const [key, value] of saved) disk.set(key, value);
  await act(async () => {
    await useBotReplyPickStore.persist.rehydrate();
  });
}

const replyKey = (hook: { result: { current: { reply: { key: string } | null } } }) =>
  hook.result.current.reply?.key;

const chipKeyBecomes = (
  hook: { result: { current: { reply: { key: string } | null } } },
  expected: string | undefined,
) => waitFor(() => expect(replyKey(hook)).toBe(expected));

const draftKey = (agentId = "a1") => buildDraftStoreKey({ serverId: "s1", agentId });

/** The words the user left in the Bot's message box. */
function leaveDraft(text: string, agentId = "a1"): void {
  useDraftStore
    .getState()
    .saveDraftInput({ draftKey: draftKey(agentId), draft: { text, attachments: [] } });
}

function setup(initial: BotTask[], chatAvailable = true, agentId: string | null = "a1") {
  const onSent = vi.fn();
  const hook = renderHook(
    ({ tasks, status = "ready" }: { tasks: BotTask[]; status?: string }) =>
      useBotReplyController({
        serverId: "s1",
        botId: "devops",
        agentId,
        controller: controller(tasks, status),
        copy,
        chatAvailable,
        onSent,
      }),
    { initialProps: { tasks: initial } as { tasks: BotTask[]; status?: string } },
  );
  return { hook, onSent };
}

// A hook left mounted would still listen to the store and take a request meant for the next test.
afterEach(cleanup);

beforeEach(() => {
  refresh = async () => {};
  useBotReplyIntentStore.setState({ intent: null });
  useBotTaskStore.setState({ byHost: {}, changes: {} });
  disk.clear();
  useBotReplyPickStore.getState().reset();
  useDraftStore.setState({ drafts: {} });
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

  it("keeps the chip when the task stops waiting, and refuses the text instead of sending it to chat", async () => {
    // The task was edited (the daemon sends it back to the queue and voids the question), or it
    // was answered elsewhere: the words typed for it must not turn into a chat message.
    const { hook } = setup([task(17, { questionId: "q1" })]);
    act(() => hook.result.current.select(task(17, { questionId: "q1" })));
    hook.rerender({ tasks: [task(17, { status: "queued", questionId: null })] });
    const chip = hook.result.current.reply;
    expect(chip).not.toBeNull();
    await expect(
      act(() => chip!.submit({ text: "đồng ý", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.notWaiting);
    expect(mocks.reply).not.toHaveBeenCalled();
    // The Bot asks again: the chip is still there for the new question.
    hook.rerender({ tasks: [task(17, { questionId: "q2" })] });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "đồng ý", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
  });

  it("keeps the chip when the task is gone from the list", async () => {
    const { hook } = setup([task(17, { question: "Deploy?" })]);
    act(() => hook.result.current.select(task(17, { question: "Deploy?" })));
    hook.rerender({ tasks: [] });
    const chip = hook.result.current.reply!.slot as ReactElement<{ label: string }>;
    expect(chip.props.label).toContain("Deploy?");
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.notWaiting);
  });

  it("keeps the pick, the question read and the unconfirmed answer when the screen is rebuilt", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("lost response"));
    const first = setup([task(17, { questionId: "q1" })]);
    act(() => first.hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => first.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow("lost response");
    // A change of theme or width builds the screen again.
    first.hook.unmount();
    const second = setup([task(17, { questionId: "q1" })]);
    expect(second.hook.result.current.reply?.key).toBe("t17");
    await act(() =>
      second.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }),
    );
    const [lost, retried] = mocks.reply.mock.calls.map((call) => call[0]);
    expect(retried).toEqual(lost);
  });

  it("brings the pick, the question read and the unconfirmed answer back after a reload", async () => {
    mocks.reply.mockRejectedValueOnce(new Error("lost response"));
    const first = setup([task(17, { questionId: "q1" })]);
    act(() => first.hook.result.current.select(task(17, { questionId: "q1" })));
    await expect(
      act(() => first.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow("lost response");
    first.hook.unmount();
    await reload();
    const second = setup([task(17, { questionId: "q1" })]);
    expect(second.hook.result.current.reply?.key).toBe("t17");
    await act(() =>
      second.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false }),
    );
    const [lost, retried] = mocks.reply.mock.calls.map((call) => call[0]);
    expect(retried).toEqual(lost);
  });

  it("after a reload, a task that no longer waits or asks something else keeps the text out of chat", async () => {
    const first = setup([task(17, { questionId: "q1" })]);
    act(() => first.hook.result.current.select(task(17, { questionId: "q1" })));
    leaveDraft("ok");
    first.hook.unmount();
    await reload();
    const gone = setup([task(17, { status: "done", questionId: null })]);
    await expect(
      act(() => gone.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.notWaiting);
    gone.hook.unmount();
    const changed = setup([task(17, { questionId: "q2" })]);
    await expect(
      act(() => changed.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.questionChanged);
    expect(mocks.reply).not.toHaveBeenCalled();
  });

  it("says the list could not be read, not that the task stopped waiting", async () => {
    const { hook } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    hook.rerender({ tasks: [], status: "loading" });
    await expect(
      act(() => hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
    ).rejects.toThrow(copy.tasks.reply.listUnavailable);
    expect(mocks.reply).not.toHaveBeenCalled();
  });

  it("refuses a second send while one is out, so the composer keeps the words", async () => {
    mocks.reply.mockReturnValue(new Promise(() => {}));
    const { hook } = setup([task(17)]);
    act(() => hook.result.current.select(task(17)));
    // The first answer is out and has not come back.
    void hook.result.current.reply!.submit({ text: "ok", hasAttachments: false });
    await expect(
      hook.result.current.reply!.submit({ text: "ok again", hasAttachments: false }),
    ).rejects.toThrow(copy.tasks.reply.sending);
  });

  describe("coming back to the Bot screen", () => {
    async function comeBack(options: { text: string; agentId?: string; attempt?: boolean }) {
      const first = setup([task(17, { questionId: "q1" })]);
      act(() => first.hook.result.current.select(task(17, { questionId: "q1" })));
      if (options.attempt) {
        mocks.reply.mockRejectedValueOnce(new Error("lost response"));
        leaveDraft("ok");
        await expect(
          act(() => first.hook.result.current.reply!.submit({ text: "ok", hasAttachments: false })),
        ).rejects.toThrow();
      }
      leaveDraft(options.text);
      first.hook.unmount();
      return setup([task(17, { questionId: "q1" })], true, options.agentId ?? "a1");
    }

    it("keeps the chip while the message box still holds words", async () => {
      const back = await comeBack({ text: "đồng ý" });
      await chipKeyBecomes(back.hook, "t17");
    });

    it("drops the chip when the message box is empty, so the next chat message is a chat message", async () => {
      const back = await comeBack({ text: "" });
      await chipKeyBecomes(back.hook, undefined);
    });

    it("drops the chip when the Bot's agent is another one, such as after /clear", async () => {
      const back = await comeBack({ text: "đồng ý", agentId: "a2" });
      await chipKeyBecomes(back.hook, undefined);
    });

    it("keeps the chip for an answer sent and not confirmed, whatever the box holds", async () => {
      const back = await comeBack({ text: "", agentId: "a2", attempt: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(back.hook.result.current.reply?.key).toBe("t17");
    });
  });

  it("does not carry a pick to another Bot or host", () => {
    const first = setup([task(17)]);
    act(() => first.hook.result.current.select(task(17)));
    first.hook.unmount();
    const other = renderHook(() =>
      useBotReplyController({
        serverId: "s2",
        botId: "devops",
        agentId: "a1",
        controller: controller([task(17)]),
        copy,
        chatAvailable: true,
        onSent: vi.fn(),
      }),
    );
    expect(other.result.current.reply).toBeNull();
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
          agentId: "a1",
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
