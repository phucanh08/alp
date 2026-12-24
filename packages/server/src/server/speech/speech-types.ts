import { z } from "zod";

export const SpeechProviderIdSchema = z.enum(["openai", "local"]);
export type SpeechProviderId = z.infer<typeof SpeechProviderIdSchema>;

export const RequestedSpeechProviderSchema = z.object({
  provider: SpeechProviderIdSchema,
  explicit: z.boolean(),
  enabled: z.boolean().optional(),
  // On only where it is already set up. Set for dictation that nobody configured or turned on or
  // off: the speech runtime keeps it off, downloading nothing, while the host has no local
  // speech-to-text model on disk.
  enabledIfSetUp: z.boolean().optional(),
});
export type RequestedSpeechProvider = z.infer<typeof RequestedSpeechProviderSchema>;

export interface RequestedSpeechProviders {
  dictationStt: RequestedSpeechProvider;
  voiceTurnDetection: RequestedSpeechProvider;
  voiceStt: RequestedSpeechProvider;
  voiceTts: RequestedSpeechProvider;
}
