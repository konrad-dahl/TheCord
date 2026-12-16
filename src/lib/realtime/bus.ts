import type { ChannelKind, MemberRole } from "@prisma/client";
import type { AttachmentWire } from "@/lib/attachments";
import type { PublicUser } from "@/lib/public-user";
import type { ReactionGroup } from "@/lib/reactions";
import type { ReplyQuote } from "@/lib/reply";
import type { PresenceState } from "./presence-state";

/**
 * The real-time bus: what a write route publishes after its database write commits, and what the stream route
 * (GET /api/servers/[id]/stream) forwards to every open client of that server.
 *
 * This file is the whole interface. The bus lives in this one process, so it reaches every client connected to
 * this instance and no other. If the app ever runs as more than one instance, publish and subscribe are the only
 * two functions to reimplement (on Postgres LISTEN/NOTIFY, say); no route and no component changes.
 */

/**
 * Who may hear an event about a channel: the user ids of the people who read the channel, or null for a public channel,
 * which every member of the server reads. The route that publishes the event works it out (channelAudience in
 * lib/channel-access.ts) at the moment of the write, and every connection is held to it (see isFor), so an event about a
 * private channel reaches nobody else. It decides the delivery and is left off the wire.
 */
export type Audience = readonly string[] | null;

/** A channel as the clients see it: the shape the channels routes return, with the date as an ISO string. */
export interface RealtimeChannel {
  id: string;
  /** What the channel is called; on a server on end-to-end encryption the channel's id, the real name being `nameSealed`. */
  name: string;
  /** The name sealed on a member's device (base64url), present only for a server on end-to-end encryption; the client opens it. */
  nameSealed?: string;
  /** Whether only the owner, the moderators and the members listed on it read it; the list shows a lock for it. */
  isPrivate: boolean;
  /** Orders the server's list: sorted by it, then by createdAt. A move numbers the list from 0; a delete leaves a gap. */
  position: number;
  /** What the channel is for, plain text of up to 120 characters; null for none. */
  topic: string | null;
  /** TEXT holds messages; VOICE is a room people talk in and holds none. */
  kind: ChannelKind;
  serverId: string;
  createdAt: string;
}

/**
 * A person in a voice channel as the clients see it: who, where, and what they and the moderators have set. The name
 * and the picture are read from the member list the client already has, so the event holds an id and no address.
 */
export interface RealtimeVoiceParticipant {
  userId: string;
  channelId: string;
  /** The id of the person's membership: what the moderation routes (mute, move) are addressed by. */
  memberId: string;
  /** The person's role in the server, which decides whether a moderator may mute or move them (the ladder in moderation.ts). */
  role: MemberRole;
  /** The person turned their own microphone off. */
  muted: boolean;
  /** The person turned the sound off for themselves (which also leaves their microphone off). */
  deafened: boolean;
  /** An owner or a moderator muted the person: their microphone is off and they cannot turn it on. */
  serverMuted: boolean;
  /** When the person's connection began (an ISO string); the list in a channel is in this order. */
  joinedAt: string;
}

/** A message as the clients see it: the shape the messages routes return, with dates as ISO strings. */
export interface RealtimeMessage {
  id: string;
  clientId: string;
  content: string;
  status: "SENT";
  sentAt: string;
  sequence: number;
  serverId: string;
  /** The channel it belongs to. The stream is one per server, so a client keeps the messages of the channel it shows. */
  channelId: string;
  createdAt: string;
  /** The author's membership; null once the account or the membership is gone (the message then reads "Deleted user"). */
  member: {
    id: string;
    role: MemberRole;
    /** The author in the public shape (lib/public-user): an id and the display name, never an email address. */
    user: PublicUser;
  } | null;
  /**
   * The account that wrote it (public shape). A kick or a ban removes the membership above and leaves this, so the name
   * stays on the message; it is null only once the account is deleted ("Deleted user").
   */
  author: PublicUser | null;
  /** The message this one answers; null when it answers none or its original was deleted. */
  replyToId: string | null;
  /** The original was deleted: the quote reads "Original message deleted". */
  replyToDeleted: boolean;
  /** The quote above the message: the original's author (public shape) and the start of its text. */
  replyTo: ReplyQuote | null;
  /** When the author last edited it (an ISO string); null for a message never edited. */
  editedAt: string | null;
  /** When an owner or a moderator pinned it to the channel (an ISO string); null for a message that is not pinned. */
  pinnedAt: string | null;
  /** One group per emoji with the people who reacted, by public shape. */
  reactions: ReactionGroup[];
  /** The files on the message, in the order they were attached. Their bytes are fetched from /api/attachments/[id]. */
  attachments: AttachmentWire[];
}

export type RealtimeEvent =
  /**
   * The events about a channel carry their `audience` (see Audience): the stream delivers each of them only to the
   * connections of the people in it. The field is required, so a publisher cannot forget it.
   */
  | { type: "message.created"; message: RealtimeMessage; audience: Audience }
  | { type: "message.updated"; message: RealtimeMessage; audience: Audience }
  | { type: "message.deleted"; message: RealtimeMessage; audience: Audience }
  /** An owner or a moderator pinned a message: the channel's list of pins takes it and the message shows the mark. */
  | { type: "message.pinned"; message: RealtimeMessage; audience: Audience }
  /** The pin was taken off. */
  | { type: "message.unpinned"; message: RealtimeMessage; audience: Audience }
  /** Someone reacted. The person is in the public shape ({ id, name }); the event holds no email address. */
  | { type: "reaction.added"; messageId: string; channelId: string; emoji: string; user: PublicUser; audience: Audience }
  /** Someone took their reaction back. Same shape as reaction.added. */
  | { type: "reaction.removed"; messageId: string; channelId: string; emoji: string; user: PublicUser; audience: Audience }
  /** A channel was added, or a person was let in to a private one: it joins the list of whoever the audience names. */
  | { type: "channel.created"; channel: RealtimeChannel; audience: Audience }
  /** A channel was renamed, moved or made private or public. A move that shifts other channels sends one of these for each channel that changed place. */
  | { type: "channel.updated"; channel: RealtimeChannel; audience: Audience }
  /** A channel and its messages are gone, or the audience can no longer read it: it leaves their list, whichever it was. */
  | { type: "channel.deleted"; channel: RealtimeChannel; audience: Audience }
  /** The server's name changed. Every open client asks the page again, so the new name shows in the header and the lists. */
  | { type: "server.updated"; name: string }
  /**
   * A membership ended (kick, ban, deleted account, deleted server). The messages of that member lose their membership but
   * keep their author, unless accountDeleted says the account itself is gone, and then they lose the author too.
   */
  | { type: "member.removed"; userId: string; memberId: string; accountDeleted?: boolean }
  /**
   * A member's role changed (promoted or demoted). Every open client of the server asks the page again, so the member
   * list and the person's own controls change at once; `role` is the new one.
   */
  | { type: "member.updated"; userId: string; memberId: string; role: MemberRole }
  /**
   * One member read a channel up to lastReadAt. It is about one person: the stream (GET /api/servers/[id]/stream)
   * delivers it only to connections of the member whose userId it names, so a second device clears too and nobody
   * else learns what they have read. The userId decides the delivery and is left off the wire.
   */
  | { type: "channel.read"; userId: string; channelId: string; lastReadAt: string }
  /**
   * An owner or a moderator timed a member out, or lifted it. It is about one person: the stream delivers it only to
   * connections of the member whose userId it names, so their composer turns into the note (with the reason) or back, on
   * every device. `until` and `reason` are null when the timeout is lifted. Nobody else learns of it from the stream.
   */
  | { type: "member.timedout"; userId: string; until: string | null; reason: string | null }
  /**
   * A member's presence changed (see presence.ts). It goes to every server the member belongs to, so the people who
   * share a server with them see the dot move. An id and a state: no name, no email address.
   */
  | { type: "presence.changed"; userId: string; state: PresenceState }
  /**
   * A member is typing in a channel. A signal that lasts a few seconds on the clients and is never stored; the person
   * is named by id only, and the client reads the name from the member list it already has.
   */
  | { type: "typing"; channelId: string; userId: string; audience: Audience }
  /**
   * The voice events carry the audience of their channel like every event about a channel: a private voice channel's
   * room (who is in it, what they have set, who speaks) reaches the people who may read the channel and nobody else.
   * A member joined a voice channel, or went from one to another (the client puts them in the new one and takes them out of the old).
   */
  | { type: "voice.joined"; participant: RealtimeVoiceParticipant; audience: Audience }
  /** A member in a voice channel muted or deafened themselves, or was muted or unmuted by a moderator. */
  | { type: "voice.updated"; participant: RealtimeVoiceParticipant; audience: Audience }
  /** A member is no longer in the voice channel (they left, lost the connection, were removed from the server, or the channel is gone). */
  | { type: "voice.left"; channelId: string; userId: string; audience: Audience }
  /** A member in a voice channel started or stopped speaking. A signal, never stored; it ends with voice.left. */
  | { type: "voice.speaking"; channelId: string; userId: string; speaking: boolean; audience: Audience }
  /**
   * A moderator moved the member to another voice channel. It is about one person: the stream delivers it only to
   * connections of the member it names, and their client connects to the new channel's room (everyone else learns of
   * the move from voice.joined).
   */
  | { type: "voice.moved"; userId: string; channelId: string };

/** An event as a client receives it: channel.read arrives without the userId it was routed by, and an event about a channel without its audience. */
export type WireEvent = Exclude<RealtimeEvent, { type: "channel.read" | ChannelEvent["type"] }> | OmitAudience<ChannelEvent> | { type: "channel.read"; channelId: string; lastReadAt: string };

/** The events that carry an audience. */
type ChannelEvent = Extract<RealtimeEvent, { audience: Audience }>;
type OmitAudience<E> = E extends unknown ? Omit<E, "audience"> : never;

/**
 * Whether a connection of this person may receive this event: channel.read, member.timedout and voice.moved are about one
 * person alone, and an event about a channel goes only to its audience (everyone for a public channel).
 */
export function isFor(event: RealtimeEvent, userId: string): boolean {
  switch (event.type) {
    case "channel.read":
    case "member.timedout":
    case "voice.moved":
      return event.userId === userId;
    case "member.removed":
    case "member.updated":
    case "presence.changed":
    case "server.updated":
      return true;
    default:
      // Every other event is about a channel. One with no audience at all (it should not exist) reaches nobody.
      return event.audience === null || (event.audience?.includes(userId) ?? false);
  }
}

/** Whether the event is about a channel and so carries an audience. */
function hasAudience(event: RealtimeEvent): event is ChannelEvent {
  return "audience" in event;
}

/** The event as it goes to the client: without the id or the audience it was routed by. */
export function toWire(event: RealtimeEvent): WireEvent {
  if (event.type === "channel.read") return { type: "channel.read", channelId: event.channelId, lastReadAt: event.lastReadAt };
  if (hasAudience(event)) {
    const { audience, ...rest } = event;
    void audience;
    return rest;
  }
  return event;
}

export type RealtimeHandler = (event: RealtimeEvent) => void;

type Subscribers = Map<string, Set<RealtimeHandler>>;

// Held on globalThis, like the Prisma client in ./prisma.ts, so every route bundle shares one bus.
// Unlike the Prisma client it is kept in production too: a bus per bundle would reach nobody.
const globalForBus = globalThis as unknown as { thecordRealtimeBus?: Subscribers };
const subscribers: Subscribers = (globalForBus.thecordRealtimeBus ??= new Map());

/** Deliver an event to every subscriber of one server. Subscribers of other servers never see it. */
export function publish(serverId: string, event: RealtimeEvent): void {
  const handlers = subscribers.get(serverId);
  if (!handlers) return;
  // A copy, so a handler that unsubscribes while we deliver does not change who is left to hear it.
  for (const handler of [...handlers]) {
    // The write has already committed; one broken subscriber must not fail it or starve the others.
    try {
      handler(event);
    } catch (error) {
      console.error("Realtime subscriber failed:", error);
    }
  }
}

/** Listen to one server's events. Returns the function that stops the listening. */
export function subscribe(serverId: string, handler: RealtimeHandler): () => void {
  let handlers = subscribers.get(serverId);
  if (!handlers) {
    handlers = new Set();
    subscribers.set(serverId, handlers);
  }
  handlers.add(handler);

  return () => {
    const current = subscribers.get(serverId);
    if (!current) return;
    current.delete(handler);
    // An empty set per server would otherwise stay for the life of the process.
    if (current.size === 0) subscribers.delete(serverId);
  };
}
