import { z } from "zod";
import { attachmentIdsSchema, hasContentOrFiles } from "./attachment";
import { cleanMessageText } from "./plain-text";

/** The largest sequence the database column (a 32-bit integer) holds. */
export const SEQUENCE_MAX = 2_147_483_647;

/** The sequence a client numbers its messages with: a whole number the database can store. */
export const sequenceSchema = z
  .number()
  .int()
  .min(1, "Sequence must be >= 1")
  .max(SEQUENCE_MAX, `Sequence must be ${SEQUENCE_MAX} or less`);

/** The text of a message as it is stored: cleaned, up to 2000 characters. It may be empty; whether that is allowed depends on the files. */
export const messageTextSchema = z
  .string()
  .transform(cleanMessageText)
  .pipe(z.string().max(2000, "Message cannot exceed 2000 characters"));

/** The text of an edit: it has to show something, an edit cannot blank a message. */
export const editedTextSchema = messageTextSchema.pipe(z.string().min(1, "Message cannot be empty"));

/**
 * Validation schema for creating a message. The text may be empty when the message carries files; it may not be both.
 * The body may still carry a `sentAt` from an older client: it is not read (the object drops unknown keys) and the
 * route stores the server's time instead.
 */
export const createMessageSchema = z
  .object({
    clientId: z.string().uuid("Invalid client ID format"),
    content: messageTextSchema,
    sequence: sequenceSchema,
    // The message this one answers; the route checks that it sits in the same channel
    replyToId: z.string().min(1).max(64).nullish(),
    // The files it carries, uploaded earlier; the route checks they are the sender's and belong to this channel
    attachmentIds: attachmentIdsSchema,
  })
  .refine(hasContentOrFiles, { message: "Message cannot be empty", path: ["content"] });

/** The body of PATCH .../messages/[messageId]: the new text. */
export const editMessageSchema = z.object({ content: editedTextSchema });

export type CreateMessageInput = z.infer<typeof createMessageSchema>;
