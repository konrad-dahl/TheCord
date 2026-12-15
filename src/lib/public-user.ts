import type { MemberRole, Prisma } from "@prisma/client";
import { displayName } from "./display-name";
import { excerpt, type ReplyQuote } from "./reply";
import type { ReactionGroup } from "./reactions";
import { toAttachmentWire, type AttachmentRow, type AttachmentWire } from "./attachments";

/**
 * How a person is described to everyone but themselves: an id and the name the chat shows. A person's email address
 * reaches only that person (their settings page and their own data export), so every route and server page that
 * describes someone else builds its output with these functions.
 */
export interface PublicUser {
  id: string;
  name: string;
  /** The id of the person's profile picture (fetched from /api/pictures/[id], which asks who may read it), or null for none. */
  avatarId: string | null;
}

export interface PublicMember {
  id: string;
  role: MemberRole;
  userId: string;
  serverId: string;
  createdAt: Date;
  user: PublicUser;
}

export interface PublicMessage {
  id: string;
  clientId: string;
  content: string;
  status: string;
  sentAt: Date;
  sequence: number;
  memberId: string | null;
  serverId: string;
  channelId: string;
  createdAt: Date;
  /** The membership that wrote it; null once the person was removed from the server or the account was deleted. */
  member: PublicMember | null;
  /** The account that wrote it, which a kick or a ban does not take away; null only once the account was deleted. */
  author: PublicUser | null;
  /** The message this one answers (null for one that answers nothing, or whose original was deleted). */
  replyToId: string | null;
  /** The original was deleted: the quote reads "Original message deleted". */
  replyToDeleted: boolean;
  replyTo: ReplyQuote | null;
  /** When the author last changed the text; null for a message never edited. */
  editedAt: Date | null;
  /** When it was pinned to its channel; null for a message that is not pinned. */
  pinnedAt: Date | null;
  reactions: ReactionGroup[];
  /** The files on the message (their bytes are fetched from /api/attachments/[id]). */
  attachments: AttachmentWire[];
  /** Set to true, and only then present, in a read by a person who has blocked the author; the page hides the text behind a notice. */
  authorBlocked?: true;
}

/**
 * What a query reads about a person for these functions. The address is read on the server because the name falls
 * back to the part before the @ when no name is set; it never leaves the server.
 */
export const PUBLIC_USER_SELECT = { id: true, name: true, email: true, avatarId: true } as const satisfies Prisma.UserSelect;

type UserRow = { id: string; name: string | null; email: string; avatarId?: string | null };
type MemberRow = Omit<PublicMember, "user"> & { user: UserRow };
/** A reaction as a query reads it: the emoji, when, and the person with the fields their public name needs. */
export interface ReactionRow {
  emoji: string;
  createdAt: Date;
  user: UserRow;
}
/** The original of a reply as a query reads it. */
export interface ReplyRow {
  id: string;
  content: string;
  author?: UserRow | null;
  member?: { user: UserRow } | null;
}
/** The reply, edit and reaction columns are optional here so that a row read without them (an older query) still maps. */
type MessageRow = Omit<PublicMessage, "member" | "author" | "replyToId" | "replyToDeleted" | "replyTo" | "editedAt" | "pinnedAt" | "reactions" | "attachments"> & {
  member: MemberRow | null;
  author?: UserRow | null;
  replyToId?: string | null;
  replyToDeleted?: boolean;
  replyTo?: ReplyRow | null;
  editedAt?: Date | null;
  pinnedAt?: Date | null;
  reactions?: ReactionRow[];
  attachments?: AttachmentRow[];
};

/** The public shape of a person. Every field is named here, so no column added to User later reaches a browser. */
export function toPublicUser(user: UserRow): PublicUser {
  return { id: user.id, name: displayName(user), avatarId: user.avatarId ?? null };
}

/** A membership with its person in the public shape. */
export function toPublicMember(member: MemberRow): PublicMember {
  return {
    id: member.id,
    role: member.role,
    userId: member.userId,
    serverId: member.serverId,
    createdAt: member.createdAt,
    user: toPublicUser(member.user),
  };
}

/**
 * The account that wrote a message, in the public shape. It is the message's own author, which stays when the membership
 * is removed (a kick or a ban); a row read without it falls back to the member's person. Null only when the account is gone.
 */
export function toMessageAuthor(message: { author?: UserRow | null; member?: { user: UserRow } | null }): PublicUser | null {
  const user = message.author ?? message.member?.user ?? null;
  return user ? toPublicUser(user) : null;
}

/** A message with its author in the public shape; the member is null once the membership or the account is gone, the author once the account is. */
export function toPublicMessage(message: MessageRow): PublicMessage {
  return {
    id: message.id,
    clientId: message.clientId,
    content: message.content,
    status: message.status,
    sentAt: message.sentAt,
    sequence: message.sequence,
    memberId: message.memberId,
    serverId: message.serverId,
    channelId: message.channelId,
    createdAt: message.createdAt,
    member: message.member ? toPublicMember(message.member) : null,
    author: toMessageAuthor(message),
    replyToId: message.replyToId ?? null,
    replyToDeleted: message.replyToDeleted ?? false,
    replyTo: message.replyTo ? toReplyQuote(message.replyTo) : null,
    editedAt: message.editedAt ?? null,
    pinnedAt: message.pinnedAt ?? null,
    reactions: groupReactions(message.reactions ?? []),
    attachments: (message.attachments ?? []).map(toAttachmentWire),
  };
}

/** The quote above a reply: the original's author in the public shape and the start of its text. */
export function toReplyQuote(original: ReplyRow): ReplyQuote {
  return {
    id: original.id,
    excerpt: excerpt(original.content),
    author: toMessageAuthor(original),
  };
}

/** The reaction rows of one message as groups, one per emoji, in the order each emoji was first used. */
export function groupReactions(rows: readonly ReactionRow[]): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const row of [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const group = groups.get(row.emoji) ?? { emoji: row.emoji, count: 0, users: [] };
    group.users.push(toPublicUser(row.user));
    group.count = group.users.length;
    groups.set(row.emoji, group);
  }
  return [...groups.values()];
}
