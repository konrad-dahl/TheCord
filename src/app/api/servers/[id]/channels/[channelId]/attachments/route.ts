import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember, canPost } from "@/lib/rbac";
import { findReadableChannel } from "@/lib/channel-access";
import { timeoutRefusal } from "@/lib/moderation-db";
import { frozenRefusal } from "@/lib/legacy-cutover";
import { receiveUpload } from "@/lib/upload-route";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { guardMutation } from "@/lib/same-origin";
import { privateChannelRefusal, privateChannelsBlocked } from "@/lib/e2ee-server/private-channels";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";

interface RouteContext {
  params: Promise<{ id: string; channelId: string }>;
}

/**
 * POST /api/servers/[id]/channels/[channelId]/attachments?name=<file name>
 * Upload one file for a message in this channel. The body is the file's bytes (see receiveUpload); the answer is
 * `{ attachment }`, and its id goes in `attachmentIds` of the message that carries it. The rules for writing in the
 * channel are the rules for a message: a member who may post (a guest of a restricted server may not). With `E2EE_ENABLED=true` the
 * body is ciphertext made in the browser, padded to one of the size buckets (400 for any other size): the server stores it as it comes,
 * keeps a fixed name and the type `application/octet-stream`, counts the ciphertext against the person's budget, and never reads a
 * type from it. The name, the type and the key of the file are inside the encrypted message; the uploader says when that message was
 * stored (`POST /api/attachments/[id]/sent`), and from then on the channel's readers can fetch the ciphertext.
 * A server its owner has switched to end-to-end encryption takes this ciphertext like any other. With `E2EE_ENABLED` unset such a
 * server takes no file (409 `legacy_frozen`), since the body would be a readable one.
 * For now a private channel takes no file while the encryption is on (409, lib/e2ee-server/private-channels.ts).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList, { outsideProxy: true });
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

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

    // A server that is switched to end-to-end encryption keeps its plaintext history read-only. With the encryption on, what
    // this route takes is ciphertext for an encrypted message, so it is open; with it off the body would be a plaintext file.
    if (!e2eeEnabled()) {
      const frozen = await frozenRefusal(serverId);
      if (frozen) return frozen;
    }

    // The channel has to be one of this server's, and one this person reads
    const channel = await findReadableChannel(user.id, serverId, channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    if (channel.isPrivate && privateChannelsBlocked()) return privateChannelRefusal(PRIVATE_CHANNEL_CLOSED);

    // With the switch on a file is ciphertext, in every channel: a plaintext file would be the one readable thing left in an encrypted channel
    return await receiveUpload(req, user.id, e2eeEnabled() ? { channelId, e2ee: true } : { channelId });
  } catch (error) {
    console.error("POST /api/servers/[id]/channels/[channelId]/attachments error:", error);
    return NextResponse.json({ error: "Failed to upload the file" }, { status: 500 });
  }
}), { upload: true });
