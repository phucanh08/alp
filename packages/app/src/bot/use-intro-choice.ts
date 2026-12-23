import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { initialValuesOf, sameChoice, type BotChoice } from "./bot-choice";

/**
 * The draft of a Bot's first message. One key per Bot and not per host: words typed before the
 * screen knows which host holds the Bot, or while that host changes, stay in the box.
 */
export function introDraftKey(botId: string): string {
  return buildDraftStoreKey({ serverId: "bot-intro", agentId: botId });
}

export interface SaveTracker {
  /** How many saves of the Bot's choice are out (asked, not yet answered). */
  pending: number;
  /** The last choice asked for. */
  lastSent: MutableRefObject<BotChoice | null>;
  begin: (choice: BotChoice) => void;
  end: () => void;
}

/** Counts the saves of the user's picks that are out, and remembers the last one asked for. */
export function useSaveTracker(): SaveTracker {
  const [pending, setPending] = useState(0);
  const lastSent = useRef<BotChoice | null>(null);
  const begin = useCallback((choice: BotChoice) => {
    lastSent.current = choice;
    setPending((count) => count + 1);
  }, []);
  const end = useCallback(() => setPending((count) => Math.max(0, count - 1)), []);
  return useMemo(() => ({ pending, lastSent, begin, end }), [begin, end, pending]);
}

/**
 * The values the first message's form opens on. They change only for a change the profile got from
 * elsewhere (the Bot's form, the CLI, another device), and only while no save of the user's own is
 * out: a profile read while one is out is an older pick, and taking it would rebuild the form and
 * forget the picks made since (and a mode picked for this message). The user's last pick wins.
 */
export function useFormInitialValues(
  profileChoice: BotChoice | null,
  tracker: Pick<SaveTracker, "pending" | "lastSent">,
  readyProvider: string | null,
) {
  const [adopted, setAdopted] = useState(profileChoice);
  const seen = useRef(profileChoice);
  const { pending, lastSent } = tracker;
  useEffect(() => {
    if (pending > 0 || sameChoice(seen.current, profileChoice)) return;
    seen.current = profileChoice;
    if (!sameChoice(lastSent.current, profileChoice)) setAdopted(profileChoice);
  }, [lastSent, pending, profileChoice]);
  return useMemo(
    () => initialValuesOf(adopted) ?? (readyProvider ? { provider: readyProvider } : undefined),
    [adopted, readyProvider],
  );
}
