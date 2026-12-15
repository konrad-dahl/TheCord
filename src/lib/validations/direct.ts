import { z } from "zod";
import { attachmentIdsSchema, hasContentOrFiles } from "./attachment";
import { editedTextSchema, messageTextSchema, sequenceSchema } from "./message";

/** The body of POST /api/conversations: the person to talk to. */
export const openConversationSchema = z.object({
  userId: z.string().min(1, "userId must be a user id").max(100, "userId must be a user id"),
});

/** The body of POST /api/conversations/[id]/messages: the same fields a channel message has, without a reply. */
export const createDirectMessageSchema = z
  .object({
    clientId: z.string().uuid("Invalid client ID format"),
    content: messageTextSchema,
    sentAt: z.string().datetime("Invalid timestamp format"),
    sequence: sequenceSchema,
    attachmentIds: attachmentIdsSchema,
  })
  .refine(hasContentOrFiles, { message: "Message cannot be empty", path: ["content"] });

export const editDirectMessageSchema = z.object({
  content: editedTextSchema,
});

/** The body of POST /api/conversations/[id]/read: the message the person has read up to. */
export const readConversationSchema = z.object({
  upTo: z.string().min(1, "upTo must be a message id").max(100, "upTo must be a message id"),
});
