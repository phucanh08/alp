import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { useBotProfileStore, whenBotProfileHydrated } from "@/stores/bot-profile-store";
import { botSyncTarget } from "./bot-host";
import { writeBotProfile, type BotMemoryClient } from "./bot-host-memory";
import { botMemoryLayoutForHost } from "./bot-memory-layout";
import { getBotHostNow } from "./use-bot-host-sync";
import { ensureBotDirectory, type BotAgentClient } from "./start-bot-agent";

let timer: ReturnType<typeof setTimeout> | null = null;
let queue: Promise<void> = Promise.resolve();

async function saveNow(): Promise<void> {
  await whenBotProfileHydrated();
  const runtime = getHostRuntimeStore();
  const state = useBotProfileStore.getState();
  const hosts = runtime.getHosts().map((host) => ({
    serverId: host.serverId,
    connected: isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
  }));
  // The same host as every other place that shows or changes the Bot.
  const choice = getBotHostNow();
  const target = botSyncTarget(choice, hosts, true);
  const client = target ? runtime.getClient(target) : null;
  if (!target || !client) return;
  const directory = await ensureBotDirectory({
    client: client as Pick<BotAgentClient, "createProjectDirectory">,
    remembered: state.directoryByHost[target] ?? null,
    remember: (path) => useBotProfileStore.getState().setDirectory(target, path),
  });
  const latest = useBotProfileStore.getState();
  await writeBotProfile(
    client as BotMemoryClient,
    directory,
    { name: latest.name, icon: latest.icon, iconDecided: latest.iconDecided },
    botMemoryLayoutForHost(target),
  );
}

/**
 * Writes the app's current Bot name and icon into the host's memory. The local profile has
 * already changed; a host that is offline or fails keeps the edit locally and the next sync with
 * a host that has no name pushes it. `debounceMs` batches the keystrokes of a settings field.
 */
export function saveBotProfileToHost(options: { debounceMs?: number } = {}): void {
  if (timer) clearTimeout(timer);
  const run = () => {
    timer = null;
    queue = queue.then(saveNow).catch((error) => {
      console.warn("[Bot] Could not save the Bot's memory", error);
    });
  };
  if (options.debounceMs) timer = setTimeout(run, options.debounceMs);
  else run();
}
