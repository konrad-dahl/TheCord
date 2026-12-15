import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { readableChannelIds } from "@/lib/channel-access";
import { toServerSettings } from "@/lib/notification-levels";
import { SettingTargetError, setSetting, settingsOfMember } from "@/lib/notification-settings";
import { setNotificationSchema } from "@/lib/validations/notification-settings";
import { publishToUsers } from "@/lib/realtime/direct";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** The caller's settings for the server, left to the channels they read: a row for a channel they cannot read is not shown. */
async function settingsFor(userId: string, memberId: string, serverId: string) {
  const [rows, readable] = await Promise.all([settingsOfMember(memberId), readableChannelIds(userId, serverId)]);
  const visible = new Set(readable);
  return toServerSettings(rows.filter((row) => row.channelId === null || visible.has(row.channelId)));
}

/**
 * GET /api/servers/[id]/notifications
 * The caller's own notification settings for the server (requires membership): `server` is their default for it (null
 * when they never chose one: all messages) and `channels` maps a channel id to the level of a channel that has its own.
 * A channel the caller cannot read is not in it.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id: serverId } = await context.params;
    const member = await getServerMember(user.id, serverId);
    if (!member) return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });

    return NextResponse.json({ settings: await settingsFor(user.id, member.id, serverId) });
  } catch (error) {
    console.error("GET /api/servers/[id]/notifications error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});

/**
 * PUT /api/servers/[id]/notifications { channelId?: string | null, level: "ALL" | "MENTIONS" | "MUTED" | null }
 * Set the caller's own setting for the server (no channelId) or for one channel of it, or clear it with level null
 * (requires membership). A channel the caller cannot read answers 404 "Channel not found", exactly as a channel that does
 * not exist: a setting never grants access and never confirms a private channel. The caller's other open connections
 * hear `notifications.changed` on their own stream, so every device shows the same setting. Answers with the settings.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id: serverId } = await context.params;
    const member = await getServerMember(user.id, serverId);
    if (!member) return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const validation = setNotificationSchema.safeParse(read.data);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    }

    try {
      await setSetting({
        userId: user.id,
        memberId: member.id,
        serverId,
        channelId: validation.data.channelId ?? null,
        level: validation.data.level,
      });
    } catch (error) {
      if (error instanceof SettingTargetError) return NextResponse.json({ error: "Channel not found" }, { status: 404 });
      throw error;
    }

    publishToUsers([user.id], { type: "notifications.changed", serverId });
    return NextResponse.json({ settings: await settingsFor(user.id, member.id, serverId) });
  } catch (error) {
    console.error("PUT /api/servers/[id]/notifications error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
