import { prisma } from "./prisma";
import { listStreams } from "./limits";
import { endStreams } from "./realtime/stream-guard";
import { suspendedWhere } from "./suspension";
import { dropVoice } from "./voice-db";
import { readVoiceConfig } from "./voice/config";
import { removeParticipant } from "./voice/livekit";

/**
 * Ends what a person had open when their account was suspended (src/lib/suspension.ts). A stream and a call are authorised
 * once, when they open, and the suspension is written by a script in another process, so nothing tells this one: it looks.
 * Every request the person makes meanwhile is refused by itself, and so is the reconnection that follows.
 */

/** How often it looks. A suspension ends the person's streams and their call within this time and a moment. */
export const WATCH_MS = 20_000;

/** One look: closes the streams of everyone who is suspended now and takes them out of their call. */
export async function endSuspendedConnections(now: Date = new Date()): Promise<void> {
  const streaming = [...new Set(listStreams().map((stream) => stream.personId))];
  const people = await prisma.user.findMany({
    where: { AND: [suspendedWhere(now), { OR: [{ id: { in: streaming } }, { voice: { isNot: null } }] }] },
    select: { id: true, voice: { select: { channelId: true, channel: { select: { serverId: true } } } } },
  });
  const config = readVoiceConfig();
  for (const person of people) {
    endStreams(person.id);
    if (!person.voice) continue;
    try {
      // The media server first: while it cannot be reached the person keeps their row, and the next look tries again
      if (config) await removeParticipant(config, person.voice.channelId, person.id);
      await dropVoice(person.voice.channel.serverId, [person.id]);
    } catch (error) {
      console.error("Ending the call of a suspended person failed, and is tried again:", error);
    }
  }
}

/** Started once per process by src/instrumentation.ts. It does not keep the process alive, and two looks never overlap. */
export function startSuspensionWatch(): void {
  const globalState = globalThis as unknown as { thecordSuspensionWatch?: ReturnType<typeof setInterval> };
  if (globalState.thecordSuspensionWatch) return;
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    try {
      await endSuspendedConnections();
    } catch (error) {
      console.error("Looking for suspended people who are connected failed:", error);
    } finally {
      looking = false;
    }
  };
  globalState.thecordSuspensionWatch = setInterval(() => void look(), WATCH_MS);
  globalState.thecordSuspensionWatch.unref?.();
}
