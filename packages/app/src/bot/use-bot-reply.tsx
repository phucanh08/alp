import { BotTaskRequestError } from "@alp/client";
import { BOT_TASK_QUESTION_CHANGED, type BotTask } from "@alp/protocol/bot-tasks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EmbeddedReply } from "@/agent-embed";
import { BotReplyChip } from "@/components/bot/tasks/bot-reply-chip";
import type { BotCopy } from "./bot-copy";
import { createReplySender } from "./bot-reply";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { useBotReplyIntentStore } from "@/stores/bot-reply-intent-store";
import { replySubject, resolveReplyTask } from "./bot-task-view";
import { useBotTaskActions, type BotTasksController } from "./use-bot-tasks";

/**
 * Answers one task from the chat: the pick, the chip above the message box, and the send. The
 * pick lives here, so another Bot's screen never inherits it.
 *
 * - The chip goes when the task stops waiting, unless an answer for it was sent and not confirmed:
 *   then the chip stays, so a retry cannot turn into a chat message. If the daemon did save that
 *   answer (its `replyId` is on the task) the retry just finishes; if not, the send says the task
 *   no longer waits and keeps the text until the user drops the chip.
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
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  const tasksRef = useRef(controller.tasks);
  tasksRef.current = controller.tasks;
  const sendingRef = useRef(false);
  // The question the user has read and is answering; a send says which one it answers. A pick
  // sets it, and so does the notice that the Bot asked something else (to the question then on the
  // chip), so a question that changes after a notice is announced again.
  const questionRef = useRef<string | undefined>(undefined);
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  // Every way to start or end a reply sets the same four things.
  const beginReply = useCallback((id: string | null, questionId?: string | null) => {
    questionRef.current = questionId ?? undefined;
    setUnconfirmedId(null);
    setPickedId(id);
  }, []);
  const sender = useMemo(
    () =>
      createReplySender({
        reply: (request) => actions.reply(request),
        newId: () => crypto.randomUUID(),
      }),
    [actions],
  );

  const task = pickedId ? findBotTask(controller.tasks, botId, pickedId) : null;
  const waiting = task !== null && resolveReplyTask(controller.tasks, botId, pickedId) !== null;
  // No chat (the host dropped for a moment) only hides the chip; the pick and the text wait for it.
  const visible = chatAvailable && task !== null && (waiting || unconfirmedId === pickedId);
  // A pick the task has left is forgotten, so it cannot come back when the task waits again.
  useEffect(() => {
    if (pickedId && chatAvailable && !visible && !sendingRef.current) setPickedId(null);
  }, [chatAvailable, pickedId, visible]);

  // A tap on a waiting task in a Main's chat opens this Bot with the task already picked. The
  // request is used once, and only if the task still waits and the chat can take the answer.
  const intent = useBotReplyIntentStore((state) => state.intent);
  const waitingIntentId = useMemo(() => {
    if (!intent || intent.serverId !== serverId || intent.botId !== botId) return null;
    return resolveReplyTask(controller.tasks, botId, intent.taskId)?.id ?? null;
  }, [botId, controller.tasks, intent, serverId]);
  useEffect(() => {
    if (!serverId || !chatAvailable || !waitingIntentId || sendingRef.current) return;
    const taken = useBotReplyIntentStore.getState().take(serverId, botId);
    if (taken && taken.taskId === waitingIntentId) {
      beginReply(taken.taskId, findBotTask(tasksRef.current, botId, taken.taskId)?.questionId);
    }
  }, [beginReply, botId, chatAvailable, serverId, waitingIntentId]);

  const select = useCallback(
    (next: BotTask) => {
      if (sendingRef.current) return;
      beginReply(next.id, next.questionId);
    },
    [beginReply],
  );
  const dismiss = useCallback(() => {
    if (sendingRef.current) return;
    beginReply(null);
  }, [beginReply]);
  const shownId = visible ? pickedId : null;
  const shownNumber = task?.number ?? 0;
  const shownSubject = task ? replySubject(task) : { shown: "", full: "" };
  const shownQuestion = shownSubject.shown;
  const shownFull = shownSubject.full;
  const tasksCopy = copy.tasks;
  const reply = useMemo<EmbeddedReply | null>(() => {
    if (!shownId) return null;
    return {
      key: shownId,
      submit: async ({ text, hasAttachments }) => {
        const current = findBotTask(tasksRef.current, botId, shownId);
        if (!current) throw new Error(tasksCopy.reply.notWaiting);
        if (hasAttachments) throw new Error(tasksCopy.reply.noAttachments);
        if (sendingRef.current) return;
        const finish = () => {
          setPickedId((id) => (id === current.id ? null : id));
          setUnconfirmedId(null);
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
          questionRef.current = shownNow ?? undefined;
          sender.discard(current.id, text);
          setUnconfirmedId(null);
          return new Error(tasksCopy.reply.questionChanged);
        };
        const read = questionRef.current;
        if (read !== undefined && current.questionId && current.questionId !== read) {
          throw questionChanged(current.questionId);
        }
        sendingRef.current = true;
        try {
          await sender.send(current.id, text, questionRef.current);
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
          setUnconfirmedId(current.id);
          throw error;
        } finally {
          sendingRef.current = false;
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
    botId,
    dismiss,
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
