import { z } from "zod";

import type { PersistedConfig } from "../persisted-config.js";
import type { AlpOpenAIConfig, AlpSpeechConfig } from "../bootstrap.js";
import { resolveLocalSpeechConfig } from "./providers/local/config.js";
import { resolveOpenAiSpeechConfig } from "./providers/openai/config.js";
import {
  SpeechProviderIdSchema,
  type RequestedSpeechProvider,
  type RequestedSpeechProviders,
} from "./speech-types.js";

const OptionalSpeechProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(SpeechProviderIdSchema)
  .optional();

const OptionalBooleanFlagSchema = z
  .union([z.boolean(), z.string().trim().toLowerCase()])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }
    if (value === undefined) {
      return undefined;
    }
    if (["1", "true", "yes", "y", "on"].includes(value)) {
      return true;
    }
    if (["0", "false", "no", "n", "off"].includes(value)) {
      return false;
    }
    return undefined;
  });

const RequestedSpeechProvidersSchema = z.object({
  dictationStt: OptionalSpeechProviderSchema.default("local"),
  voiceTurnDetection: OptionalSpeechProviderSchema.default("local"),
  voiceStt: OptionalSpeechProviderSchema.default("local"),
  voiceTts: OptionalSpeechProviderSchema.default("local"),
});

// Voice mode is opt-in: it downloads its own models and runs a hidden agent, so a host only pays
// for it once someone turns it on. Dictation is on by default only where it is already set up,
// so a new host downloads nothing until someone turns dictation on (see resolveDictationEnabled).
export const VOICE_MODE_ENABLED_BY_DEFAULT = false;

function resolveOptionalBooleanFlag(value: unknown, fallback: boolean): boolean {
  return OptionalBooleanFlagSchema.parse(value) ?? fallback;
}

interface FeatureProviderInputs {
  configuredValue: string | undefined;
  enabled: boolean;
  enabledIfSetUp?: boolean;
}

/**
 * An explicit setting or ALP_DICTATION_ENABLED decides. Otherwise dictation through OpenAI stays
 * on, as it was before dictation became opt-in, since it downloads nothing. Local dictation is on
 * only where the model it uses is already on disk, which the speech runtime checks. A change of
 * model or provider while dictation awaits opt-in is saved with dictation off
 * (DaemonConfigStore), so choosing a model never turns dictation on by itself.
 */
function resolveDictationEnabled(params: { env: NodeJS.ProcessEnv; persisted: PersistedConfig }): {
  enabled: boolean;
  enabledIfSetUp?: boolean;
} {
  const { env, persisted } = params;
  const explicit = OptionalBooleanFlagSchema.parse(
    firstSpeechDefinedValue<string | boolean>([
      env.ALP_DICTATION_ENABLED,
      persisted.features?.dictation?.enabled,
    ]),
  );
  if (explicit !== undefined) {
    return { enabled: explicit };
  }
  const provider =
    env.ALP_DICTATION_STT_PROVIDER?.trim().toLowerCase() ||
    persisted.features?.dictation?.stt?.provider;
  return provider === "openai" ? { enabled: true } : { enabled: true, enabledIfSetUp: true };
}

function firstSpeechDefinedValue<T>(values: Array<T | null | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function buildFeatureProviderInputs(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): Record<keyof RequestedSpeechProviders, FeatureProviderInputs> {
  const voiceModeEnabled = resolveOptionalBooleanFlag(
    firstSpeechDefinedValue<string | boolean>([
      params.env.ALP_VOICE_MODE_ENABLED,
      params.persisted.features?.voiceMode?.enabled,
    ]),
    VOICE_MODE_ENABLED_BY_DEFAULT,
  );
  return {
    dictationStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.ALP_DICTATION_STT_PROVIDER,
        params.persisted.features?.dictation?.stt?.provider,
      ]),
      ...resolveDictationEnabled(params),
    },
    voiceTurnDetection: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.ALP_VOICE_TURN_DETECTION_PROVIDER,
        params.persisted.features?.voiceMode?.turnDetection?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.ALP_VOICE_STT_PROVIDER,
        params.persisted.features?.voiceMode?.stt?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceTts: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.ALP_VOICE_TTS_PROVIDER,
        params.persisted.features?.voiceMode?.tts?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
  };
}

function buildRequestedFeatureProvider(
  inputs: FeatureProviderInputs,
  parsedValue: z.infer<typeof SpeechProviderIdSchema>,
): RequestedSpeechProvider {
  return {
    provider: parsedValue,
    explicit: inputs.configuredValue !== undefined,
    enabled: inputs.enabled,
    ...(inputs.enabledIfSetUp ? { enabledIfSetUp: true } : {}),
  };
}

export function resolveRequestedSpeechProviders(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): RequestedSpeechProviders {
  const featureProviders = buildFeatureProviderInputs(params);

  const parsed = RequestedSpeechProvidersSchema.parse({
    dictationStt: featureProviders.dictationStt.configuredValue ?? "local",
    voiceTurnDetection: featureProviders.voiceTurnDetection.configuredValue ?? "local",
    voiceStt: featureProviders.voiceStt.configuredValue ?? "local",
    voiceTts: featureProviders.voiceTts.configuredValue ?? "local",
  });

  return {
    dictationStt: buildRequestedFeatureProvider(featureProviders.dictationStt, parsed.dictationStt),
    voiceTurnDetection: buildRequestedFeatureProvider(
      featureProviders.voiceTurnDetection,
      parsed.voiceTurnDetection,
    ),
    voiceStt: buildRequestedFeatureProvider(featureProviders.voiceStt, parsed.voiceStt),
    voiceTts: buildRequestedFeatureProvider(featureProviders.voiceTts, parsed.voiceTts),
  };
}

export function resolveSpeechConfig(params: {
  alpHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): {
  openai: AlpOpenAIConfig | undefined;
  speech: AlpSpeechConfig;
} {
  const providers = resolveRequestedSpeechProviders({
    env: params.env,
    persisted: params.persisted,
  });

  const local = resolveLocalSpeechConfig({
    alpHome: params.alpHome,
    env: params.env,
    persisted: params.persisted,
    providers,
  });

  const openai = resolveOpenAiSpeechConfig({
    env: params.env,
    persisted: params.persisted,
    providers,
  });

  return {
    openai,
    speech: {
      providers,
      localModelsDir: local.modelsDir,
      sttLanguages: local.sttLanguages,
      ...(local.local ? { local: local.local } : {}),
    },
  };
}
