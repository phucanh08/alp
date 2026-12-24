import { useMemo, type ReactElement, type ReactNode } from "react";
import { botFormPreferences, botFormPreferencesKey } from "@/create-agent-preferences/bot-scope";
import { FormPreferencesScopeProvider } from "@/hooks/use-form-preferences";

/**
 * Everything inside remembers its choices (option values, the mode its agents start in) for this
 * Bot on this host, apart from the chat's: a pick made in a Bot never moves what a new chat opens
 * with, and a new chat's pick never moves the Bot's.
 */
export function BotPreferencesScope(props: {
  serverId: string;
  botId: string;
  children: ReactNode;
}): ReactElement {
  const { serverId, botId, children } = props;
  const backend = useMemo(() => botFormPreferences(serverId, botId), [botId, serverId]);
  return (
    <FormPreferencesScopeProvider
      scopeKey={botFormPreferencesKey(serverId, botId)}
      backend={backend}
    >
      {children}
    </FormPreferencesScopeProvider>
  );
}
