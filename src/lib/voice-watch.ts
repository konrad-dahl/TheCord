import { prisma } from "./prisma";
import { takeOutOfVoice } from "./voice-db";
import { readVoiceConfig } from "./voice/config";
import { JOIN_TOKEN_TTL_SECONDS, peopleIn } from "./voice/livekit";

/**
 * Takes people off the list of a call they are no longer in when nobody says that they left. The media server's webhook does it
 * when a connection ends (POST /api/voice/webhook), but a media server that is killed, or an app that is down when the webhook
 * comes, leaves the row standing. So the app itself compares the rows with who is connected.
 */

/** How often it looks. */
export const VOICE_LOOK_MS = 10_000;

/**
 * How many looks in a row have to miss a person before their row goes. From the first of them to the last is ten seconds more than
 * a join token lives, so a person who was let in and has not connected yet can no longer do so with that token. It is also the time
 * a client has to come back after the media server answers again: it waits 20 seconds at most between two tries (useVoice).
 */
export const LOOKS_MISSED = (JOIN_TOKEN_TTL_SECONDS * 1000) / VOICE_LOOK_MS + 2;

/**
 * How many looks in a row have missed each row, by the row's exact state: a join, a new token for the same room and a move each
 * write a new joinedAt, and the count starts again. It is this process's memory alone: after a start everybody gets the whole time.
 * Looks are counted and not seconds, so a machine that stood still for a minute has not used up anybody's time.
 */
let missed = new Map<string, number>();

/** One look. A room that could not be asked about starts its counts again, so a media server that was away removes nobody when it is back. */
export async function takeOutTheGone(): Promise<void> {
  const before = missed;
  const now = new Map<string, number>();
  missed = now;
  const config = readVoiceConfig();
  if (!config) return;

  // The rows first and the rooms after, so that whoever joins in between is not in question
  const rows = await prisma.voiceParticipant.findMany({
    select: { id: true, userId: true, channelId: true, joinedAt: true, channel: { select: { serverId: true } } },
  });
  const rooms = [...new Set(rows.map((row) => row.channelId))];
  const looks = await Promise.allSettled(
    rooms.map(async (room) => {
      const people = await peopleIn(config, room);
      for (const row of rows) {
        if (row.channelId !== room || people.has(row.userId)) continue;
        const key = `${row.id} ${room} ${row.joinedAt.getTime()}`;
        const count = (before.get(key) ?? 0) + 1;
        now.set(key, count);
        if (count >= LOOKS_MISSED) await takeOutOfVoice(config, row);
      }
    }),
  );
  const failures = looks.flatMap((look) => (look.status === "rejected" ? [look.reason] : []));
  if (failures.length > 0) throw new AggregateError(failures, `The look at ${failures.length} of ${rooms.length} voice rooms failed`);
}

/** Started once per process by src/instrumentation.ts. It does not keep the process alive, and two looks never overlap. */
export function startVoiceWatch(): void {
  const globalState = globalThis as unknown as { thecordVoiceWatch?: ReturnType<typeof setInterval> };
  if (globalState.thecordVoiceWatch) return;
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    try {
      await takeOutTheGone();
    } catch (error) {
      console.error("Looking for people who are no longer in their call failed, and is tried again:", error);
    } finally {
      looking = false;
    }
  };
  globalState.thecordVoiceWatch = setInterval(() => void look(), VOICE_LOOK_MS);
  globalState.thecordVoiceWatch.unref?.();
}
