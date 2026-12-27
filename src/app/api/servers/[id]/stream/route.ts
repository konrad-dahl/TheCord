import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getServerMember } from "@/lib/rbac";
import { isFor, subscribe, toWire, type RealtimeEvent } from "@/lib/realtime/bus";
import { memberUserIds, presence } from "@/lib/realtime/presence";
import { TAB_ID_PATTERN } from "@/lib/realtime/tab";
import { registerGuardedStream } from "@/lib/realtime/stream-guard";
import { readSession } from "@/lib/second-factor/session";
import { BROWSER_HEADER, hashBrowserId } from "@/lib/browser-id";
import { browserLabel } from "@/lib/security-events";
import { requestPlace } from "@/lib/security-mail";
import { STREAM_SUPERSEDED_FRAME } from "@/lib/realtime/superseded";

// A long-lived response held in this process: it needs Node, and it must never be cached or prerendered.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A comment line now and then keeps proxies and the browser from closing a quiet connection. */
const HEARTBEAT_MS = 25_000;

/**
 * A client that stops reading (a phone that lost its network without closing the socket) would otherwise make the
 * stream queue events in memory until the operating system gives up the connection. Past this many unread chunks
 * the stream is closed; the browser reconnects and fetches the recent page, so nothing is lost.
 */
const MAX_UNREAD_CHUNKS = 256;

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** One server-sent event: the type is the event name, the whole event is the data. */
function frame(event: RealtimeEvent): string {
  const wire = toWire(event);
  return `event: ${wire.type}\ndata: ${JSON.stringify(wire)}\n\n`;
}

/**
 * GET /api/servers/[id]/stream
 * Server-sent events for one server: every message created, edited or deleted (each carries its channelId), every
 * channel created, updated or deleted, and every member removed (requires membership), plus the caller's own
 * channel.read events (a read marker moved by that person on another device); another member's never arrive. There is one stream per
 * server, whatever channel a client shows: the client keeps the messages of its channel and the whole channel list.
 * An event about a private channel (its messages, reactions, typing, and the channel itself) goes only to the owner, the
 * moderators and the members listed on it: each connection is checked against the event's audience before a byte is
 * written, so a person who cannot read a channel never hears that it exists. When a person is taken off the list, or loses
 * the role that read every channel, they are sent channel.deleted for it, and channel.updated when they are let in.
 * It also carries presence.changed (a member went online, idle or offline) and typing (a member is typing in a channel);
 * a new connection first receives one presence.changed for every member of the server, so its list starts true. The
 * connection counts as the caller being online (see lib/realtime/presence.ts) until it closes; the address may carry
 * `?tab=<id>`, the tab it belongs to, which POST /api/presence refers to.
 * A person has at most MAX_STREAMS_PER_SERVER of these open to one server and MAX_STREAMS_TOTAL in all (lib/limits.ts): a new one
 * closes their oldest, after one last `stream.superseded` event that tells that tab not to reconnect by itself.
 * The stream ends when the caller's own membership is removed, within a minute of their Clerk session ending, their Clerk user
 * being deleted or banned (lib/realtime/stream-guard.ts), and at 12 hours, when the browser reconnects through a fresh sign-in check. It carries no history: a client fetches the channels
 * and the recent page of its channel (GET /api/servers/[id]/channels and .../channels/[channelId]/messages)
 * whenever it (re)connects, then applies these events on top.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: serverId } = await context.params;

    // The session the guard will ask Clerk about, on either host (on the chat host it is the one the chat cookie names). One
    // that ended since the check above gets no stream: with no session the guard could not end it.
    const demo = process.env.NEXT_PUBLIC_AUTH_MODE === "demo";
    const { sessionId } = await readSession(headersList, { demo, demoUserId: user.clerkId });
    if (!sessionId && !demo) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    // Subscribe before the membership check, so a kick that lands between the check and the first byte is not
    // missed: it is held here and the stream ends on it as soon as it starts.
    const held: RealtimeEvent[] = [];
    let deliver: ((event: RealtimeEvent) => void) | null = null;
    const unsubscribe = subscribe(serverId, (event) => (deliver ? deliver(event) : held.push(event)));

    let member;
    try {
      member = await getServerMember(user.id, serverId);
    } catch (error) {
      unsubscribe();
      throw error;
    }
    if (!member) {
      unsubscribe();
      return NextResponse.json(
        { error: "You are not a member of this server" },
        { status: 403 }
      );
    }

    let memberIds: string[];
    try {
      memberIds = await memberUserIds(serverId);
    } catch (error) {
      unsubscribe();
      throw error;
    }

    // The connection is the person being here: it is counted before the snapshot is taken, so their own dot is in it.
    const connectionId = crypto.randomUUID();
    const tab = req.nextUrl.searchParams.get("tab");
    presence.connect(user.id, connectionId, tab && TAB_ID_PATTERN.test(tab) ? tab : connectionId);
    const snapshot = presence.snapshot(memberIds);

    // What the stream guard asks Clerk about: the session this stream was opened under, and the browser it was opened in
    const browserId = headersList.get(BROWSER_HEADER);
    const meta = { kind: "server", clerkId: user.clerkId, sessionId, browserHash: browserId ? hashBrowserId(browserId) : null,
      device: browserLabel(headersList.get("user-agent")), place: requestPlace(headersList) };

    const encoder = new TextEncoder();
    let finish = () => {};

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let finished = false;
        const heartbeat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);

        // Counted per person and server and in all: past the most, the person's oldest stream is told it was
        // superseded and closed. That tab stays closed until it is shown again or the person acts, so tabs
        // beyond the limit do not take streams from each other in turn (see lib/limits.ts)
        const forgetStream = registerGuardedStream(user.id, serverId, () => {
          send(STREAM_SUPERSEDED_FRAME);
          finish();
        }, meta);

        finish = () => {
          if (finished) return;
          finished = true;
          clearInterval(heartbeat);
          unsubscribe();
          forgetStream();
          presence.disconnect(user.id, connectionId);
          req.signal.removeEventListener("abort", finish);
          try {
            controller.close();
          } catch {
            // Already closed by the client going away.
          }
        };

        const send = (chunk: string) => {
          if (finished) return;
          if (controller.desiredSize !== null && controller.desiredSize < -MAX_UNREAD_CHUNKS) {
            finish();
            return;
          }
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            finish();
          }
        };

        const handle = (event: RealtimeEvent) => {
          // channel.read is about one person: it goes to that person's connections and to nobody else's.
          if (!isFor(event, user.id)) return;
          send(frame(event));
          // Their own membership ended: they have been told, and they get nothing more.
          if (event.type === "member.removed" && event.userId === user.id) finish();
        };

        // `retry` is how long the browser waits before it reconnects by itself. The comment makes the first bytes
        // leave at once, so the client's `open` fires without waiting for the first event.
        send("retry: 3000\n\n: connected\n\n");
        for (const { userId, state } of snapshot) send(frame({ type: "presence.changed", userId, state }));

        req.signal.addEventListener("abort", finish);

        for (const event of held) handle(event);
        held.length = 0;
        deliver = handle;
        if (req.signal.aborted) finish();
      },
      cancel() {
        finish();
      },
    });

    return new Response(body, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        // The server's reverse proxy buffers a response unless told not to; an event would then wait for the next heartbeat.
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    console.error("GET /api/servers/[id]/stream error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});
