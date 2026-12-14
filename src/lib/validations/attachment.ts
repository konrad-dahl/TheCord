import { z } from "zod";
import { MAX_FILES_PER_MESSAGE } from "@/lib/attachments";

/**
 * The ids of the files a message carries: files the sender uploaded earlier (POST .../attachments) that are not on a
 * message yet. At most MAX_FILES_PER_MESSAGE of them. The routes check that each one is the sender's own and belongs to
 * the channel or conversation they are writing in.
 */
export const attachmentIdsSchema = z
  .array(z.string().uuid("Invalid attachment ID"))
  .max(MAX_FILES_PER_MESSAGE, `A message holds at most ${MAX_FILES_PER_MESSAGE} files`)
  .optional();

/** A message needs text or at least one file. The text is already trimmed, so a message of spaces and no file is empty. */
export function hasContentOrFiles(message: { content: string; attachmentIds?: readonly string[] }): boolean {
  return message.content.length > 0 || (message.attachmentIds?.length ?? 0) > 0;
}
