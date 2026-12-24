import type { TFunction } from "i18next";
import type { DaemonClient } from "@alp/client/internal/daemon-client";
import type { LocalSpeechModel } from "@alp/protocol/speech/rpc-schemas";
import { formatModelSize } from "@/screens/settings/voice/voice-settings";
import type { DaemonServerInfo } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { getVoiceReadinessState } from "@/utils/server-info-capabilities";

/**
 * Dictation that is off only because nobody turned it on: the daemon reports what turning it on
 * downloads first. Null on daemons that turn dictation on by themselves (older hosts), and once
 * dictation was turned on or off on purpose.
 */
export function getDictationSetup(
  serverInfo: DaemonServerInfo | null | undefined,
): { downloadBytes: number } | null {
  const state = getVoiceReadinessState({ serverInfo, mode: "dictation" });
  if (!state || state.enabled || !state.setup) return null;
  return state.setup;
}

/**
 * What turning dictation on downloads, for the confirmation shown before it is turned on. The
 * local model the dictation site uses decides when the catalog is loaded; the daemon's own figure
 * covers the rest. Null when nothing needs downloading.
 */
export function resolveDictationDownload(input: {
  model: LocalSpeechModel | undefined;
  setupDownloadBytes: number | null;
}): { bytes: number; label: string | null } | null {
  if (input.model) {
    return input.model.status === "installed"
      ? null
      : { bytes: input.model.downloadSizeBytes, label: input.model.label };
  }
  if (input.setupDownloadBytes !== null && input.setupDownloadBytes > 0) {
    return { bytes: input.setupDownloadBytes, label: null };
  }
  return null;
}

/** Asks before turning dictation on starts a download, naming what it downloads and its size. */
export function confirmDictationDownload(
  t: TFunction,
  download: { bytes: number; label: string | null },
): Promise<boolean> {
  const size = formatModelSize(download.bytes);
  return confirmDialog({
    title: t("settings.voice.dictation.downloadTitle"),
    message: download.label
      ? t("settings.voice.dictation.downloadMessage", { label: download.label, size })
      : t("settings.voice.dictation.downloadMessageSize", { size }),
    confirmLabel: t("settings.voice.dictation.downloadConfirm"),
    cancelLabel: t("common.actions.cancel"),
  });
}

/**
 * The microphone on a host where dictation awaits opt-in: asks before downloading, then turns
 * dictation on, which starts the download on the host.
 */
export async function turnOnDictation(input: {
  client: DaemonClient | null;
  setup: { downloadBytes: number };
  t: TFunction;
  toast: { show: (message: string) => unknown; error: (message: string) => void };
}): Promise<void> {
  const { client, setup, t, toast } = input;
  if (!client) return;
  const download = resolveDictationDownload({
    model: undefined,
    setupDownloadBytes: setup.downloadBytes,
  });
  if (download && !(await confirmDictationDownload(t, download))) return;
  try {
    await client.patchDaemonConfig({ features: { dictation: { enabled: true } } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    toast.error(`${t("settings.voice.saveError")}: ${message}`);
    return;
  }
  if (download) {
    toast.show(
      t("settings.voice.dictation.downloadStarted", { size: formatModelSize(download.bytes) }),
    );
  }
}
