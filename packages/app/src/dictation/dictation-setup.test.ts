import { describe, expect, it } from "vitest";
import type { LocalSpeechModel } from "@alp/protocol/speech/rpc-schemas";
import type { DaemonServerInfo } from "@/stores/session-store";
import { getDictationSetup, resolveDictationDownload } from "./dictation-setup";

function serverInfo(dictation: Record<string, unknown> | undefined): DaemonServerInfo {
  return {
    serverId: "host",
    capabilities: dictation
      ? { voice: { dictation, voice: { enabled: false, reason: "" } } }
      : undefined,
  } as unknown as DaemonServerInfo;
}

const parakeet: LocalSpeechModel = {
  id: "parakeet-tdt-0.6b-v2-int8",
  kind: "stt",
  label: "Parakeet v2",
  description: "",
  languages: ["en"],
  downloadSizeBytes: 482_440_461,
  isDefault: true,
  inUse: false,
  status: "not_installed",
};

describe("dictation setup", () => {
  it("is offered only while dictation awaits opt-in", () => {
    expect(
      getDictationSetup(
        serverInfo({ enabled: false, reason: "off", setup: { downloadBytes: 482_440_461 } }),
      ),
    ).toEqual({ downloadBytes: 482_440_461 });
    expect(getDictationSetup(serverInfo({ enabled: false, reason: "off" }))).toBeNull();
    expect(getDictationSetup(serverInfo({ enabled: true, reason: "" }))).toBeNull();
    expect(getDictationSetup(serverInfo(undefined))).toBeNull();
  });

  it("names the model and its size when it is not on the host yet", () => {
    expect(resolveDictationDownload({ model: parakeet, setupDownloadBytes: null })).toEqual({
      bytes: 482_440_461,
      label: "Parakeet v2",
    });
    expect(
      resolveDictationDownload({
        model: { ...parakeet, status: "installed" },
        setupDownloadBytes: 482_440_461,
      }),
    ).toBeNull();
  });

  it("falls back to the daemon's figure before the catalog loads", () => {
    expect(resolveDictationDownload({ model: undefined, setupDownloadBytes: 10 })).toEqual({
      bytes: 10,
      label: null,
    });
    expect(resolveDictationDownload({ model: undefined, setupDownloadBytes: 0 })).toBeNull();
    expect(resolveDictationDownload({ model: undefined, setupDownloadBytes: null })).toBeNull();
  });
});
