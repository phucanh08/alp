import AsyncStorage from "@react-native-async-storage/async-storage";
import { pickBotModeId } from "@alp/protocol/bot-agent-launch";
import type { FormPreferencesBackend } from "@/hooks/use-form-preferences";
import type { FormPreferenceUpdate } from "./service";
import {
  DEFAULT_FORM_PREFERENCES,
  parseFormPreferences,
  type FormPreferences,
} from "./preferences";

const STORAGE_PREFIX = "@alp:bot-form-preferences:";

/**
 * What a Bot's composer remembers: the values of the provider's option controls (fast mode and
 * the like), and the mode its agents start in. Nothing else.
 *
 * The provider, model and thinking level are the Bot's profile on the host, so they come from
 * there. The mode is never remembered: a message opens its agent in `pickBotModeId` unless the
 * user picks another for that one message, and that pick must not reach the next one.
 */
export function sanitizeBotPreferences(preferences: FormPreferences): FormPreferences {
  const providerPreferences: NonNullable<FormPreferences["providerPreferences"]> = {};
  for (const [provider, remembered] of Object.entries(preferences.providerPreferences ?? {})) {
    if (remembered.options && Object.keys(remembered.options).length > 0) {
      providerPreferences[provider] = { options: remembered.options };
    }
  }
  const claudeMode = pickBotModeId("claude");
  if (claudeMode) {
    providerPreferences.claude = { ...providerPreferences.claude, mode: claudeMode };
  }
  return { ...DEFAULT_FORM_PREFERENCES, providerPreferences };
}

class BotFormPreferences implements FormPreferencesBackend {
  private current: FormPreferences | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storageKey: string) {}

  async load(): Promise<FormPreferences> {
    if (this.current) return this.current;
    let stored: unknown = null;
    try {
      const raw = await AsyncStorage.getItem(this.storageKey);
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    this.current ??= sanitizeBotPreferences(parseFormPreferences(stored));
    return this.current;
  }

  update(update: FormPreferenceUpdate): Promise<FormPreferences> {
    const run = this.queue.then(async () => {
      const before = await this.load();
      const merged = typeof update === "function" ? update(before) : { ...before, ...update };
      const clean = sanitizeBotPreferences(parseFormPreferences(merged));
      this.current = clean;
      await AsyncStorage.setItem(this.storageKey, JSON.stringify(clean)).catch(() => undefined);
      return clean;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

const backends = new Map<string, BotFormPreferences>();

/** The remembered choices of one Bot's composer on one host; the same object every time. */
export function botFormPreferences(serverId: string, botId: string): FormPreferencesBackend {
  const key = `${serverId}:${botId}`;
  let backend = backends.get(key);
  if (!backend) {
    backend = new BotFormPreferences(`${STORAGE_PREFIX}${key}`);
    backends.set(key, backend);
  }
  return backend;
}

export function botFormPreferencesKey(serverId: string, botId: string): string {
  return `bot:${serverId}:${botId}`;
}
