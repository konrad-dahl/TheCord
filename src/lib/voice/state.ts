import type { RealtimeVoiceParticipant, WireEvent } from "@/lib/realtime/bus";

/**
 * The client's picture of who is in which voice channel and who is speaking. The server's list (GET
 * /api/servers/[id]/voice) replaces it whole on every (re)connect and the stream's voice events change it after that.
 * Pure functions, like typing.ts and channel.ts: the same events give the same picture, in whatever order a fetched
 * list and the events arrive, and an event that changes nothing returns the very same object.
 */

/** Somebody in the person's own call started or stopped speaking, as this device hears it (levels.ts). It never comes over the stream. */
export type VoiceHeard = { type: "voice.heard"; channelId: string; userId: string; speaking: boolean };

export interface VoiceState {
  /** Everyone who is in a voice channel in this server, by user id. A person is in one channel at a time, so one entry. */
  participants: Record<string, RealtimeVoiceParticipant>;
  /** The people in the person's own call who are speaking now. */
  speaking: Record<string, true>;
}

export const emptyVoice: VoiceState = { participants: {}, speaking: {} };

/** Whether this person's microphone is open: they have not muted or deafened themselves and no moderator has muted them. */
export function micOpen(person: Pick<RealtimeVoiceParticipant, "muted" | "deafened" | "serverMuted">): boolean {
  return !person.muted && !person.deafened && !person.serverMuted;
}

/** The picture from a fetched list. Whoever is in it keeps their speaking mark, whoever is not loses it. */
export function voiceFromList(list: RealtimeVoiceParticipant[], previous: VoiceState = emptyVoice): VoiceState {
  const participants = Object.fromEntries(list.map((p) => [p.userId, p]));
  const speaking = Object.fromEntries(Object.keys(previous.speaking).filter((id) => participants[id] && micOpen(participants[id])).map((id) => [id, true as const]));
  return { participants, speaking };
}

function sameParticipant(a: RealtimeVoiceParticipant, b: RealtimeVoiceParticipant): boolean {
  return (
    a.userId === b.userId &&
    a.channelId === b.channelId &&
    a.role === b.role &&
    a.muted === b.muted &&
    a.deafened === b.deafened &&
    a.serverMuted === b.serverMuted &&
    a.joinedAt === b.joinedAt
  );
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

/** The picture after one stream event, or after what this device heard. Events that are not about voice return the same object. */
export function applyVoiceEvent(state: VoiceState, event: WireEvent | VoiceHeard): VoiceState {
  switch (event.type) {
    case "voice.joined":
    case "voice.updated": {
      const person = event.participant;
      const known = state.participants[person.userId];
      // Closing the microphone ends the speaking, and so does going to another channel
      const stillSpeaking = state.speaking[person.userId] && micOpen(person) && known?.channelId === person.channelId;
      const speaking = stillSpeaking || !state.speaking[person.userId] ? state.speaking : without(state.speaking, person.userId);
      if (known && sameParticipant(known, person) && speaking === state.speaking) return state;
      return { participants: { ...state.participants, [person.userId]: person }, speaking };
    }

    case "voice.left": {
      const known = state.participants[event.userId];
      // A late "left" for a channel the person has since left for another changes nothing
      if (!known || known.channelId !== event.channelId) return state;
      return { participants: without(state.participants, event.userId), speaking: without(state.speaking, event.userId) };
    }

    case "voice.heard": {
      const known = state.participants[event.userId];
      if (!known || known.channelId !== event.channelId) return state;
      const on = event.speaking && micOpen(known);
      if (on === Boolean(state.speaking[event.userId])) return state;
      return { ...state, speaking: on ? { ...state.speaking, [event.userId]: true } : without(state.speaking, event.userId) };
    }

    case "channel.deleted": {
      const gone = Object.values(state.participants).filter((p) => p.channelId === event.channel.id);
      if (gone.length === 0) return state;
      let next = state;
      for (const p of gone) next = { participants: without(next.participants, p.userId), speaking: without(next.speaking, p.userId) };
      return next;
    }

    case "member.removed": {
      if (!state.participants[event.userId]) return state;
      return { participants: without(state.participants, event.userId), speaking: without(state.speaking, event.userId) };
    }

    default:
      return state;
  }
}

/** The people in one channel, in the order they came in (then by id, so two clients never disagree). */
export function participantsIn(state: VoiceState, channelId: string): RealtimeVoiceParticipant[] {
  return Object.values(state.participants)
    .filter((p) => p.channelId === channelId)
    .sort((a, b) => (a.joinedAt === b.joinedAt ? a.userId.localeCompare(b.userId) : a.joinedAt < b.joinedAt ? -1 : 1));
}
