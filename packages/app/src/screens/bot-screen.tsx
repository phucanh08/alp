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
import { ScrollView, View } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import {
  EditingTextInput as TextInput,
  type EditingTextInputHandle,
} from "@/components/ui/text-input";
import { FilePanelLoading } from "@/file-panels/loading";
import { useAddHost } from "@/hosts/add-host";
import { findBotAgent } from "@/bot/bot-agent";
import {
  buildBotScreenLines,
  resolveBotSendTarget,
  resolveBotSubmit,
  type BotHostAvailability,
} from "@/bot/bot-conversation";
import type { BotCopy } from "@/bot/bot-copy";
import { useBotCopy } from "@/bot/use-bot-copy";
import { useBotHostSync } from "@/bot/use-bot-host-sync";
import type { NeedsYouRow } from "@/bot/bot-needs-you";
import type { WorkingRow } from "@/bot/bot-working";
import { useNeedsYouRows, useWorkingRows } from "@/bot/use-bot-rows";
import { NeedsYouSection } from "@/components/bot/needs-you-section";
import { WorkingSection } from "@/components/bot/working-section";
import { AutonomySection } from "@/components/bot/autonomy-section";
import { useAutonomyProjects, useBotAutonomy } from "@/bot/use-bot-autonomy";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { saveBotProfileToHost } from "@/bot/save-bot-profile";
import { NoReadyProviderError, startBotAgent } from "@/bot/start-bot-agent";
import { getHostRuntimeStore, isHostRuntimeConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useBotProfileHydrated, useBotProfileStore } from "@/stores/bot-profile-store";

const LOADING = <FilePanelLoading />;
const AgentEmbed = lazy(async () => ({ default: (await import("@/agent-embed")).AgentEmbed }));

interface BotAgentRef {
  serverId: string;
  agentId: string;
}

/** The Bot agent already on any host, so a reopened Bot continues its real conversation. */
function useExistingBotAgent(): BotAgentRef | null {
  const key = useSessionStore((state) => {
    for (const [serverId, session] of Object.entries(state.sessions)) {
      const bot = findBotAgent(session.agents.values());
      if (bot) return `${serverId}\u0000${bot.id}`;
    }
    return null;
  });
  return useMemo(() => {
    if (!key) return null;
    const [serverId, agentId] = key.split("\u0000");
    return { serverId, agentId };
  }, [key]);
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

export function BotScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  return <BotScreenContent />;
}

function BotScreenContent(): ReactElement {
  const copy = useBotCopy();
  const hydrated = useBotProfileHydrated();
  const name = useBotProfileStore((state) => state.name);
  const iconDecided = useBotProfileStore((state) => state.iconDecided);
  const { pending, ownerServerId: botHostId } = useBotHostSync({ explicit: true });
  const existing = useExistingBotAgent();
  const [created, setCreated] = useState<BotAgentRef | null>(null);
  const [cleared, setCleared] = useState(false);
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
  useEffect(() => {
    // The host that holds the Bot keeps its grants through `/clear`, when there is no agent.
    if (agentServerId) useBotProfileStore.getState().setBotHost(agentServerId);
  }, [agentServerId]);
  const autonomy = useBotAutonomy(agentServerId ?? botHostId);
  const autonomyProjects = useAutonomyProjects();
  const needsYouRows = useNeedsYouRows(copy);
  const workingRows = useWorkingRows(copy);
  const openAgentRow = useCallback((row: NeedsYouRow | WorkingRow) => {
    navigateToAgent({
      serverId: row.serverId,
      agentId: row.agentId,
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    });
  }, []);
  const embedComposer = useMemo(
    () => ({
      inputMode: "chat" as const,
      placeholder: copy.messagePlaceholder,
      onClear: handleClear,
    }),
    [copy.messagePlaceholder, handleClear],
  );

  // Until the host's memory has been read, an unnamed Bot may just be one this device has not
  // heard about; asking for a name now would overwrite it.
  let body: ReactElement;
  if (!hydrated || pending) {
    body = <View style={styles.body} />;
  } else if (agent && name !== null && iconDecided) {
    body = (
      <View style={styles.body} testID="bot-chat">
        <Suspense fallback={LOADING}>
          <AgentEmbed
            serverId={agent.serverId}
            agentId={agent.agentId}
            composer={embedComposer}
            testID="bot-agent-embed"
          />
        </Suspense>
      </View>
    );
  } else {
    body = <BotIntroConversation copy={copy} cleared={cleared} onCreated={handleCreated} />;
  }

  return (
    <View style={styles.container} testID="bot-screen">
      <MenuHeader title={name ?? copy.title} />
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
      {body}
    </View>
  );
}

type Notice =
  | { kind: "none" }
  | { kind: "error"; message: string }
  | { kind: "no-host" }
  | { kind: "offline"; label: string }
  | { kind: "failed"; message: string };

function BotIntroConversation({
  copy,
  cleared,
  onCreated,
}: {
  copy: BotCopy;
  cleared: boolean;
  onCreated: (agent: BotAgentRef) => void;
}): ReactElement {
  const name = useBotProfileStore((state) => state.name);
  const icon = useBotProfileStore((state) => state.icon);
  const iconDecided = useBotProfileStore((state) => state.iconDecided);
  const setName = useBotProfileStore((state) => state.setName);
  const setIcon = useBotProfileStore((state) => state.setIcon);
  const skipIcon = useBotProfileStore((state) => state.skipIcon);
  const hosts = useHostAvailability();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<Notice>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [onboardedHere, setOnboardedHere] = useState(false);
  const busyRef = useRef(false);
  const inputRef = useRef<EditingTextInputHandle>(null);
  const clearDraft = useCallback(() => {
    inputRef.current?.replaceText("");
    setDraft("");
  }, []);
  const lines = useMemo(
    () => buildBotScreenLines(copy, { name, icon, iconDecided }, { onboardedHere, cleared }),
    [copy, name, icon, iconDecided, onboardedHere, cleared],
  );
  const addHost = useAddHost({ onAdded: () => setNotice({ kind: "none" }) });

  const sendMessage = useCallback(
    async (text: string) => {
      const target = resolveBotSendTarget(hosts);
      if (target.kind === "no-host") return setNotice({ kind: "no-host" });
      if (target.kind === "offline") return setNotice({ kind: "offline", label: target.label });
      const client = getHostRuntimeStore().getClient(target.serverId);
      if (!client || name === null) return setNotice({ kind: "offline", label: target.serverId });
      busyRef.current = true;
      setBusy(true);
      try {
        const snapshot = await startBotAgent({
          client,
          name,
          text,
          remembered: useBotProfileStore.getState().directoryByHost[target.serverId] ?? null,
          remember: (directory) =>
            useBotProfileStore.getState().setDirectory(target.serverId, directory),
          clientMessageId: crypto.randomUUID(),
        });
        clearDraft();
        setNotice({ kind: "none" });
        onCreated({ serverId: target.serverId, agentId: snapshot.id });
      } catch (error) {
        setNotice({
          kind: "failed",
          message:
            error instanceof NoReadyProviderError
              ? copy.noProviderBody
              : copy.startFailed(error instanceof Error ? error.message : String(error)),
        });
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [clearDraft, copy, hosts, name, onCreated],
  );

  const submit = useCallback(() => {
    if (busyRef.current) return;
    const action = resolveBotSubmit(copy, { name, iconDecided }, draft);
    if (action.kind === "ignore") return;
    if (action.kind === "error") return setNotice({ kind: "error", message: action.message });
    if (action.kind === "name") {
      if (setName(action.name)) {
        setOnboardedHere(true);
        saveBotProfileToHost();
        clearDraft();
        setNotice({ kind: "none" });
      }
      return;
    }
    if (action.kind === "icon") {
      if (setIcon(action.icon)) {
        saveBotProfileToHost();
        clearDraft();
        setNotice({ kind: "none" });
      }
      return;
    }
    void sendMessage(action.text);
  }, [clearDraft, copy, draft, iconDecided, name, sendMessage, setIcon, setName]);

  const skip = useCallback(() => {
    skipIcon();
    saveBotProfileToHost();
    clearDraft();
    setNotice({ kind: "none" });
  }, [clearDraft, skipIcon]);
  const askingIcon = name !== null && !iconDecided;
  let placeholder = copy.messagePlaceholder;
  if (name === null) placeholder = copy.namePlaceholder;
  else if (askingIcon) placeholder = copy.iconPlaceholder;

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
        <NoticeCard copy={copy} notice={notice} onAddHost={addHost} onRetry={submit} />
      </ScrollView>
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          ref={inputRef}
          onChangeText={setDraft}
          onSubmitEditing={submit}
          placeholder={placeholder}
          autoFocus
          returnKeyType="send"
          blurOnSubmit={false}
          editable={!busy}
          testID="bot-input"
        />
        {askingIcon ? (
          <Button variant="outline" onPress={skip} disabled={busy} testID="bot-skip-icon">
            {copy.skipIcon}
          </Button>
        ) : null}
        <Button onPress={submit} disabled={busy || draft.trim().length === 0} testID="bot-send">
          {busy ? copy.starting : copy.send}
        </Button>
      </View>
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
  if (notice.kind === "error" || notice.kind === "failed") {
    return (
      <View style={styles.notice} testID="bot-notice">
        <Text style={styles.noticeError}>{notice.message}</Text>
        {notice.kind === "failed" ? (
          <Button variant="outline" onPress={onRetry}>
            {copy.retry}
          </Button>
        ) : null}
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
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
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
