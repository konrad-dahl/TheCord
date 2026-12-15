/**
 * Who is speaking right now, and how often a person may say so. A browser tells the server when its person starts and
 * stops speaking (the media client measures it), and the server passes that on to the server's members as
 * voice.speaking. The state is held in this process, like the bus and typing; nothing is stored, and a person who
 * leaves, is muted or disconnects stops speaking at once.
 */

/** The least time between two "started speaking" signals from one person; a "stopped" signal is never held back. */
export const SPEAKING_INTERVAL_MS = 250;

interface Slot {
  speaking: boolean;
  /** When the last accepted "started speaking" arrived. */
  startedAt: number;
}

// Held on globalThis like the bus, so every route bundle sees the same people.
const globalForSpeaking = globalThis as unknown as { thecordSpeaking?: Map<string, Slot> };
const speakingNow: Map<string, Slot> = (globalForSpeaking.thecordSpeaking ??= new Map());

export type SpeakingChange = "changed" | "same" | "limited";

/**
 * Record what one person says about themselves. "changed" means the state is new and goes out on the stream; "same" is
 * a repeat of what is already known; "limited" is a start that came too soon after the last one.
 */
export function noteSpeaking(userId: string, speaking: boolean, now: number = Date.now()): SpeakingChange {
  const slot = speakingNow.get(userId);
  if (!speaking) {
    if (!slot?.speaking) return "same";
    // The slot stays, with its time, so a start right after this stop is still held to the interval.
    slot.speaking = false;
    return "changed";
  }
  if (slot?.speaking) return "same";
  if (slot && now - slot.startedAt < SPEAKING_INTERVAL_MS) return "limited";
  speakingNow.set(userId, { speaking: true, startedAt: now });
  return "changed";
}

/** Forget a person (they left, or their microphone closed). True when they were marked as speaking. */
export function clearSpeaking(userId: string): boolean {
  const was = speakingNow.get(userId)?.speaking === true;
  speakingNow.delete(userId);
  return was;
}

/** Forget everyone: for tests. */
export function resetSpeaking(): void {
  speakingNow.clear();
}
