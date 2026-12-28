import { z } from "zod";
import { CHANNEL_TOPIC_MAX } from "../pictures";
import { plainTextSchema } from "./plain-text";
import { sealedNameSchema } from "../sealed-names";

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

/** The most people one private channel lists. */
export const CHANNEL_MEMBERS_MAX = 500;

/** The people who may read a private channel, as user ids of members of the server; the owner and the moderators need no entry. */
export const channelUserIdsSchema = z
  .array(z.string("A person is named by their id").min(1, "A person is named by their id").max(64, "A person is named by their id"))
  .max(CHANNEL_MEMBERS_MAX, `A channel lists at most ${CHANNEL_MEMBERS_MAX} people`);

/** The two kinds of channel: one holds messages, the other is a room people talk in. */
export const channelKindSchema = z.enum(["TEXT", "VOICE"], { error: "Channel kind must be TEXT or VOICE" });

/**
 * Create Channel validation schema
 * - name: a valid channel name
 * - kind: optional, TEXT (the default) or VOICE
 * - isPrivate: optional, true for a channel only the owner, the moderators and the listed members read
 * - userIds: optional, the members of the server who read it besides the owner and the moderators (only for a private channel)
 */
export const createChannelSchema = z.object({
  name: channelNameSchema,
  kind: channelKindSchema.default("TEXT"),
  isPrivate: z.boolean("isPrivate must be true or false").optional(),
  userIds: channelUserIdsSchema.optional(),
});

/**
 * Create Channel for a server on end-to-end encryption: the name is sealed on the owner's device (`sealedName`), and a plain
 * `name` is refused by the route before this is read, so the server never holds what the channel is called. The device also
 * picks the new channel's `id`: a sealed name opens only for the row it was sealed for, so the id has to be known first.
 */
export const createSealedChannelSchema = z.object({
  id: z.uuid("A sealed channel needs an id"),
  sealedName: sealedNameSchema,
  kind: channelKindSchema.default("TEXT"),
  isPrivate: z.boolean("isPrivate must be true or false").optional(),
  userIds: channelUserIdsSchema.optional(),
});

/**
 * Update Channel validation schema
 * - name: optional, a valid channel name (refused on a server on end-to-end encryption, which takes `sealedName` instead)
 * - position: optional, the place the channel takes in the list, counted from 0 (the list is renumbered around it)
 * - topic: optional plain text of up to 120 characters; an empty one clears it (null)
 * - isPrivate: optional, makes the channel private (true) or public (false)
 * - userIds: optional, the people who read a private channel besides the owner and the moderators; it replaces the list
 * - At least one field must be provided
 */
export const updateChannelSchema = z
  .object({
    name: channelNameSchema.optional(),
    sealedName: sealedNameSchema.optional(),
    position: z
      .number("Position must be a whole number")
      .int("Position must be a whole number")
      .min(0, "Position must be 0 or more")
      .optional(),
    topic: plainTextSchema(CHANNEL_TOPIC_MAX, "Topic must be 120 characters or less").optional(),
    isPrivate: z.boolean("isPrivate must be true or false").optional(),
    userIds: channelUserIdsSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.sealedName !== undefined ||
      data.position !== undefined ||
      data.topic !== undefined ||
      data.isPrivate !== undefined ||
      data.userIds !== undefined,
    { message: "At least one field must be provided" },
  );

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
