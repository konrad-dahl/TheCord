import { z } from "zod";
import { uuidSchema } from "@/lib/e2ee-server/schemas";

/**
 * The body of POST /api/servers/[id]/channels/[channelId]/voice: the device the person joins with, and the version of the
 * call encryption it speaks. A join without it is from a client that cannot encrypt a call. `seat` is the
 * join itself, a random id that is new each time the person presses join. `again` is that join coming back by itself: its connection
 * was `dropped`, the media server `removed` it and nobody said why, or a moderator `moved` the person. `since` is the joinedAt of the
 * place it was given, and `muted` and `deafened` what the person had chosen.
 */
export const voiceJoinSchema = z.object({
  deviceId: uuidSchema,
  voiceE2ee: z.literal(1),
  seat: uuidSchema.optional(),
  again: z
    .object({ why: z.enum(["dropped", "removed", "moved"]), since: z.iso.datetime().optional(), muted: z.boolean(), deafened: z.boolean() })
    .optional(),
});

/**
 * The body of PATCH /api/servers/[id]/channels/[channelId]/voice: what a person says about themselves in the room they
 * are in. At least one is needed.
 */
export const voiceStateSchema = z
  .object({
    muted: z.boolean("muted must be true or false").optional(),
    deafened: z.boolean("deafened must be true or false").optional(),
  })
  .refine((data) => data.muted !== undefined || data.deafened !== undefined, {
    message: "At least one field must be provided",
  });

/**
 * The body of PATCH /api/servers/[id]/members/[memberId]/voice: what an owner or a moderator does to another member in
 * voice. `muted` mutes or unmutes them (it holds until lifted); `moveTo` is the id of the voice channel to move them to.
 */
export const voiceModerationSchema = z
  .object({
    muted: z.boolean("muted must be true or false").optional(),
    moveTo: z.string("moveTo must be a channel id").min(1, "moveTo must be a channel id").max(64, "moveTo must be a channel id").optional(),
  })
  .refine((data) => data.muted !== undefined || data.moveTo !== undefined, {
    message: "At least one field must be provided",
  });

export type VoiceStateInput = z.infer<typeof voiceStateSchema>;
export type VoiceModerationInput = z.infer<typeof voiceModerationSchema>;
