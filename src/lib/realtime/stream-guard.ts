import { closeStream, closeStreams, listStreams, registerStream, type OpenStream, type StreamMeta } from "@/lib/limits";
import { clerkApi, isClerkUserId, type ClerkUserState } from "@/lib/clerk-api";
import { markSessionEnded } from "@/lib/chat-session";

/**
 * The live streams of a person end when the person's right to them does. A stream is one long response, so it was
 * authorised once, when it opened, and without this it would run on after the session ended, after the account was deleted at
 * Clerk, after the person was banned there, and after they were removed from the server.
 *
 * Two things close a stream, each for every kind of stream held in the list in lib/limits.ts (a server's and the person's
 * own, each registered through `registerGuardedStream`). A ban, a removal and a time-out also take the person out of a voice
 * room (`dropVoice` in lib/voice-db.ts):
 *
 *  - **The person's standing changes in this process.** A ban, a kick, leaving a server and deleting the account call
 *    `endStreams` in the same request, so the person's streams to that server (or all of them) are closed before the answer
 *    is sent.
 *  - **Clerk says so.** Clerk's webhooks would say it at once, but a webhook endpoint is a setting on the Clerk instance all
 *    the projects share and none is changed for this, and nothing else tells the app that a session ended in another
 *    browser. So the app asks. Every `RECHECK_MS` it asks Clerk's Backend API about each Clerk session that holds a stream
 *    (one question about the session and one about the user, however many streams the session holds): a session that is no
 *    longer active closes that session's streams, a user who is gone or banned closes all of theirs, and a stream that Clerk
 *    cannot answer for is left open and asked again, never closed on a doubt. One timer for the whole process does this; it
 *    runs only while a stream is open. A session found over is also marked ended for the chat host's own check
 *    (lib/chat-session.ts), which would otherwise let the browser's reconnection in on an "active" it remembers.
 *
 * A stream also ends at `MAX_STREAM_AGE_MS`, whatever Clerk says: the browser reconnects at once, and the reconnection goes
 * through the sign-in again, which is the fresh check.
 */

/** How often Clerk is asked about a session that holds a stream. With the tick below a closure comes within a minute. */
export const RECHECK_MS = 45_000;
/** How often the guard looks at what is due. */
export const TICK_MS = 10_000;
/** The oldest a stream may get: at this age it is closed and the browser reconnects through a fresh check. */
export const MAX_STREAM_AGE_MS = 12 * 60 * 60 * 1000;

/** What the guard does besides closing; replaceable so a test sees it and so a consumer can listen. */
export interface GuardHooks {
  /** A session that held streams is over. Called once per session, with the browser it was opened in. */
  sessionEnded?: (stream: OpenStream) => void | Promise<void>;
  /** A Clerk user was read for a person who holds streams; the sign-in methods are compared with what was seen last. */
  userRead?: (personId: string, clerk: ClerkUserState, stream?: OpenStream) => void | Promise<void>;
}

let hooks: GuardHooks | undefined;

/** Replaces the hooks (a test's); with no argument the app's own come back. */
export function setGuardHooks(next?: GuardHooks): void {
  hooks = next;
}

async function defaultSessionEnded(stream: OpenStream): Promise<void> {
  const { recordSecurityEvent } = await import("@/lib/security-events");
  await recordSecurityEvent(stream.personId, "SESSION_ENDED", { browserHash: stream.browserHash ?? null });
}

async function defaultUserRead(personId: string, clerk: ClerkUserState, stream?: OpenStream): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const { recordSecurityChanges } = await import("@/lib/session-sync");
  const row = await prisma.user.findUnique({ where: { id: personId }, select: { id: true, securityState: true } });
  if (row) await recordSecurityChanges(row, clerk, { device: stream?.device ?? null, place: stream?.place ?? null });
}

const globalForGuard = globalThis as unknown as {
  thecordGuardTimer?: ReturnType<typeof setInterval>;
  thecordGuardChecked?: Map<string, number>;
  thecordGuardRunning?: boolean;
};
/** When each (Clerk user, session) was last asked about, in milliseconds. */
const lastAsked: Map<string, number> = (globalForGuard.thecordGuardChecked ??= new Map());

const keyOf = (stream: OpenStream) => `${stream.clerkId}\n${stream.sessionId ?? ""}`;

/**
 * Registers a stream the way every stream is registered (see registerStream in lib/limits.ts) and sees to it that the guard
 * is running. `meta.clerkId` and `meta.sessionId` are what the guard asks Clerk about; without a `clerkId` only the maximum
 * age and `endStreams` apply. Returns the call that forgets the stream.
 */
export function registerGuardedStream(personId: string, serverId: string | null, close: () => void, meta: StreamMeta = {}): () => void {
  const forget = registerStream(personId, serverId, close, meta);
  startGuard();
  return forget;
}

/**
 * Ends the streams of a person now, in the request that changed their standing: those to one server (`serverId`; a ban, a
 * removal, leaving), or all of them (`serverId` omitted; the account deleted). Returns how many were closed.
 */
export function endStreams(personId: string, scope: { serverId?: string } = {}): number {
  return closeStreams(personId, scope);
}

function startGuard(): void {
  if (globalForGuard.thecordGuardTimer) return;
  const timer = setInterval(() => void sweepStreams(), TICK_MS);
  timer.unref?.();
  globalForGuard.thecordGuardTimer = timer;
}

function stopGuard(): void {
  if (globalForGuard.thecordGuardTimer) clearInterval(globalForGuard.thecordGuardTimer);
  globalForGuard.thecordGuardTimer = undefined;
}

/** Stops the timer and forgets what was asked: for tests. */
export function resetStreamGuard(): void {
  stopGuard();
  lastAsked.clear();
  globalForGuard.thecordGuardRunning = false;
  hooks = undefined;
}

/**
 * One look at every open stream: the old ones are closed, and each Clerk session whose last question is `RECHECK_MS` old is
 * asked about. Exported for the timer and for the tests, which pass the time. Two overlapping calls do not both run.
 */
export async function sweepStreams(now: number = Date.now()): Promise<void> {
  if (globalForGuard.thecordGuardRunning) return;
  globalForGuard.thecordGuardRunning = true;
  try {
    for (const stream of listStreams()) {
      if (now - stream.openedAt >= MAX_STREAM_AGE_MS) closeStream(stream);
    }

    const open = listStreams();
    if (open.length === 0) {
      lastAsked.clear();
      stopGuard();
      return;
    }

    // One question per Clerk session, however many streams it holds
    const due = new Map<string, OpenStream>();
    const live = new Set<string>();
    for (const stream of open) {
      if (!stream.clerkId || !isClerkUserId(stream.clerkId)) continue;
      const key = keyOf(stream);
      live.add(key);
      if (!lastAsked.has(key)) lastAsked.set(key, stream.openedAt);
      if (now - (lastAsked.get(key) as number) >= RECHECK_MS && !due.has(key)) due.set(key, stream);
    }
    for (const key of lastAsked.keys()) if (!live.has(key)) lastAsked.delete(key);

    await Promise.all([...due.entries()].map(([key, stream]) => ask(key, stream, now)));
  } finally {
    globalForGuard.thecordGuardRunning = false;
  }
}

/** Asks Clerk about one session and its user, and closes what the answer says to close. */
async function ask(key: string, stream: OpenStream, now: number): Promise<void> {
  const clerkId = stream.clerkId as string;
  const api = clerkApi();
  const [user, session] = await Promise.all([
    api.getUser(clerkId).catch((): { status: "unavailable" } => ({ status: "unavailable" })),
    stream.sessionId ? api.getSession(stream.sessionId).catch((): { status: "unavailable" } => ({ status: "unavailable" })) : Promise.resolve(null),
  ]);
  // Only an answer is a check: a Clerk that could not be reached is asked again at the next tick
  if (user.status !== "unavailable" && (session === null || session.status !== "unavailable")) lastAsked.set(key, now);

  // Every stream of every session that belongs to this Clerk user
  const mine = () => listStreams().filter((s) => s.clerkId === clerkId);
  if (user.status === "gone" || (user.status === "found" && user.user.banned)) {
    // The person is not allowed here at all: all their streams go, and every session of theirs that held one is over
    const sessions = new Map(mine().map((s) => [s.sessionId ?? "", s]));
    for (const id of sessions.keys()) if (id) markSessionEnded(id, now);
    for (const s of mine()) closeStream(s);
    for (const ended of sessions.values()) await runHook("sessionEnded", ended);
    return;
  }
  if (session?.status === "ended") {
    markSessionEnded(stream.sessionId as string, now);
    const affected = mine().filter((s) => s.sessionId === stream.sessionId);
    for (const s of affected) closeStream(s);
    await runHook("sessionEnded", stream);
  }
  if (user.status === "found") await runHook("userRead", stream.personId, user.user, stream);
}

async function runHook(name: "sessionEnded", stream: OpenStream): Promise<void>;
async function runHook(name: "userRead", personId: string, clerk: ClerkUserState, stream: OpenStream): Promise<void>;
async function runHook(name: "sessionEnded" | "userRead", a: OpenStream | string, b?: ClerkUserState, c?: OpenStream): Promise<void> {
  try {
    if (name === "sessionEnded") await (hooks?.sessionEnded ?? defaultSessionEnded)(a as OpenStream);
    else await (hooks?.userRead ?? defaultUserRead)(a as string, b as ClerkUserState, c);
  } catch (error) {
    console.error(`stream guard hook ${name} failed:`, error);
  }
}
