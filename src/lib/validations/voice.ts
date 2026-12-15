import { z } from "zod";

/**
 * The body of PATCH /api/servers/[id]/channels/[channelId]/voice: what a person says about themselves in the room they
 * are in. Muting and deafening are kept; speaking is a signal (see lib/voice/speaking.ts). At least one is needed.
 */
export const voiceStateSchema = z
  .object({
    muted: z.boolean("muted must be true or false").optional(),
    deafened: z.boolean("deafened must be true or false").optional(),
    speaking: z.boolean("speaking must be true or false").optional(),
  })
  .refine((data) => data.muted !== undefined || data.deafened !== undefined || data.speaking !== undefined, {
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
