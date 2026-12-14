import { z } from "zod";
import { attachmentIdsSchema, hasContentOrFiles } from "./attachment";

/**
 * Validation schema for creating a message. The text may be empty when the message carries files; it may not be both.
 */
export const createMessageSchema = z
  .object({
    clientId: z.string().uuid("Invalid client ID format"),
    content: z.string().trim().max(2000, "Message cannot exceed 2000 characters"),
    sentAt: z.string().datetime("Invalid timestamp format"),
    sequence: z.number().int().min(1, "Sequence must be >= 1"),
    // The message this one answers; the route checks that it sits in the same channel
    replyToId: z.string().min(1).max(64).nullish(),
    // The files it carries, uploaded earlier; the route checks they are the sender's and belong to this channel
    attachmentIds: attachmentIdsSchema,
  })
  .refine(hasContentOrFiles, { message: "Message cannot be empty", path: ["content"] });

export type CreateMessageInput = z.infer<typeof createMessageSchema>;
