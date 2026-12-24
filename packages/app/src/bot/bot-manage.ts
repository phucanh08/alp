import type { BotProfile } from "@alp/protocol/bots";
import { useBotListStore } from "@/stores/bot-list-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { DEFAULT_BOT_ID } from "./bot-agent";
import type { BotFormSubmission } from "./bot-form-model";

/** The slice of the daemon client that changes Bot profiles. */
export interface BotManageClient {
  createBot(options: {
    name: string;
    icon?: string | null;
    specialty?: string;
    provider?: string | null;
    model?: string | null;
    projects?: string[];
  }): Promise<BotProfile>;
  updateBot(options: {
    id: string;
    name?: string;
    icon?: string | null;
    specialty?: string;
    provider?: string | null;
    model?: string | null;
    projects?: string[];
  }): Promise<BotProfile>;
  deleteBot(id: string): Promise<void>;
}

/** The first Bot's name and icon are also cached in this app profile; keep it in step with the host. */
function followDefaultIdentity(bot: BotProfile, iconSet: boolean): void {
  const store = useBotProfileStore.getState();
  store.applyHostProfile({
    name: bot.name,
    icon: bot.icon,
    iconDecided: store.iconDecided || iconSet,
  });
}

/**
 * Sends one form to the host it was opened for and puts the daemon's answer in the list, so the
 * sidebar shows it before the next read. The request carries its own Bot id; nothing here reads
 * which Bot is open, so a save that lands late still lands on the Bot it was made for.
 */
export async function submitBotForm(input: {
  client: BotManageClient;
  serverId: string;
  submission: BotFormSubmission;
}): Promise<BotProfile> {
  const { submission, serverId } = input;
  const bot =
    submission.kind === "create"
      ? await input.client.createBot(submission.request)
      : await input.client.updateBot(submission.request);
  useBotListStore.getState().upsertBot(serverId, bot);
  if (submission.kind === "create") {
    // The host that holds the Bots is where the sidebar looks first, even before any chat.
    useBotProfileStore.getState().setBotHost(serverId);
  } else if (bot.id === DEFAULT_BOT_ID) {
    followDefaultIdentity(bot, submission.request.icon !== undefined);
  }
  return bot;
}

/** Removes a Bot on its host and drops it from the list. Its memory and folder stay on the machine. */
export async function removeBotProfile(input: {
  client: BotManageClient;
  serverId: string;
  botId: string;
}): Promise<void> {
  await input.client.deleteBot(input.botId);
  useBotListStore.getState().removeBot(input.serverId, input.botId);
}
