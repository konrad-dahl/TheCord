import { z } from "zod";

/**
 * The body of PUT /api/servers/[id]/notifications: the channel the setting is for (null or left out for the server's
 * default) and the level, or null to clear it (a channel then follows the server again).
 */
export const setNotificationSchema = z.object({
  channelId: z.string().min(1, "channelId must be a channel id").max(100, "channelId must be a channel id").nullish(),
  level: z.enum(["ALL", "MENTIONS", "MUTED"], { error: "level must be ALL, MENTIONS or MUTED" }).nullable(),
});

export type SetNotificationInput = z.infer<typeof setNotificationSchema>;

/** The body of POST /api/me/notification-import: the server ids the old browser-only list had muted. */
export const importMutedSchema = z.object({
  mutedServers: z.array(z.string().min(1).max(100)).max(500),
});
