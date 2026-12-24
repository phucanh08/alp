import { z } from "zod";

/** Ids the daemon hands out: lowercase letters, digits and dashes, safe as a directory name. */
export const BOT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const BOT_SPECIALTY_MAX_LENGTH = 500;

/**
 * One Bot as the daemon knows it. The name and icon are read from the Bot's own `MEMORY.md`
 * (`bot-identity.ts`); the rest is the daemon's profile. The order of a list is the Bots' order.
 */
export const BotProfileSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  icon: z.string().nullable(),
  specialty: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /**
   * The thinking level of that model the Bot's agents start on. Optional on the wire: a daemon from
   * before it omits it, and omitted means the model's own default.
   */
  thinkingOptionId: z.string().nullable().optional(),
  /** Real paths of the projects the Bot looks after, on this host. */
  projects: z.array(z.string()),
  /** The Bot's working directory; its memory is `.alp/memory` inside it. */
  directory: z.string(),
});
export type BotProfile = z.infer<typeof BotProfileSchema>;
