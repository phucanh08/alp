import { useCallback, useState, type ReactElement } from "react";
import { SettingsCard, SettingsInput, SettingsSection } from "@/components/settings";
import { describeNameError } from "@/bot/bot-conversation";
import { validateBotIcon } from "@/bot/bot-icon";
import { validateBotName } from "@/bot/bot-name";
import { saveBotProfileToHost } from "@/bot/save-bot-profile";
import { useBotCopy } from "@/bot/use-bot-copy";
import { useBotHostSync } from "@/bot/use-bot-host-sync";
import { useBotProfileStore } from "@/stores/bot-profile-store";

const SAVE_DELAY_MS = 500;

/**
 * Settings > Sidebar > Bot: the name and emoji the sidebar row and the /bot header show. They live
 * in the Bot's memory on the host, so an edit is written there. Each field saves as you type once
 * its value is valid, so an invalid edit keeps the last good one.
 */
export function BotProfileSection(): ReactElement | null {
  // The fields start from the cache, so wait for the host's name to land in it first.
  const { pending } = useBotHostSync({ explicit: false });
  return pending ? null : <BotProfileFields />;
}

function BotProfileFields(): ReactElement {
  const copy = useBotCopy();
  const [initialName] = useState(() => useBotProfileStore.getState().name ?? "");
  const [initialIcon] = useState(() => useBotProfileStore.getState().icon ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);

  const changeName = useCallback(
    (text: string) => {
      const result = validateBotName(text);
      if (!result.ok) {
        setNameError(describeNameError(copy, result));
        return;
      }
      setNameError(null);
      if (useBotProfileStore.getState().setName(result.name)) {
        saveBotProfileToHost({ debounceMs: SAVE_DELAY_MS });
      }
    },
    [copy],
  );

  const changeIcon = useCallback(
    (text: string) => {
      if (text.trim().length > 0 && !validateBotIcon(text).ok) {
        setIconError(copy.iconInvalid);
        return;
      }
      setIconError(null);
      if (useBotProfileStore.getState().setIcon(text)) {
        saveBotProfileToHost({ debounceMs: SAVE_DELAY_MS });
      }
    },
    [copy],
  );

  return (
    <SettingsSection title={copy.settingsTitle} testID="settings-bot-profile">
      <SettingsCard>
        <SettingsInput
          label={copy.nameLabel}
          hint={nameError ?? undefined}
          initialValue={initialName}
          placeholder={copy.namePlaceholder}
          onChangeText={changeName}
        />
        <SettingsInput
          label={copy.iconLabel}
          hint={iconError ?? undefined}
          initialValue={initialIcon}
          placeholder={copy.iconPlaceholder}
          onChangeText={changeIcon}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
