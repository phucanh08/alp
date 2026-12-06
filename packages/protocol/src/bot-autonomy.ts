import { z } from "zod";

/** The single Bot today. A future multi-Bot setup keys grants by another id. */
export const DEFAULT_BOT_ID = "default";

/** Alp tools a grant lets the Bot run without a prompt. Nothing else is ever in a grant. */
export const BOT_AUTONOMY_ALLOWED_ACTIONS = [
  "create_workspace",
  "create_agent",
  "send_agent_prompt",
  "respond_to_permission",
] as const;

/** Stated to the user in the confirm dialog; the daemon enforces them where it can classify. */
export const BOT_AUTONOMY_EXCLUDED_ACTIONS = ["push", "deploy", "delete", "spend"] as const;

export const BotAutonomyGrantSchema = z.object({
  id: z.string(),
  botId: z.string(),
  /** Host the project directory lives on (`server_info.serverId` of that host). */
  serverId: z.string(),
  directory: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  createdBy: z.string(),
});
export type BotAutonomyGrant = z.infer<typeof BotAutonomyGrantSchema>;
