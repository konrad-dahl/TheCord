import { z } from "zod";

/** The body of POST /api/conversations: the person to talk to. */
export const openConversationSchema = z.object({
  userId: z.string().min(1, "userId must be a user id").max(100, "userId must be a user id"),
});
