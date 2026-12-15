import { withStorableParams } from "@/lib/path-params";
import { NextRequest, NextResponse } from "next/server";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { readableChannelIds } from "@/lib/channel-access";
import { listVoice } from "@/lib/voice-db";
import { readVoiceConfig } from "@/lib/voice/config";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/servers/[id]/voice
 * Who is in each voice channel of the server (requires membership), in the order they came in, and whether voice is set
 * up on this installation at all. A client reads it on every (re)connect of the stream and applies the voice events
 * on top, so the picture is right however long it was away.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(req.headers);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId } = await context.params;

    const member = await getServerMember(user.id, serverId);
    if (!member) {
      return NextResponse.json({ error: "You are not a member of this server" }, { status: 403 });
    }

    // A private voice channel is not in the list of a person who may not read it, and neither is anyone in it
    const readable = new Set(await readableChannelIds(user.id, serverId));
    const participants = (await listVoice(serverId)).filter((participant) => readable.has(participant.channelId));
    return NextResponse.json({ available: readVoiceConfig() !== null, participants });
  } catch (error) {
    console.error("GET /api/servers/[id]/voice error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
