import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { registerGuardedStream } from "@/lib/realtime/stream-guard";
import { readSession } from "@/lib/second-factor/session";
import { BROWSER_HEADER, hashBrowserId } from "@/lib/browser-id";
import { browserLabel } from "@/lib/security-events";
import { requestPlace } from "@/lib/security-mail";

// A long-lived response held in this process: it needs Node, and it must never be cached or prerendered.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A comment line now and then keeps proxies and the browser from closing a quiet connection. */
const HEARTBEAT_MS = 25_000;

/**
 * A client that stops reading is closed past this many unread units; the browser reconnects and fetches again. An event is one
 * unit for each `UNREAD_UNIT_BYTES` of it or part of that, so small events are counted by their number and large ones (a stored
 * encrypted message travels in its event) by their bytes: a stream holds about 4 MiB at most.
 */
const MAX_UNREAD_UNITS = 256;
const UNREAD_UNIT_BYTES = 16 * 1024;

/** One server-sent event: the type is the event name, the whole event is the data. */
function frame(event: DirectEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * GET /api/me/stream
 * The caller's own stream, Server-Sent Events. It carries direct-message events (dm.created, dm.updated, dm.deleted) for
 * the conversations the caller is in, the caller's own dm.read, and mention.created when a new message in a server
 * mentions the caller (where it was said, who said it and the text as one plain line); the other participant's reads
 * and every other person's messages and mentions never arrive. Messages are in the public shape, an id and a name for the author and no email
 * address. The stream has no history: a client fetches GET /api/conversations (and the conversation's messages)
 * whenever it (re)connects, then applies these events on top. The per-server stream is a separate route and is not
 * touched by this one. The connection does not count as presence. It ends within a minute of the person's Clerk session ending or
 * their Clerk user being deleted or banned, and at 12 hours (lib/realtime/stream-guard.ts).
 */
export async function GET(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // The session the guard will ask Clerk about, on either host (on the chat host it is the one the chat cookie names). One
    // that ended since the check above gets no stream: with no session the guard could not end it.
    const demo = process.env.NEXT_PUBLIC_AUTH_MODE === "demo";
    const { sessionId } = await readSession(headersList, { demo, demoUserId: user.clerkId });
    if (!sessionId && !demo) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    // What the stream guard asks Clerk about: the session this stream was opened under, and the browser it was opened in
    const browserId = headersList.get(BROWSER_HEADER);
    const meta = { kind: "me", clerkId: user.clerkId, sessionId, browserHash: browserId ? hashBrowserId(browserId) : null,
      device: browserLabel(headersList.get("user-agent")), place: requestPlace(headersList) };

    const encoder = new TextEncoder();
    let finish = () => {};

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let finished = false;
        const heartbeat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);

        const unsubscribe = subscribeUser(user.id, (event) => send(frame(event)));

        // Counted in the person's total of open streams: past the most, their oldest one is closed (see lib/limits.ts)
        const forgetStream = registerGuardedStream(user.id, null, () => finish(), meta);

        finish = () => {
          if (finished) return;
          finished = true;
          clearInterval(heartbeat);
          unsubscribe();
          forgetStream();
          req.signal.removeEventListener("abort", finish);
          try {
            controller.close();
          } catch {
            // Already closed by the client going away.
          }
        };

        const send = (chunk: string) => {
          if (finished) return;
          if (controller.desiredSize !== null && controller.desiredSize < -MAX_UNREAD_UNITS) {
            finish();
            return;
          }
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            finish();
          }
        };

        // `retry` is how long the browser waits before it reconnects by itself. The comment makes the first bytes
        // leave at once, so the client's `open` fires without waiting for the first event.
        send("retry: 3000\n\n: connected\n\n");

        req.signal.addEventListener("abort", finish);
        if (req.signal.aborted) finish();
      },
      cancel() {
        finish();
      },
    }, { highWaterMark: 1, size: (chunk) => Math.ceil(chunk.byteLength / UNREAD_UNIT_BYTES) });

    return new Response(body, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        // The server's reverse proxy buffers a response unless told not to; an event would then wait for the next heartbeat.
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    console.error("GET /api/me/stream error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
