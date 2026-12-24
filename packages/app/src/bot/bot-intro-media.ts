import type { ComposerAttachment } from "@/attachments/types";
import { prepareImageAttachmentsForSend } from "@/attachments/service";
import {
  resolveComposerAttachmentSubmitFormat,
  splitComposerAttachmentsForSubmit,
} from "@/composer/attachments/submit";
import type { BotStartMedia } from "./start-bot-agent";

type ImageSendClient = Parameters<typeof prepareImageAttachmentsForSend>[0]["client"];

/**
 * What the first message carries besides its words, in the form the create (or, when the daemon
 * opened the agent first, the send) takes. The same split the chat's own first message goes through.
 */
export async function buildBotMedia(
  client: ImageSendClient,
  attachments: readonly ComposerAttachment[],
  supportsForgeAttachments: boolean,
): Promise<BotStartMedia> {
  if (attachments.length === 0) return {};
  const wire = splitComposerAttachmentsForSubmit([...attachments], {
    format: resolveComposerAttachmentSubmitFormat({ supportsForgeAttachments }),
  });
  const prepared = await prepareImageAttachmentsForSend({ client, images: wire.images });
  const merged = [...wire.attachments, ...(prepared.attachments ?? [])];
  return {
    ...(prepared.images ? { images: prepared.images } : {}),
    ...(merged.length > 0 ? { attachments: merged as BotStartMedia["attachments"] } : {}),
  };
}
