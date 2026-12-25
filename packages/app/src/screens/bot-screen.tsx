import {
  lazy,
  useEffect,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { ScrollView, View, type LayoutChangeEvent } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import PanelRight from "lucide-react-native/icons/panel-right";
import { AdaptiveModalSheet, FULL_SHEET_SNAP_POINTS } from "@/components/adaptive-modal-sheet";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { Button } from "@/components/ui/button";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { FormTextInput } from "@/components/ui/form-field";
import { LoadingState } from "@/components/ui/loading-state";
import { useAddHost } from "@/hosts/add-host";
import { DEFAULT_BOT_ID, findBotAgent } from "@/bot/bot-agent";
import { carryRemovedBotDraft } from "@/bot/bot-removed-draft";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { findBotProfile } from "@/bot/bot-list";
import { useBotList, useBotProfileOnHost, type BotListController } from "@/bot/use-bot-list";
import { router } from "expo-router";
import { useHostFeatureAvailability, useHostFeatureAvailabilityMap } from "@/runtime/host-features";
import { buildBotRoute } from "@/utils/host-routes";
import {
  buildBotScreenLines,
  resolveBotSendTarget,
  type BotHostAvailability,
  type BotLine,
  type BotSendTarget,
} from "@/bot/bot-conversation";
import type { BotCopy } from "@/bot/bot-copy";
import { useBotCopy } from "@/bot/use-bot-copy";
import { useBotHostSync, usePinBotHost } from "@/bot/use-bot-host-sync";
import type { NeedsYouRow } from "@/bot/bot-needs-you";
import type { WorkingRow } from "@/bot/bot-working";
import { useNeedsYouRows, useWorkingRows } from "@/bot/use-bot-rows";
import { BotTabArea } from "@/components/bot/bot-tab-area";
import { NeedsYouSection } from "@/components/bot/needs-you-section";
import { WorkingSection } from "@/components/bot/working-section";
import { AutonomySection } from "@/components/bot/autonomy-section";
import { useAutonomyProjects, useBotAutonomy } from "@/bot/use-bot-autonomy";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import {
  BotTaskSheets,
  BotTasksColumn,
  useBotTaskSheetsState,
} from "@/components/bot/tasks/bot-tasks-column";
import { BotReplyProvider, useBotReply } from "@/bot/bot-reply-context";
import { subscribeBotInputFocus } from "@/bot/bot-focus";
import { taskNeedsUser } from "@/bot/bot-task-view";
import { useBotsAwaitingPermission } from "@/bot/use-bot-permission-wait";
import { useBotTasks, type BotTasksController } from "@/bot/use-bot-tasks";
import { useExistingBotAgent, type BotAgentRef } from "@/bot/use-existing-bot-agent";
import { useBotReplyController } from "@/bot/use-bot-reply";
import { useBotTasksColumnStore } from "@/stores/bot-tasks-column-store";
import type { BotTask } from "@alp/protocol/bot-tasks";
import { botMemoryLayoutForHost } from "@/bot/bot-memory-layout";
import {
  NoReadyProviderError,
  startBotAgent,
  startSpecialistAgent,
  type BotAgentClient,
  type BotStartChoice,
  type BotStartMedia,
} from "@/bot/start-bot-agent";
import { buildBotMedia } from "@/bot/bot-intro-media";
import { useBotLiveChoiceSync } from "@/bot/use-bot-live-choice";
import { useBotTabFileOpener } from "@/panels/bot-panel";
import { BotPreferencesScope } from "@/components/bot/bot-preferences-scope";
import {
  BotIntroComposer,
  type BotIntroControls,
  type BotIntroSend,
} from "@/components/bot/bot-intro-composer";
import type { BotProfile } from "@alp/protocol/bots";
import type { ComposerAttachment } from "@/attachments/types";
import { useSessionStore } from "@/stores/session-store";
import { useDraftStore } from "@/stores/draft-store";
import { introDraftKey } from "@/bot/use-intro-choice";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { useBotProfileHydrated, useBotProfileStore } from "@/stores/bot-profile-store";

/** While the chat's code loads, the wait a session's chat shows: its spinner, no words. */
const LOADING = <LoadingState testID="bot-chat-loading" />;
const AgentEmbed = lazy(async () => ({ default: (await import("@/agent-embed")).AgentEmbed }));

/** The last host that was non-null, so a Bot whose host goes offline keeps the host it had. */
function useLastHost(serverId: string | null): string | null {
  const last = useRef<string | null>(null);
  if (serverId) last.current = serverId;
  return last.current;
}

function useConnectedServerIds(): string[] {
  const hosts = useHostAvailability();
  const key = hosts
    .filter((host) => host.connected)
    .map((host) => host.serverId)
    .join("\u0000");
  return useMemo(() => (key ? key.split("\u0000") : []), [key]);
}

function useHostAvailability(): BotHostAvailability[] {
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const version = useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    () => runtime.getVersion(),
    () => runtime.getVersion(),
  );
  return useMemo(
    () =>
      hosts.map((host) => ({
        serverId: host.serverId,
        label: host.label,
        connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
      })),
    // The version bumps whenever any host's connection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hosts, runtime, version],
  );
}

export function BotScreen({ botId = DEFAULT_BOT_ID }: { botId?: string }): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  // Keyed by Bot, so opening another Bot starts from its own state, never the last one's.
  return botId === DEFAULT_BOT_ID ? (
    <DefaultBotContent />
  ) : (
    <SpecialistBotContent key={botId} botId={botId} />
  );
}

interface BotFrameProps {
  botId: string;
  /** The host that holds the Bot, when ids are only unique per host. */
  workersServerId?: string;
  title: string;
  /** The host that holds the Bot's grants, even while it has no agent. */
  autonomyServerId: string | null;
  /** The Bot has an agent, so its chat is on screen and can take the answer to a task. */
  chatAvailable: boolean;
  /** The Bot's agent, whose message box a reply is typed in. */
  agentId?: string | null;
  /** The Bot's agent with its host, so its tab finds the Bot's workspace by the agent's directory. */
  agent: BotAgentRef | null;
  /** The Bot's own directory, when it is known: its workspace holds the Bot's tabs. */
  directory: string | null;
  /** The name and emoji the Bot's tab shows, as its sidebar row does. */
  name: string | null;
  icon: string | null;
  children: ReactElement;
}

/**
 * The header, the lists and the autonomy area, shared by every Bot's screen. A host with tasks
 * gets the Việc column; an older host keeps the lists above the chat as they always were.
 */
function BotFrame(props: BotFrameProps): ReactElement {
  const tasks = useBotTasks(props.autonomyServerId, props.botId);
  return tasks.supported ? (
    <BotTasksFrame {...props} tasks={tasks} />
  ) : (
    <BotLegacyFrame {...props} />
  );
}

function BotLegacyFrame({
  botId,
  title,
  autonomyServerId,
  workersServerId,
  agent,
  directory,
  name,
  icon,
  children,
}: BotFrameProps): ReactElement {
  const copy = useBotCopy();
  const autonomy = useBotAutonomy(autonomyServerId, botId);
  const autonomyProjects = useAutonomyProjects();
  const needsYouRows = useNeedsYouRows(copy);
  const workingRows = useWorkingRows(copy, botId, workersServerId);
  const openAgentRow = useOpenAgentRow();
  return (
    <View style={styles.container} testID="bot-screen">
      <BotTabArea
        botId={botId}
        serverId={autonomyServerId}
        directory={directory}
        agent={agent}
        title={title}
        name={name}
        icon={icon}
      >
        {/* An older host has no Việc column: the lists stay above the chat, inside its tab. */}
        <View style={styles.body}>
          <NeedsYouSection rows={needsYouRows} copy={copy.needsYou} onOpen={openAgentRow} />
          <WorkingSection rows={workingRows} copy={copy.working} onOpen={openAgentRow} />
          {autonomy.supported ? (
            <AutonomySection
              rows={autonomy.rows}
              projects={autonomyProjects}
              copy={copy.autonomy}
              error={autonomy.error}
              onGrant={autonomy.grant}
              onRevoke={autonomy.revoke}
            />
          ) : null}
          {children}
        </View>
      </BotTabArea>
    </View>
  );
}

function useOpenAgentRow() {
  return useCallback((row: NeedsYouRow | WorkingRow) => {
    navigateToAgent({
      serverId: row.serverId,
      agentId: row.agentId,
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    });
  }, []);
}

/** The Việc column sits beside the chat from this width of the Bot's own area; below it, a sheet. */
const TASKS_COLUMN_WIDTH = 320;
const TASKS_COLUMN_MIN_FRAME_WIDTH = 760;

function BotTasksFrame({
  botId,
  title,
  autonomyServerId,
  workersServerId,
  chatAvailable,
  agentId = null,
  agent,
  directory,
  name,
  icon,
  children,
  tasks,
}: BotFrameProps & { tasks: BotTasksController }): ReactElement {
  const copy = useBotCopy();
  const toast = useToast();
  const isCompact = useIsCompactFormFactor();
  const open = useBotTasksColumnStore((state) => state.open);
  const setOpen = useBotTasksColumnStore((state) => state.setOpen);
  const [frameWidth, setFrameWidth] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheets = useBotTaskSheetsState();
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setFrameWidth(Math.round(event.nativeEvent.layout.width)),
    [],
  );
  const inline = !isCompact && (frameWidth === null || frameWidth >= TASKS_COLUMN_MIN_FRAME_WIDTH);

  const handleSent = useCallback(
    (task: BotTask) => toast.show(copy.tasks.reply.sent(task.number)),
    [copy.tasks.reply, toast],
  );
  const { select, reply } = useBotReplyController({
    serverId: autonomyServerId,
    botId,
    agentId,
    controller: tasks,
    copy,
    chatAvailable,
    onSent: handleSent,
  });
  const handleSelect = useCallback(
    (task: BotTask) => {
      // The chat is behind the sheet on a narrow screen: close it so the chip and the box show.
      setSheetOpen(false);
      select(task);
    },
    [select],
  );
  const handleError = useCallback((message: string) => toast.error(message), [toast]);
  const handleCloseSheet = useCallback(() => setSheetOpen(false), []);

  const autonomy = useBotAutonomy(autonomyServerId, botId);
  const autonomyProjects = useAutonomyProjects();
  const needsYouRows = useNeedsYouRows(copy);
  const workingRows = useWorkingRows(copy, botId, workersServerId);
  const openAgentRow = useOpenAgentRow();
  const needsYouCopy = useMemo(
    () => ({ ...copy.needsYou, title: copy.tasks.sessions.needsYou }),
    [copy.needsYou, copy.tasks.sessions.needsYou],
  );
  const workingCopy = useMemo(
    () => ({ ...copy.working, title: copy.tasks.sessions.working }),
    [copy.working, copy.tasks.sessions.working],
  );
  const awaitingPermission = useBotsAwaitingPermission(autonomyServerId).has(botId);
  const needsUserCount = useMemo(
    () =>
      tasks.tasks.filter((task) => task.botId === botId && taskNeedsUser(task)).length +
      (awaitingPermission ? 1 : 0),
    [awaitingPermission, botId, tasks.tasks],
  );

  const columnContent = (
    <BotTasksColumn
      copy={copy}
      serverId={autonomyServerId}
      botId={botId}
      controller={tasks}
      chatAvailable={chatAvailable}
      showTitle={inline}
      onSelectReply={handleSelect}
      onAfterOpenBot={handleCloseSheet}
      onError={handleError}
      sheets={sheets}
    >
      {botId === DEFAULT_BOT_ID ? (
        <NeedsYouSection rows={needsYouRows} copy={needsYouCopy} onOpen={openAgentRow} column />
      ) : null}
      <WorkingSection rows={workingRows} copy={workingCopy} onOpen={openAgentRow} column />
      {autonomy.supported ? (
        <AutonomySection
          rows={autonomy.rows}
          projects={autonomyProjects}
          copy={copy.autonomy}
          error={autonomy.error}
          onGrant={autonomy.grant}
          onRevoke={autonomy.revoke}
          column
        />
      ) : null}
    </BotTasksColumn>
  );

  const handleToggleColumn = useCallback(() => setOpen(!open), [open, setOpen]);
  const handleOpenSheet = useCallback(() => setSheetOpen(true), []);
  const toggleState = useMemo(() => ({ expanded: open }), [open]);
  const headerButton = useMemo(
    () =>
      inline ? (
        <Button
          variant="ghost"
          size="sm"
          onPress={handleToggleColumn}
          accessibilityLabel={open ? copy.tasks.hideColumn : copy.tasks.showColumn}
          accessibilityState={toggleState}
          leftIcon={PanelRight}
          testID="bot-tasks-toggle"
        ></Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onPress={handleOpenSheet}
          accessibilityLabel={copy.tasks.open(needsUserCount)}
          testID="bot-tasks-open"
        >
          {needsUserCount > 0 ? `${copy.tasks.title} ${needsUserCount}` : copy.tasks.title}
        </Button>
      ),
    [copy.tasks, handleOpenSheet, handleToggleColumn, inline, needsUserCount, open, toggleState],
  );
  const sheetHeader = useMemo(() => ({ title: copy.tasks.title }), [copy.tasks.title]);

  return (
    <BotReplyProvider value={reply}>
      <View style={styles.frame} onLayout={handleLayout} testID="bot-screen">
        <View style={styles.main}>
          <BotTabArea
            botId={botId}
            serverId={autonomyServerId}
            directory={directory}
            agent={agent}
            title={title}
            name={name}
            icon={icon}
            headerRight={headerButton}
          >
            {children}
          </BotTabArea>
        </View>
        {inline && open ? (
          <View style={styles.column} testID="bot-tasks-column">
            {columnContent}
          </View>
        ) : null}
        <BotTaskSheets
          copy={copy}
          serverId={autonomyServerId}
          botId={botId}
          controller={tasks}
          chatAvailable={chatAvailable}
          sheets={sheets}
          onSelectReply={handleSelect}
        />
        {inline ? null : (
          <AdaptiveModalSheet
            visible={sheetOpen}
            onClose={handleCloseSheet}
            header={sheetHeader}
            snapPoints={FULL_SHEET_SNAP_POINTS}
            scrollable={false}
            desktopHeight="80%"
            testID="bot-tasks-sheet"
          >
            <View style={styles.sheetBody}>{columnContent}</View>
          </AdaptiveModalSheet>
        )}
      </View>
    </BotReplyProvider>
  );
}

function BotChat({
  agent,
  botId,
  composer,
}: {
  agent: BotAgentRef;
  botId: string;
  composer: { inputMode: "chat"; placeholder: string; onClear: () => void };
}): ReactElement {
  const copy = useBotCopy();
  const reply = useBotReply();
  const openFile = useBotTabFileOpener();
  const withReply = useMemo(() => (reply ? { ...composer, reply } : composer), [composer, reply]);
  useBotLiveChoiceSync({
    serverId: agent.serverId,
    botId,
    agentId: agent.agentId,
    choiceNotSaved: copy.choiceNotSaved,
  });
  return (
    <View style={styles.body} testID="bot-chat">
      <BotPreferencesScope serverId={agent.serverId} botId={botId}>
        <Suspense fallback={LOADING}>
          <AgentEmbed
            serverId={agent.serverId}
            agentId={agent.agentId}
            composer={withReply}
            onOpenWorkspaceFile={openFile ?? undefined}
            testID="bot-agent-embed"
          />
        </Suspense>
      </BotPreferencesScope>
    </View>
  );
}

function useBotComposer(onClear: () => void) {
  const copy = useBotCopy();
  return useMemo(
    () => ({ inputMode: "chat" as const, placeholder: copy.messagePlaceholder, onClear }),
    [copy.messagePlaceholder, onClear],
  );
}

/**
 * The message id of one send, kept while the same words are retried. A send that failed after the
 * daemon had it must not reach the Bot twice when the user presses Retry, so the retry carries the
 * same id; `reset` (after a send that worked) makes the next message a new one.
 */
function useStableMessageId(): { idFor: (text: string) => string; reset: () => void } {
  const last = useRef<{ text: string; id: string } | null>(null);
  return useMemo(
    () => ({
      idFor: (text: string) => {
        if (last.current?.text !== text) last.current = { text, id: crypto.randomUUID() };
        return last.current.id;
      },
      reset: () => {
        last.current = null;
      },
    }),
    [],
  );
}

function DefaultBotContent(): ReactElement {
  const copy = useBotCopy();
  const hydrated = useBotProfileHydrated();
  const name = useBotProfileStore((state) => state.name);
  const icon = useBotProfileStore((state) => state.icon);
  const iconDecided = useBotProfileStore((state) => state.iconDecided);
  const { pending, ownerServerId: botHostId } = useBotHostSync({ explicit: true });
  const existing = useExistingBotAgent(DEFAULT_BOT_ID, botHostId);
  const [created, setCreated] = useState<BotAgentRef | null>(null);
  const [cleared, setCleared] = useState(false);
  // The intro box holds words or a send in flight: the chat waits, so nothing typed is lost when
  // the daemon opens the Bot's agent meanwhile.
  const [introPending, setIntroPending] = useState(false);
  const messageId = useStableMessageId();
  const agent = existing ?? created;
  // Keeps the host's Bot list read, as the sidebar does, so the profile below is there.
  useBotList();
  const defaultProfile = useBotProfileOnHost(botHostId, DEFAULT_BOT_ID);
  const rememberedDirectory = useBotProfileStore((state) =>
    botHostId ? (state.directoryByHost[botHostId] ?? null) : null,
  );
  const defaultDirectory = rememberedDirectory ?? defaultProfile?.directory ?? "";
  const handleClear = useCallback(() => {
    setCreated(null);
    setCleared(true);
  }, []);
  const handleCreated = useCallback((ref: BotAgentRef) => {
    setCleared(false);
    setCreated(ref);
  }, []);
  const agentServerId = agent?.serverId ?? null;
  // The host that holds the Bot keeps its grants through `/clear`, when there is no agent.
  usePinBotHost(agentServerId);
  const embedComposer = useBotComposer(handleClear);
  const lines = useMemo(
    () => buildBotScreenLines(copy, { name }, { cleared }),
    [copy, name, cleared],
  );
  const resolveTarget = useCallback(
    // The Bot lives on one host: with it down, say so rather than start another Bot elsewhere.
    (hosts: readonly BotHostAvailability[]): BotSendTarget =>
      resolveBotSendTarget(hosts, botHostId),
    [botHostId],
  );
  const start = useCallback(
    async (client: BotAgentClient, serverId: string, text: string, extras: BotStartExtras) => {
      const snapshot = await startBotAgent({
        client,
        name,
        text,
        remembered: useBotProfileStore.getState().directoryByHost[serverId] ?? null,
        remember: (directory) => useBotProfileStore.getState().setDirectory(serverId, directory),
        clientMessageId: messageId.idFor(text),
        memoryLayout: botMemoryLayoutForHost(serverId),
        ...extras,
      });
      messageId.reset();
      return snapshot;
    },
    [messageId, name],
  );

  // Until the host's memory has been read, an unnamed Bot may just be one this device has not
  // heard about; asking for a name now would overwrite it.
  let body: ReactElement;
  let chatAvailable = false;
  if (!hydrated || pending) {
    body = <View style={styles.body} />;
  } else if (agent && name !== null && iconDecided && !introPending) {
    chatAvailable = true;
    body = <BotChat agent={agent} botId={DEFAULT_BOT_ID} composer={embedComposer} />;
  } else {
    body = (
      <BotIntroConversation
        copy={copy}
        lines={lines}
        resolveTarget={resolveTarget}
        start={start}
        onCreated={handleCreated}
        onPending={setIntroPending}
        botId={DEFAULT_BOT_ID}
        hostServerId={botHostId}
        profile={defaultProfile}
        directory={defaultDirectory}
      />
    );
  }

  return (
    <BotFrame
      botId={DEFAULT_BOT_ID}
      title={name ?? copy.title}
      autonomyServerId={agentServerId ?? botHostId}
      chatAvailable={chatAvailable}
      agentId={agentIdOf(agent)}
      agent={agent}
      directory={defaultDirectory || null}
      name={name}
      icon={icon}
    >
      {body}
    </BotFrame>
  );
}

/** Online hosts that all answered without `bots` are an older setup, not an offline one. */
function useOnlyOldHosts(listServerId: string | null): boolean {
  const connectedIds = useConnectedServerIds();
  const featureByHost = useHostFeatureAvailabilityMap(connectedIds, "bots");
  return (
    listServerId === null &&
    connectedIds.length > 0 &&
    connectedIds.every((id) => featureByHost.get(id) === false)
  );
}

function agentIdOf(agent: BotAgentRef | null): string | null {
  return agent ? agent.agentId : null;
}

/** The list cannot be read: it failed, or no connected host holds the Bots to ask. */
function botListUnavailable(list: BotListController): boolean {
  if (list.status === "failed") return true;
  return list.status === "idle" && (list.serverId === null || !list.connected);
}

/**
 * What a Bot removed while its screen is open (from the CLI or another device) leaves behind: the
 * text typed for it moves into the first Bot's box, and a toast says so. A stale link, which never
 * showed the Bot, moves nothing.
 */
function useRemovedBotDraftCarry(
  botId: string,
  profile: BotProfile | null,
  agent: BotAgentRef | null,
  serverId: string | null,
): () => void {
  const copy = useBotCopy();
  const toast = useToast();
  const shown = useRef<{ name: string; agents: BotAgentRef[] } | null>(null);
  const name = profile ? (profile.name ?? copy.title) : null;
  useEffect(() => {
    if (name !== null) shown.current = { name, agents: shown.current?.agents ?? [] };
  }, [name]);
  useEffect(() => {
    const seen = shown.current;
    if (agent && seen && !seen.agents.some((ref) => ref.agentId === agent.agentId)) {
      seen.agents.push(agent);
    }
  }, [agent, name]);
  return useCallback(() => {
    const removed = shown.current;
    if (!removed) return;
    shown.current = null;
    const firstBot = serverId
      ? findBotAgent(useSessionStore.getState().sessions[serverId]?.agents.values() ?? [])
      : null;
    const keptText = carryRemovedBotDraft({
      from: [
        introDraftKey(botId),
        ...removed.agents.map((ref) =>
          buildDraftStoreKey({ serverId: ref.serverId, agentId: ref.agentId }),
        ),
      ],
      to:
        firstBot && serverId
          ? buildDraftStoreKey({ serverId, agentId: firstBot.id })
          : introDraftKey(DEFAULT_BOT_ID),
    });
    toast.show(copy.botRemoved(removed.name, keptText), { testID: "bot-removed-toast" });
  }, [botId, copy, serverId, toast]);
}

/** A Bot other than the first: its profile comes from the daemon, its agent from the store. */
function SpecialistBotContent({ botId }: { botId: string }): ReactElement {
  const copy = useBotCopy();
  const list = useBotList();
  const profile = findBotProfile(list.bots, botId);
  // Bot ids are unique per host only: another host's Bot of the same id is not this one.
  const existing = useExistingBotAgent(botId, list.serverId);
  const [created, setCreated] = useState<BotAgentRef | null>(null);
  const [cleared, setCleared] = useState(false);
  const [introPending, setIntroPending] = useState(false);
  const messageId = useStableMessageId();
  const agent = existing ?? created;
  const handleClear = useCallback(() => {
    setCreated(null);
    setCleared(true);
  }, []);
  const handleCreated = useCallback((ref: BotAgentRef) => {
    setCleared(false);
    setCreated(ref);
  }, []);
  const agentServerId = agent?.serverId ?? null;
  usePinBotHost(agentServerId);
  const embedComposer = useBotComposer(handleClear);
  const featureKnown = useHostFeatureAvailability(list.serverId, "bots");
  // The Bot's host while it is offline: the Việc column keeps its state instead of folding away.
  const lastHost = useLastHost(list.serverId);

  // A Bot the host no longer has (removed, or a stale link) and a host that never had several
  // Bots both lead back to the first Bot, which is always there.
  const gone = list.settled && list.status === "ready" && profile === null && existing === null;
  const onlyOldHosts = useOnlyOldHosts(list.serverId);
  const unsupported = (list.serverId !== null && featureKnown === false) || onlyOldHosts;
  const carryDraft = useRemovedBotDraftCarry(botId, profile, agent, list.serverId);
  useEffect(() => {
    if (!gone && !unsupported) return;
    if (gone) carryDraft();
    router.replace(buildBotRoute());
  }, [carryDraft, gone, unsupported]);

  const lines = useMemo<BotLine[]>(() => {
    const result: BotLine[] = [];
    if (profile) {
      result.push({
        id: "specialist-intro",
        role: "assistant",
        text: copy.specialistIntro(profile.name ?? copy.title, profile.specialty),
      });
    }
    if (cleared) result.push({ id: "cleared", role: "assistant", text: copy.cleared });
    return result;
  }, [copy, profile, cleared]);
  const resolveTarget = useCallback(
    (hosts: readonly BotHostAvailability[]): BotSendTarget => {
      if (hosts.length === 0) return { kind: "no-host" };
      const host = hosts.find((candidate) => candidate.serverId === list.serverId);
      if (host?.connected) return { kind: "host", serverId: host.serverId };
      return { kind: "offline", label: host?.label ?? hosts[0].label };
    },
    [list.serverId],
  );
  const start = useCallback(
    async (client: BotAgentClient, _serverId: string, text: string, extras: BotStartExtras) => {
      if (!profile) throw new Error(copy.botLoadFailed);
      const snapshot = await startSpecialistAgent({
        client,
        bot: {
          id: profile.id,
          name: profile.name,
          specialty: profile.specialty,
          directory: profile.directory,
          provider: profile.provider,
          model: profile.model,
        },
        text,
        clientMessageId: messageId.idFor(text),
        ...extras,
      });
      messageId.reset();
      return snapshot;
    },
    [copy.botLoadFailed, messageId, profile],
  );

  let body: ReactElement;
  if (agent && !introPending) {
    body = <BotChat agent={agent} botId={botId} composer={embedComposer} />;
  } else if (profile) {
    body = (
      <BotIntroConversation
        copy={copy}
        lines={lines}
        resolveTarget={resolveTarget}
        start={start}
        onCreated={handleCreated}
        onPending={setIntroPending}
        botId={botId}
        hostServerId={list.serverId}
        profile={profile}
        directory={profile.directory}
      />
    );
  } else if (botListUnavailable(list)) {
    body = (
      <BotUnavailable
        copy={copy}
        failed={list.status === "failed"}
        hostServerId={list.serverId}
        onRetry={list.refresh}
      />
    );
  } else {
    body = <View style={styles.body} />;
  }

  return (
    <BotFrame
      botId={botId}
      workersServerId={list.serverId ?? ""}
      title={profile?.name ?? copy.title}
      autonomyServerId={agent?.serverId ?? list.serverId ?? lastHost}
      chatAvailable={agent !== null}
      agentId={agentIdOf(agent)}
      agent={agent}
      {...profileTabFacts(profile)}
    >
      {body}
    </BotFrame>
  );
}

/** What a Bot's tab shows and where its workspace is, from its profile once it is read. */
function profileTabFacts(
  profile: BotProfile | null,
): Pick<BotFrameProps, "directory" | "name" | "icon"> {
  return profile
    ? { directory: profile.directory, name: profile.name, icon: profile.icon }
    : { directory: null, name: null, icon: null };
}

/** A Bot whose profile cannot be read: no host at all, or its host did not answer. */
function BotUnavailable({
  copy,
  failed,
  hostServerId,
  onRetry,
}: {
  copy: BotCopy;
  failed: boolean;
  /** The host that holds the Bot: the one to reconnect. */
  hostServerId: string | null;
  onRetry: () => Promise<void>;
}): ReactElement {
  const hosts = useHostAvailability();
  const addHost = useAddHost();
  const handleRetry = useCallback(() => void onRetry(), [onRetry]);
  const notice = useMemo<Notice>(() => {
    if (failed) return { kind: "failed", message: copy.botLoadFailed };
    if (hosts.length === 0) return { kind: "no-host" };
    const holder = hosts.find((host) => host.serverId === hostServerId) ?? hosts[0];
    return { kind: "offline", label: holder.label };
  }, [copy.botLoadFailed, failed, hostServerId, hosts]);
  return (
    <View style={styles.body}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <NoticeCard copy={copy} notice={notice} onAddHost={addHost} onRetry={handleRetry} />
      </ScrollView>
    </View>
  );
}

type Notice =
  | { kind: "none" }
  | { kind: "no-host" }
  | { kind: "offline"; label: string }
  | { kind: "failed"; message: string };

/** What the screen needs to build the Bot's first message: the choice, the media and the words. */
interface BotStartExtras {
  choice?: BotStartChoice;
  media?: BotStartMedia;
}

interface BotIntroConversationProps {
  copy: BotCopy;
  lines: readonly BotLine[];
  /** Which host takes the first message; the first Bot's is any connected host, another Bot's is its own. */
  resolveTarget: (hosts: readonly BotHostAvailability[]) => BotSendTarget;
  start: (
    client: BotAgentClient,
    serverId: string,
    text: string,
    extras: BotStartExtras,
  ) => Promise<{ id: string }>;
  onCreated: (agent: BotAgentRef) => void;
  /** True while there are words in the box or a send is out; the screen keeps this box then. */
  onPending: (pending: boolean) => void;
  botId: string;
  /** The host that holds the Bot, when it is known; the box needs one to offer the model controls. */
  hostServerId: string | null;
  /** The Bot's profile on that host: where its saved model and thinking level live. */
  profile: BotProfile | null;
  /** The Bot's own directory, when it is known. */
  directory: string;
}

function BotIntroConversation(props: BotIntroConversationProps): ReactElement {
  const { copy, lines, resolveTarget, start, onCreated, onPending } = props;
  const hosts = useHostAvailability();
  const [notice, setNotice] = useState<Notice>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const controlsRef = useRef<BotIntroControls | null>(null);
  const addHost = useAddHost({ onAdded: () => setNotice({ kind: "none" }) });
  const target = resolveTarget(hosts);
  // A host that is down still holds the Bot: the box stays, and a send says the host is offline.
  const composerServerId = target.kind === "host" ? target.serverId : props.hostServerId;

  /** Resolves true when the message did not go: what the user wrote stays in the box. */
  const sendMessage = useCallback(
    async (text: string, attachments: ComposerAttachment[], choice?: BotStartChoice) => {
      const to = resolveTarget(hosts);
      if (to.kind === "no-host") {
        setNotice({ kind: "no-host" });
        return true;
      }
      if (to.kind === "offline") {
        setNotice({ kind: "offline", label: to.label });
        return true;
      }
      const client = getHostRuntimeStore().getClient(to.serverId);
      if (!client) {
        setNotice({ kind: "offline", label: to.serverId });
        return true;
      }
      busyRef.current = true;
      setBusy(true);
      try {
        const supportsForge =
          useSessionStore.getState().sessions[to.serverId]?.serverInfo?.features?.forgeSearch ===
          true;
        const media = await buildBotMedia(client, attachments, supportsForge);
        const snapshot = await start(client as BotAgentClient, to.serverId, text, {
          ...(choice ? { choice } : {}),
          media,
        });
        setNotice({ kind: "none" });
        onCreated({ serverId: to.serverId, agentId: snapshot.id });
        return false;
      } catch (error) {
        setNotice({
          kind: "failed",
          message:
            error instanceof NoReadyProviderError
              ? copy.noProviderBody
              : copy.startFailed(error instanceof Error ? error.message : String(error)),
        });
        return true;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [copy, hosts, onCreated, resolveTarget, start],
  );

  const handleIntroSend = useCallback(
    (input: BotIntroSend) => {
      if (busyRef.current) return Promise.resolve(true);
      return sendMessage(input.text, input.attachments, input.choice);
    },
    [sendMessage],
  );
  const handleReady = useCallback((controls: BotIntroControls) => {
    controlsRef.current = controls;
  }, []);
  const handleRetry = useCallback(() => controlsRef.current?.retry(), []);

  return (
    <View style={styles.body}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {lines.map((line) => (
          <View
            key={line.id}
            style={[styles.bubble, line.role === "user" ? styles.userBubble : styles.botBubble]}
            testID={`bot-line-${line.id}`}
          >
            <Text style={styles.bubbleText}>{line.text}</Text>
          </View>
        ))}
        <NoticeCard copy={copy} notice={notice} onAddHost={addHost} onRetry={handleRetry} />
      </ScrollView>
      {composerServerId ? (
        <BotIntroComposer
          serverId={composerServerId}
          botId={props.botId}
          profile={props.profile}
          cwd={props.directory}
          placeholder={copy.messagePlaceholder}
          busy={busy}
          onSend={handleIntroSend}
          onPending={onPending}
          onReady={handleReady}
          choiceNotSaved={copy.choiceNotSaved}
        />
      ) : (
        <NoHostInput
          botId={props.botId}
          copy={copy}
          busy={busy}
          onPending={onPending}
          onReady={handleReady}
          onSend={sendMessage}
        />
      )}
    </View>
  );
}

/**
 * The box while no host is known: there is nothing to pick a model from, and a send says so. It
 * is the plain box the Bot always had, until a host appears and the chat's composer replaces it.
 */
function NoHostInput({
  botId,
  copy,
  busy,
  onPending,
  onReady,
  onSend,
}: {
  botId: string;
  copy: BotCopy;
  busy: boolean;
  onPending: (pending: boolean) => void;
  onReady: (controls: BotIntroControls) => void;
  onSend: (text: string, attachments: ComposerAttachment[]) => Promise<boolean>;
}): ReactElement {
  // The words live in the Bot's draft, the one the chat's composer takes over when a host appears,
  // so nothing typed here is lost when the box changes.
  const draftKey = useMemo(() => introDraftKey(botId), [botId]);
  const [draft, setDraft] = useState(
    () => useDraftStore.getState().getDraftInput(draftKey)?.text ?? "",
  );
  const inputRef = useRef<EditingTextInputHandle>(null);
  useEffect(() => {
    if (draft) inputRef.current?.replaceText(draft);
    // Only the words that were there when the box opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const handleChange = useCallback(
    (value: string) => {
      setDraft(value);
      useDraftStore.getState().editDraftText({ draftKey, text: value });
    },
    [draftKey],
  );
  const pending = busy || draft.trim().length > 0;
  useEffect(() => {
    onPending(pending);
  }, [onPending, pending]);
  useEffect(() => () => onPending(false), [onPending]);
  useEffect(() => subscribeBotInputFocus(() => inputRef.current?.focus()), []);
  const submit = useCallback(() => {
    const text = draft.trim();
    if (!text || busy) return;
    void (async () => {
      const kept = await onSend(text, []);
      if (kept) return;
      inputRef.current?.replaceText("");
      setDraft("");
      useDraftStore.getState().clearDraftInput({ draftKey, lifecycle: "sent" });
    })();
  }, [busy, draft, draftKey, onSend]);
  useEffect(() => {
    onReady({ retry: submit });
  }, [onReady, submit]);
  return (
    <View style={styles.composer}>
      <FormTextInput
        frameStyle={styles.input}
        ref={inputRef}
        onChangeText={handleChange}
        onSubmitEditing={submit}
        placeholder={copy.messagePlaceholder}
        autoFocus
        returnKeyType="send"
        blurOnSubmit={false}
        editable={!busy}
        testID="bot-input"
      />
      <Button onPress={submit} disabled={busy || draft.trim().length === 0} testID="bot-send">
        {busy ? copy.starting : copy.send}
      </Button>
    </View>
  );
}

function NoticeCard({
  copy,
  notice,
  onAddHost,
  onRetry,
}: {
  copy: BotCopy;
  notice: Notice;
  onAddHost: () => void;
  onRetry: () => void;
}): ReactElement | null {
  if (notice.kind === "none") return null;
  if (notice.kind === "failed") {
    return (
      <View style={styles.notice} testID="bot-notice">
        <Text style={styles.noticeError}>{notice.message}</Text>
        <Button variant="outline" onPress={onRetry}>
          {copy.retry}
        </Button>
      </View>
    );
  }
  const offline = notice.kind === "offline";
  return (
    <View style={styles.notice} testID="bot-notice">
      <Text style={styles.noticeTitle}>
        {offline ? copy.offlineTitle(notice.label) : copy.noHostTitle}
      </Text>
      <Text style={styles.noticeBody}>{offline ? copy.offlineBody : copy.noHostBody}</Text>
      {offline ? (
        <Button variant="outline" onPress={onRetry}>
          {copy.retry}
        </Button>
      ) : (
        <Button variant="outline" onPress={onAddHost}>
          {copy.addHost}
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  frame: { flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 },
  main: { flex: 1, minWidth: 0 },
  column: {
    width: TASKS_COLUMN_WIDTH,
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  sheetBody: { flex: 1, minHeight: 0 },
  body: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
  },
  bubble: {
    maxWidth: "85%",
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  botBubble: { alignSelf: "flex-start", backgroundColor: theme.colors.surface2 },
  userBubble: { alignSelf: "flex-end", backgroundColor: theme.colors.surface3 },
  bubbleText: { color: theme.colors.foreground, fontSize: theme.fontSize.content },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
  },
  input: {
    flex: 1,
  },
  notice: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  noticeTitle: { color: theme.colors.foreground, fontWeight: theme.fontWeight.medium },
  noticeBody: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  noticeError: { color: theme.colors.palette.red[300], fontSize: theme.fontSize.sm },
}));
