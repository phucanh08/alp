import { useCallback, useState, type ReactElement } from "react";
import { SettingsCard, SettingsInput, SettingsSection } from "@/components/settings";
import { describeNameError } from "@/bot/bot-conversation";
import { validateBotIcon } from "@/bot/bot-icon";
import { validateBotName } from "@/bot/bot-name";
import { useBotCopy } from "@/bot/use-bot-copy";
import { useBotProfileStore } from "@/stores/bot-profile-store";

/**
 * Settings > Sidebar > Bot: the name and emoji the sidebar row and the /bot header show. Each
 * field saves as you type once its value is valid, so an invalid edit keeps the last good one.
 */
export function BotProfileSection(): ReactElement {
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
      useBotProfileStore.getState().setName(result.name);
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
      useBotProfileStore.getState().setIcon(text);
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
