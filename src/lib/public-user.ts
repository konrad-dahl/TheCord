import type { MemberRole, Prisma } from "@prisma/client";
import { displayName } from "./display-name";

/**
 * How a person is described to everyone but themselves: an id and the name the chat shows. A person's email address
 * reaches only that person (their settings page and their own data export), so every route and server page that
 * describes someone else builds its output with these functions.
 */
export interface PublicUser {
  id: string;
  name: string;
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
  member: PublicMember | null;
}

/**
 * What a query reads about a person for these functions. The address is read on the server because the name falls
 * back to the part before the @ when no name is set; it never leaves the server.
 */
export const PUBLIC_USER_SELECT = { id: true, name: true, email: true } as const satisfies Prisma.UserSelect;

type UserRow = { id: string; name: string | null; email: string };
type MemberRow = Omit<PublicMember, "user"> & { user: UserRow };
type MessageRow = Omit<PublicMessage, "member"> & { member: MemberRow | null };

/** The public shape of a person. Every field is named here, so no column added to User later reaches a browser. */
export function toPublicUser(user: UserRow): PublicUser {
  return { id: user.id, name: displayName(user) };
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

/** A message with its author in the public shape; the member is null when the author's account was deleted. */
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
  };
}
