import type { BotProfile } from "@alp/protocol/bots";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { BotForm } from "@/components/bot/bot-form";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { DEFAULT_BOT_ID } from "@/bot/bot-agent";
import type { BotFormSeed, BotFormSubmission } from "@/bot/bot-form-model";
import { botSettingsMode, orderedBotIds } from "@/bot/bot-list";
import { removeBotProfile, submitBotForm, type BotManageClient } from "@/bot/bot-manage";
import { resolveBotPresentation } from "@/bot/bot-presentation";
import { selectBotProjectChoices } from "@/bot/bot-projects";
import { useBotCopy } from "@/bot/use-bot-copy";
import {
  useBotList,
  useBotsDirectoryByHost,
  useOtherBotDirectoriesByHost,
} from "@/bot/use-bot-list";
import { BotRowGlyph } from "@/components/sidebar/bot-row-glyph";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { BotProfileSection } from "./bot-profile-section";

/** `openId` is one per opening, so a save from an earlier opening of the same Bot cannot close this one. */
type Panel =
  | { kind: "none" }
  | { kind: "create"; openId: number }
  | { kind: "edit"; botId: string; openId: number };

const NO_PANEL: Panel = { kind: "none" };

function panelKey(panel: Panel): string {
  if (panel.kind === "none") return "none";
  return `${panel.kind === "edit" ? panel.botId : "create"}:${panel.openId}`;
}

function BotListRow({
  bot,
  label,
  onEdit,
}: {
  bot: BotProfile;
  label: string;
  onEdit: (botId: string) => void;
}): ReactElement {
  const copy = useBotCopy();
  const presentation = useMemo(
    () => resolveBotPresentation({ name: bot.name, icon: bot.icon, defaultLabel: label }),
    [bot.icon, bot.name, label],
  );
  const leading = useMemo(
    () =>
      presentation.visual.kind === "default" ? undefined : (
        <BotRowGlyph visual={presentation.visual} projectViewKey={presentation.label} />
      ),
    [presentation.label, presentation.visual],
  );
  const handleEdit = useCallback(() => onEdit(bot.id), [bot.id, onEdit]);
  return (
    <SettingsRow label={presentation.label} leading={leading} testID={`bot-settings-row-${bot.id}`}>
      <Button
        variant="outline"
        size="sm"
        onPress={handleEdit}
        testID={`bot-settings-edit-${bot.id}`}
      >
        {copy.manage.edit}
      </Button>
    </SettingsRow>
  );
}

function BotsManager({
  serverId,
  bots,
}: {
  serverId: string;
  bots: readonly BotProfile[];
}): ReactElement {
  const copy = useBotCopy();
  const [panel, setPanel] = useState<Panel>(NO_PANEL);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const sessionWorkspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const directoryByHost = useBotProfileStore((state) => state.directoryByHost);
  const otherDirectories = useOtherBotDirectoriesByHost();
  const ids = useMemo(() => orderedBotIds(bots), [bots]);
  const byId = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  const openCounter = useRef(0);
  const openCreate = useCallback(() => {
    setRemoveError(null);
    openCounter.current += 1;
    setPanel({ kind: "create", openId: openCounter.current });
  }, []);
  const openEdit = useCallback((botId: string) => {
    setRemoveError(null);
    openCounter.current += 1;
    setPanel({ kind: "edit", botId, openId: openCounter.current });
  }, []);
  const closePanel = useCallback(() => {
    setRemoveError(null);
    setPanel(NO_PANEL);
  }, []);

  const editing = panel.kind === "edit" ? (byId.get(panel.botId) ?? null) : null;
  // The form builds its model once per open and ignores a later seed, so a list refresh while it
  // is open changes nothing the user typed.
  const seed = useMemo<BotFormSeed | null>(() => {
    if (panel.kind === "create") return { mode: "create" };
    return editing ? { mode: "edit", bot: editing } : null;
  }, [editing, panel.kind]);

  const botsDirectory = useBotsDirectoryByHost()[serverId] ?? null;
  const botDirectories = useMemo(
    () => [
      ...(directoryByHost[serverId] ? [directoryByHost[serverId]] : []),
      ...(otherDirectories[serverId] ?? []),
    ],
    [directoryByHost, otherDirectories, serverId],
  );
  const projectChoices = useMemo(
    () =>
      selectBotProjectChoices({
        workspaces: sessionWorkspaces?.values() ?? [],
        botDirectories,
        botsDirectory,
        selected: editing?.projects ?? [],
      }),
    [botDirectories, botsDirectory, editing?.projects, sessionWorkspaces],
  );

  const submit = useCallback(
    async (submission: BotFormSubmission, openId: number): Promise<string | null> => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) return copy.manage.saveFailed(copy.offlineBody);
      // The form that sent this may be gone by the time the host answers: close the panel only if
      // it is still the same one, never one the user opened since.
      try {
        await submitBotForm({ client: client as BotManageClient, serverId, submission });
        setPanel((current) =>
          current.kind !== "none" && current.openId === openId ? NO_PANEL : current,
        );
        return null;
      } catch (error) {
        return copy.manage.saveFailed(error instanceof Error ? error.message : String(error));
      }
    },
    [copy.manage, copy.offlineBody, serverId],
  );

  const remove = useCallback(
    async (openId: number) => {
      if (!editing) return;
      const confirmed = await confirmDialog({
        title: copy.manage.removeTitle(editing.name ?? copy.title),
        message: copy.manage.removeMessage(editing.name ?? copy.title, editing.directory),
        confirmLabel: copy.manage.removeConfirm,
        cancelLabel: copy.manage.cancel,
        destructive: true,
      });
      if (!confirmed) return;
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) return;
      setRemoving(true);
      setRemoveError(null);
      try {
        await removeBotProfile({ client: client as BotManageClient, serverId, botId: editing.id });
        setPanel((current) =>
          current.kind !== "none" && current.openId === openId ? NO_PANEL : current,
        );
      } catch (error) {
        setRemoveError(
          copy.manage.removeFailed(error instanceof Error ? error.message : String(error)),
        );
      } finally {
        setRemoving(false);
      }
    },
    [copy.manage, copy.title, editing, serverId],
  );
  const openId = panel.kind === "none" ? 0 : panel.openId;
  const submitOpen = useCallback(
    (submission: BotFormSubmission) => submit(submission, openId),
    [submit, openId],
  );
  const handleRemove = useCallback(() => void remove(openId), [remove, openId]);

  return (
    <>
      <SettingsSection title={copy.settingsTitle} testID="settings-bot-profile">
        <SettingsCard>
          {ids.map((id) => {
            const bot = byId.get(id);
            return bot ? (
              <BotListRow key={id} bot={bot} label={copy.title} onEdit={openEdit} />
            ) : null;
          })}
          <SettingsRow label={copy.manage.addRowLabel} testID="bot-settings-add-row">
            <Button variant="outline" size="sm" onPress={openCreate} testID="bot-settings-add">
              {copy.manage.add}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      {seed ? (
        <BotForm
          key={`${serverId}:${panelKey(panel)}`}
          seed={seed}
          serverId={serverId}
          copy={copy}
          extraError={removeError}
          projectChoices={projectChoices}
          canRemove={panel.kind === "edit" && panel.botId !== DEFAULT_BOT_ID}
          removing={removing}
          onSubmit={submitOpen}
          onRemove={handleRemove}
          onCancel={closePanel}
        />
      ) : null}
    </>
  );
}

/**
 * Settings > Sidebar > Bot. A host that keeps several Bots lists them with Edit and Add; an older
 * host, an offline one, or none keeps the single name and icon fields the Bot always had.
 */
export function BotsSettingsSection(): ReactElement | null {
  const list = useBotList();
  const mode = botSettingsMode(list);
  if (mode === "single" || !list.serverId) return <BotProfileSection />;
  if (mode === "loading") return null;
  // Keyed by host: another host's Bots, even with the same ids, never inherit an open form.
  return <BotsManager key={list.serverId} serverId={list.serverId} bots={list.bots} />;
}
