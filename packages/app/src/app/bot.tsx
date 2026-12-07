import { BotScreen } from "@/screens/bot-screen";

// No HostRouteBootstrapBoundary: the Bot is workspace-free and opens with no host at all.
export default function BotRoute() {
  return <BotScreen />;
}
