import { useLocalSearchParams } from "expo-router";
import { DEFAULT_BOT_ID } from "@/bot/bot-agent";
import { BotScreen } from "@/screens/bot-screen";

// No HostRouteBootstrapBoundary: the Bot is workspace-free and opens with no host at all.
// `/bot` is the first Bot; `/bot?id=<id>` is any other.
export default function BotRoute() {
  const { id } = useLocalSearchParams<{ id?: string | string[] }>();
  const raw = (Array.isArray(id) ? id[0] : id)?.trim();
  return <BotScreen botId={raw ? raw : DEFAULT_BOT_ID} />;
}
