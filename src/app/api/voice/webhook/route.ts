import { channelAudience } from "@/lib/channel-access";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { publish } from "@/lib/realtime/bus";
import { readVoiceConfig } from "@/lib/voice/config";
import { connectionOf, readWebhook, removeParticipant } from "@/lib/voice/livekit";

/**
 * The media server's own report of what happened in a room. This is the safety net under the leave route: a phone that
 * loses its network, a tab that is killed, a battery that dies end a connection without the browser saying so, and the
 * media server notices. Three events are read:
 * - participant_left: the person is taken out of the room, unless they stand in it by another connection (below).
 * - track_published: whoever publishes a track that is not encrypted with GCM is removed from the room.
 * - participant_joined: whoever connects without being on the list of the room, or with a token that names no device, is
 *   removed, since they would hear a call that does not show them, or were let in before calls were encrypted.
 * What the media server could not be asked answers 500, so it sends the event again. Every other event is acknowledged and
 * ignored.
 *
 * POST /api/voice/webhook
 * Not for a person: the call is signed with the API secret (an Authorization header that is a JWT carrying the digest
 * of the body), and a call that is not signed with our key, or whose body was changed, answers 401. The media server
 * has to be told this address (its `webhook` setting) for the safety net to work.
 *
 * A connection that ended removes the person from the room only when it is the connection their row stands for. It is not when
 * the same person's next connection took its place (the media server says so, or has that one in the room now; both can come
 * from one token), and not when it began before the token of the current one was made (the row's joinedAt).
 */
export async function POST(request: NextRequest) {
  try {
    const config = readVoiceConfig();
    if (!config) {
      return NextResponse.json({ error: "Voice is not available" }, { status: 503 });
    }

    const body = await request.text();
    const event = readWebhook(config, request.headers.get("authorization"), body);
    if (!event) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { room, identity } = event;
    if (!room || !identity) return NextResponse.json({ ok: true });

    if (event.event === "track_published" && event.trackEncryption !== "GCM") {
      await removeParticipant(config, room, identity);
      return NextResponse.json({ ok: true });
    }

    if (event.event === "participant_joined") {
      // The row is written before the token is given out, so a person who joined has one
      const listed = event.deviceId && (await prisma.voiceParticipant.findFirst({ where: { userId: identity, channelId: room }, select: { id: true } }));
      if (!listed) await removeParticipant(config, room, identity);
      return NextResponse.json({ ok: true });
    }

    if (event.event !== "participant_left" || event.replaced) {
      return NextResponse.json({ ok: true });
    }

    const row = await prisma.voiceParticipant.findFirst({
      where: { userId: identity, channelId: room },
      select: { id: true, joinedAt: true, channel: { select: { serverId: true } } },
    });
    if (!row) return NextResponse.json({ ok: true });

    // The connection that ended began before the token of the one the row stands for: an old one, replaced since
    if (event.joinedAtMs !== null && event.joinedAtMs < row.joinedAt.getTime() - JOINED_AT_SLACK_MS) {
      return NextResponse.json({ ok: true });
    }

    const connectedAgain = async () => {
      const now = await connectionOf(config, room, identity);
      return now !== null && now.connection !== event.connection;
    };
    if (await connectedAgain()) return NextResponse.json({ ok: true });

    // By id and by joinedAt: a join that landed in between made a new row state, which stays
    const removed = await prisma.voiceParticipant.deleteMany({ where: { id: row.id, joinedAt: row.joinedAt } });
    if (removed.count > 0) {
      publish(row.channel.serverId, { type: "voice.left", channelId: room, userId: identity, audience: await channelAudience(room) });
      // Whoever connected between the question and the delete is not on the list any more, and must not be in the call either
      if (await connectedAgain()) await removeParticipant(config, room, identity);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("POST /api/voice/webhook error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * The media server writes the start of a connection in whole seconds in older versions, so a connection that began in the
 * same second as the row's token is not taken for an older one.
 */
const JOINED_AT_SLACK_MS = 1000;
