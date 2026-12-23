import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { BotTask } from "@alp/protocol/bot-tasks";
import type { BotCopy } from "@/bot/bot-copy";
import { isTaskAwaitingPermission } from "@/bot/bot-permission-wait";
import { requestBotInputFocus } from "@/bot/bot-focus";
import { cancelTaskWithConfirm } from "@/bot/bot-task-cancel";
import {
  describeTaskAuthor,
  groupBotTasks,
  describeBlocked,
  taskAcceptsReply,
} from "@/bot/bot-task-view";
import type { BotTaskDraft } from "@/bot/bot-task-form";
import { useBotsAwaitingPermission } from "@/bot/use-bot-permission-wait";
import { useBotTaskActions, type BotTasksController } from "@/bot/use-bot-tasks";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { BotTaskDetailSheet } from "./bot-task-detail-sheet";
import { BotTaskFormSheet, type BotTaskFormTarget } from "./bot-task-form-sheet";
import type { BotTaskRowHandlers } from "./bot-task-row";
import { BotTasksPanel } from "./bot-tasks-panel";

export type BotTaskFormState =
  | { kind: "closed" }
  | { kind: "add" }
  | { kind: "edit"; task: BotTask };

/**
 * The open form and detail of the Việc column. The frame owns them, so a column that moves between
 * the side and a sheet (the window was resized) does not take an open form and its text with it.
 */
export interface BotTaskSheetsState {
  form: BotTaskFormState;
  setForm: (form: BotTaskFormState) => void;
  detailId: string | null;
  setDetailId: (id: string | null) => void;
}

export function useBotTaskSheetsState(): BotTaskSheetsState {
  const [form, setForm] = useState<BotTaskFormState>({ kind: "closed" });
  const [detailId, setDetailId] = useState<string | null>(null);
  return useMemo(() => ({ form, setForm, detailId, setDetailId }), [form, detailId]);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Việc column of one Bot, the same content beside the chat on a wide screen and in a sheet on
 * a narrow one: the groups, the forms, the detail and the actions behind each row's menu.
 */
export function BotTasksColumn({
  copy,
  serverId,
  botId,
  controller,
  chatAvailable,
  showTitle,
  onSelectReply,
  onAfterOpenBot,
  onError,
  sheets,
  children,
}: {
  copy: BotCopy;
  serverId: string | null;
  botId: string;
  controller: BotTasksController;
  /** The Bot has an agent, so its chat can take an answer to a waiting task. */
  chatAvailable: boolean;
  showTitle: boolean;
  /** The user picked a waiting task to answer in the chat. */
  onSelectReply: (task: BotTask) => void;
  /** Called when the user is sent to the chat ("Message the Bot", a permission box), so a sheet can close. */
  onAfterOpenBot?: () => void;
  /** Where a refused action is told to the user; the column may sit in a sheet with no toasts. */
  onError: (message: string) => void;
  sheets: BotTaskSheetsState;
  children?: ReactNode;
}): ReactElement {
  const tasksCopy = copy.tasks;
  const actions = useBotTaskActions(serverId);
  const { setForm, setDetailId } = sheets;

  const agents = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.agents : undefined,
  );
  const agentTitle = useCallback(
    (agentId: string) => agents?.get(agentId)?.title ?? null,
    [agents],
  );

  const awaitingSet = useBotsAwaitingPermission(serverId);
  const awaitingPermission = awaitingSet.has(botId);
  const groups = useMemo(
    () => groupBotTasks(controller.tasks, botId, awaitingPermission),
    [awaitingPermission, botId, controller.tasks],
  );
  const blockedView = useMemo(
    () => describeBlocked(controller.tasks, botId, controller.blocked),
    [botId, controller.blocked, controller.tasks],
  );
  const report = useCallback(
    (error: unknown) => onError(tasksCopy.actionFailed(errorMessage(error))),
    [onError, tasksCopy],
  );

  const handlePress = useCallback(
    (task: BotTask) => {
      if (taskAcceptsReply(task) && chatAvailable) onSelectReply(task);
      // The permission box is in the chat: show the chat (a sheet closes), no second box here.
      else if (isTaskAwaitingPermission(task, awaitingSet) && chatAvailable) onAfterOpenBot?.();
      else setDetailId(task.id);
    },
    [awaitingSet, chatAvailable, onAfterOpenBot, onSelectReply, setDetailId],
  );
  const handleDetails = useCallback((task: BotTask) => setDetailId(task.id), [setDetailId]);
  const handleEdit = useCallback((task: BotTask) => setForm({ kind: "edit", task }), [setForm]);
  const handleFirst = useCallback(
    (task: BotTask) => void actions.moveFirst(task.id).catch(report),
    [actions, report],
  );
  const handleRetry = useCallback(
    (task: BotTask) => void actions.retry(task.id).catch(report),
    [actions, report],
  );
  const handleCancel = useCallback(
    (task: BotTask) => {
      void cancelTaskWithConfirm({
        task,
        copy: tasksCopy.cancelRunning,
        confirm: confirmDialog,
        cancel: actions.cancel,
      }).catch(report);
    },
    [actions, report, tasksCopy],
  );
  const handlers = useMemo<BotTaskRowHandlers>(
    () => ({
      onPress: handlePress,
      onDetails: handleDetails,
      onEdit: handleEdit,
      onFirst: handleFirst,
      onCancel: handleCancel,
      onRetry: handleRetry,
    }),
    [handleCancel, handleDetails, handleEdit, handleFirst, handlePress, handleRetry],
  );

  const openAdd = useCallback(() => setForm({ kind: "add" }), [setForm]);
  const handleOpenBot = useCallback(() => {
    onAfterOpenBot?.();
    requestBotInputFocus();
  }, [onAfterOpenBot]);
  const handleRetryLoad = useCallback(() => void controller.refresh(), [controller]);

  return (
    <BotTasksPanel
      copy={tasksCopy}
      retryLabel={copy.retry}
      showTitle={showTitle}
      status={controller.status}
      error={controller.error}
      groups={groups}
      tasks={controller.tasks}
      agentTitle={agentTitle}
      blockedView={blockedView}
      handlers={handlers}
      onAdd={openAdd}
      onRetryLoad={handleRetryLoad}
      onOpenBot={handleOpenBot}
    >
      {children}
    </BotTasksPanel>
  );
}

/** The add/edit form and the detail of a task, drawn by the frame beside the column. */
export function BotTaskSheets({
  copy,
  serverId,
  botId,
  controller,
  chatAvailable,
  sheets,
  onSelectReply,
}: {
  copy: BotCopy;
  serverId: string | null;
  botId: string;
  controller: BotTasksController;
  chatAvailable: boolean;
  sheets: BotTaskSheetsState;
  onSelectReply: (task: BotTask) => void;
}): ReactElement {
  const tasksCopy = copy.tasks;
  const actions = useBotTaskActions(serverId);
  const { form, setForm, detailId, setDetailId } = sheets;
  const agents = useSessionStore((state) =>
    serverId ? state.sessions[serverId]?.agents : undefined,
  );
  const agentTitle = useCallback(
    (agentId: string) => agents?.get(agentId)?.title ?? null,
    [agents],
  );
  const detailTask = useMemo(
    () => (detailId ? (controller.tasks.find((task) => task.id === detailId) ?? null) : null),
    [controller.tasks, detailId],
  );
  const closeForm = useCallback(() => setForm({ kind: "closed" }), [setForm]);
  const closeDetail = useCallback(() => setDetailId(null), [setDetailId]);
  // An add that failed, kept here and not in the form: closing the form and typing the task again
  // is still a retry. It holds the ids the Bot had before the first try and each draft tried.
  const addAttempt = useRef<{
    seen: ReadonlySet<string>;
    drafts: { title: string; description: string }[];
  } | null>(null);
  const handleSubmitForm = useCallback(
    async (draft: BotTaskDraft) => {
      if (form.kind === "edit") {
        await actions.edit({ id: form.task.id, ...draft });
        return;
      }
      // Without a list there is nothing to tell a first try from a retry by: read it first.
      const previous = addAttempt.current;
      const attempt = previous ?? { seen: await actions.listedIds(), drafts: [] };
      attempt.drafts.push(draft);
      addAttempt.current = attempt;
      await actions.add({
        botId,
        ...draft,
        retry: previous ? { seen: attempt.seen, drafts: attempt.drafts } : undefined,
      });
      addAttempt.current = null;
    },
    [actions, botId, form],
  );
  const handleReplyFromDetail = useCallback(
    (task: BotTask) => {
      setDetailId(null);
      onSelectReply(task);
    },
    [onSelectReply, setDetailId],
  );
  const formTarget: BotTaskFormTarget | null = form.kind === "edit" ? form.task : null;
  return (
    <>
      {form.kind !== "closed" ? (
        <BotTaskFormSheet
          key={form.kind === "edit" ? form.task.id : "add"}
          copy={tasksCopy}
          target={formTarget}
          onClose={closeForm}
          onSubmit={handleSubmitForm}
        />
      ) : null}
      {detailTask ? (
        <BotTaskDetailSheet
          copy={tasksCopy}
          task={detailTask}
          author={describeTaskAuthor(detailTask, tasksCopy.author, agentTitle)}
          canReplyInChat={chatAvailable}
          onReply={handleReplyFromDetail}
          onClose={closeDetail}
        />
      ) : null}
    </>
  );
}
