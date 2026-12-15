import { z } from "zod";
import { CHANNEL_TOPIC_MAX } from "../pictures";
import { plainTextSchema } from "./plain-text";

/** The channel every server starts with, and the one the migration gave the servers that existed before channels. */
export const DEFAULT_CHANNEL_NAME = "general";

export const CHANNEL_NAME_MAX = 32;

/** Lowercase letters (the Swedish å, ä and ö too), digits and dashes. */
const CHANNEL_NAME_PATTERN = /^[a-z0-9åäö-]+$/;

/**
 * A channel name as the Owner typed it, made into a channel name the way Discord does: surrounding space goes, runs
 * of space become one dash, and capitals become lowercase. "Weekend Plans" is "weekend-plans". Accented letters
 * typed as a letter plus a combining mark (a decomposed å) become the single letter first.
 */
export function toChannelName(input: string): string {
  return input.normalize("NFC").trim().toLowerCase().replace(/\s+/g, "-");
}

/**
 * The same rule while the Owner is still typing: the text keeps a trailing space as a trailing dash, so typing
 * "weekend plans" shows "weekend-plans" at every keystroke.
 */
export function typedChannelName(input: string): string {
  return input.normalize("NFC").toLowerCase().replace(/\s/g, "-");
}

/**
 * Channel name validation schema
 * - Spaces become dashes and capitals become lowercase before the checks, so "My Channel" is "my-channel"
 * - 1 to 32 characters of lowercase letters, digits, dashes and å, ä, ö
 */
export const channelNameSchema = z
  .string()
  .transform(toChannelName)
  .pipe(
    z
      .string()
      .min(1, "Channel name cannot be empty")
      .max(CHANNEL_NAME_MAX, "Channel name must be 32 characters or less")
      .regex(CHANNEL_NAME_PATTERN, "Channel name may only use lowercase letters, digits and dashes"),
  );

/** Create Channel validation schema: the name. */
export const createChannelSchema = z.object({
  name: channelNameSchema,
});

/**
 * Update Channel validation schema
 * - name: optional, a valid channel name
 * - position: optional, the place the channel takes in the list, counted from 0 (the list is renumbered around it)
 * - topic: optional plain text of up to 120 characters; an empty one clears it (null)
 * - At least one field must be provided
 */
export const updateChannelSchema = z
  .object({
    name: channelNameSchema.optional(),
    position: z
      .number("Position must be a whole number")
      .int("Position must be a whole number")
      .min(0, "Position must be 0 or more")
      .optional(),
    topic: plainTextSchema(CHANNEL_TOPIC_MAX, "Topic must be 120 characters or less").optional(),
  })
  .refine((data) => data.name !== undefined || data.position !== undefined || data.topic !== undefined, {
    message: "At least one field must be provided",
  });

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
