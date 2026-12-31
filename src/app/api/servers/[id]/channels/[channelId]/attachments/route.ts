import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember, canPost } from "@/lib/rbac";
import { findReadableChannel } from "@/lib/channel-access";
import { timeoutRefusal } from "@/lib/moderation-db";
import { receiveUpload } from "@/lib/upload-route";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { guardMutation } from "@/lib/same-origin";
import { privateChannelRefusal, privateChannelsBlocked } from "@/lib/e2ee-server/private-channels";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * POST /api/servers/[id]/channels/[channelId]/attachments
 * Upload one encrypted file for a message in this channel. The body is ciphertext made in the browser, padded to one of the size
 * buckets (400 for any other size; see receiveUpload); the answer is `{ attachment: { id, size } }`. The rules for writing in the
 * channel are the rules for a message: a member who may post (a guest of a restricted server may not). The server stores the body
 * as it comes and counts it against the person's budget. The name, the type and the key of the file are inside the encrypted
 * message; the uploader says when that message was stored (`POST /api/attachments/[id]/sent`), and from then on the channel's
 * readers can fetch the ciphertext. 404 while the encryption is off, since the body would be a readable file.
 * For now a private channel takes no file (409, lib/e2ee-server/private-channels.ts).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList, { outsideProxy: true });
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const off = e2eeOff();
    if (off) return off;

    const { id: serverId, channelId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    if (!(await canPost(user.id, serverId))) {
      return NextResponse.json({ error: "You do not have permission to post in this server" }, { status: 403 });
    }

    // A member who is timed out reads and does not write: the answer says when it ends and why
    const timedOut = await timeoutRefusal(user.id, serverId);
    if (timedOut) return timedOut;

    // The channel has to be one of this server's, and one this person reads
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    if (channel.isPrivate && privateChannelsBlocked()) return privateChannelRefusal(PRIVATE_CHANNEL_CLOSED);

    return await receiveUpload(req, user.id, { channelId });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/attachments error:", error);
    return NextResponse.json({ error: "Failed to upload the file" }, { status: 500 });
  }
}), { upload: true });
