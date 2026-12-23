import { BotTaskRequestError } from "@alp/client";
import { BOT_TASK_QUESTION_CHANGED, type BotTask } from "@alp/protocol/bot-tasks";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { EmbeddedReply } from "@/agent-embed";
import { BotReplyChip } from "@/components/bot/tasks/bot-reply-chip";
import type { BotCopy } from "./bot-copy";
import { useBotTaskStore } from "@/stores/bot-task-store";
import {
  botReplyKey,
  replyInFlight,
  replySenderFor,
  useBotReplyPickStore,
} from "@/stores/bot-reply-pick-store";
import { useBotReplyIntentStore } from "@/stores/bot-reply-intent-store";
import { replySubject, resolveReplyTask } from "./bot-task-view";
import { useBotTaskActions, type BotTasksController } from "./use-bot-tasks";

/**
 * Answers one task from the chat: the pick, the chip above the message box, and the send. The
 * pick is kept per host and Bot outside the screen (`bot-reply-pick-store.ts`), so building the
 * screen again (a theme or width change, leaving and coming back) keeps it, and another Bot or
 * host never inherits it.
 *
 * - Words typed for a task never become a chat message by themselves. The chip stays until the
 *   user drops it or the answer is sent, even when the task stops waiting (edited, answered on
 *   another device, gone): then a send says so and keeps the text.
 * - An answer that was out and not confirmed is retried with the same `replyId`; if the daemon did
 *   save it (its `replyId` is on the task) the retry just finishes.
 * - Picking another task while an answer is out is ignored, so a failed send never lands under the
 *   wrong chip and a finished one never removes the chip of another task.
 */
export function useBotReplyController(input: {
  serverId: string | null;
  botId: string;
  controller: BotTasksController;
  copy: BotCopy;
  chatAvailable: boolean;
  onSent: (task: BotTask) => void;
}): { select: (task: BotTask) => void; reply: EmbeddedReply | null } {
  const { serverId, botId, controller, copy, chatAvailable, onSent } = input;
  const actions = useBotTaskActions(serverId);
  const key = botReplyKey(serverId, botId);
  const pick = useBotReplyPickStore((state) => state.picks[key]);
  const tasksRef = useRef(controller.tasks);
  tasksRef.current = controller.tasks;
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  // Every way to start or end a reply sets the same thing: the task, the question read, nothing
  // else carried over.
  const beginReply = useCallback(
    (next: BotTask | null) => {
      if (!next) {
        useBotReplyPickStore.getState().set(key, null);
        return;
      }
      const subject = replySubject(next);
      useBotReplyPickStore.getState().set(key, {
        taskId: next.id,
        number: next.number,
        shown: subject.shown,
        full: subject.full,
        questionId: next.questionId ?? undefined,
      });
    },
    [key],
  );
  const sender = replySenderFor(key, (request) => actions.reply(request));

  const pickedId = pick?.taskId ?? null;
  const task = pickedId ? findBotTask(controller.tasks, botId, pickedId) : null;
  // The chip names the question as the list shows it now, and as last seen when the task is gone.
  const subject = task ? replySubject(task) : null;
  useEffect(() => {
    if (!pick || !task || !subject) return;
    if (pick.number === task.number && pick.shown === subject.shown && pick.full === subject.full) {
      return;
    }
    useBotReplyPickStore
      .getState()
      .patch(key, { number: task.number, shown: subject.shown, full: subject.full });
  }, [key, pick, subject, task]);
  // No chat (the host dropped for a moment) only hides the chip; the pick and the text wait for it.
  const visible = chatAvailable && pick !== undefined;

  // A tap on a waiting task in a Main's chat opens this Bot with the task already picked. The
  // request is used once, and only if the task still waits and the chat can take the answer.
  const intent = useBotReplyIntentStore((state) => state.intent);
  const waitingIntentId = useMemo(() => {
    if (!intent || intent.serverId !== serverId || intent.botId !== botId) return null;
    return resolveReplyTask(controller.tasks, botId, intent.taskId)?.id ?? null;
  }, [botId, controller.tasks, intent, serverId]);
  useEffect(() => {
    if (!serverId || !chatAvailable || !waitingIntentId || replyInFlight.has(key)) return;
    const taken = useBotReplyIntentStore.getState().take(serverId, botId);
    if (taken && taken.taskId === waitingIntentId) {
      beginReply(findBotTask(tasksRef.current, botId, taken.taskId));
    }
  }, [beginReply, botId, chatAvailable, key, serverId, waitingIntentId]);

  const select = useCallback(
    (next: BotTask) => {
      if (replyInFlight.has(key)) return;
      beginReply(next);
    },
    [beginReply, key],
  );
  const dismiss = useCallback(() => {
    if (replyInFlight.has(key)) return;
    beginReply(null);
  }, [beginReply, key]);
  const shownId = visible ? pickedId : null;
  const shownNumber = pick?.number ?? 0;
  const shownQuestion = pick?.shown ?? "";
  const shownFull = pick?.full ?? "";
  const tasksCopy = copy.tasks;
  const reply = useMemo<EmbeddedReply | null>(() => {
    if (!shownId) return null;
    return {
      key: shownId,
      submit: async ({ text, hasAttachments }) => {
        const current = findBotTask(tasksRef.current, botId, shownId);
        if (!current) throw new Error(tasksCopy.reply.notWaiting);
        if (hasAttachments) throw new Error(tasksCopy.reply.noAttachments);
        if (replyInFlight.has(key)) return;
        const finish = () => {
          if (useBotReplyPickStore.getState().picks[key]?.taskId === current.id) {
            beginReply(null);
          }
          onSent(current);
        };
        // An answer that was out and whose id is on the task got through, however the Bot has
        // moved on since: it is done, and nothing is sent for a later question.
        const pending = sender.pendingId(current.id, text);
        if (pending && current.replies.some((entry) => entry.id === pending)) {
          finish();
          return;
        }
        if (!resolveReplyTask(tasksRef.current, botId, current.id)) {
          throw new Error(tasksCopy.reply.notWaiting);
        }
        // The Bot asked something else than the question the user read: keep the text, show the
        // new question and send only when the user presses send again. The question on the chip
        // now counts as read; if it changes again before the next send, that is announced again.
        const questionChanged = (shownNow: string | null | undefined) => {
          useBotReplyPickStore.getState().patch(key, { questionId: shownNow ?? undefined });
          sender.discard(current.id, text);
          return new Error(tasksCopy.reply.questionChanged);
        };
        const read = useBotReplyPickStore.getState().picks[key]?.questionId;
        if (read !== undefined && current.questionId && current.questionId !== read) {
          throw questionChanged(current.questionId);
        }
        replyInFlight.set(key, true);
        try {
          await sender.send(current.id, text, read);
        } catch (error) {
          if (error instanceof BotTaskRequestError && error.code === BOT_TASK_QUESTION_CHANGED) {
            // The daemon knows the new question before this list does: read it, so the chip
            // shows it and the next send answers it.
            await controllerRef.current.refresh().catch(() => undefined);
            const latest = serverId
              ? useBotTaskStore.getState().byHost[serverId]?.tasks.find((t) => t.id === current.id)
              : undefined;
            throw questionChanged(latest?.questionId ?? current.questionId);
          }
          throw error;
        } finally {
          replyInFlight.set(key, false);
        }
        finish();
      },
      submitLabel: tasksCopy.reply.submit(shownNumber),
      slot: (
        <BotReplyChip
          label={tasksCopy.reply.chip(shownNumber, shownQuestion)}
          fullLabel={tasksCopy.reply.chip(shownNumber, shownFull)}
          removeLabel={tasksCopy.reply.remove}
          onRemove={dismiss}
        />
      ),
    };
  }, [
    beginReply,
    botId,
    dismiss,
    key,
    onSent,
    sender,
    serverId,
    shownId,
    shownNumber,
    shownQuestion,
    shownFull,
    tasksCopy,
  ]);
  return { select, reply };
}

function findBotTask(tasks: readonly BotTask[], botId: string, id: string): BotTask | null {
  return tasks.find((candidate) => candidate.id === id && candidate.botId === botId) ?? null;
}
