import { z } from "zod";

/** The body of POST /api/servers/[id]/channels/[channelId]/read: the message the person has read up to. */
export const readChannelSchema = z.object({
  upTo: z.string().min(1, "upTo must be a message id").max(100, "upTo must be a message id"),
});

export type ReadChannelInput = z.infer<typeof readChannelSchema>;
