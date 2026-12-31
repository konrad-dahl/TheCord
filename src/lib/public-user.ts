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

/**
 * What a query reads about a person for these functions. The address is read on the server because the name falls
 * back to the part before the @ when no name is set; it never leaves the server.
 */
export const PUBLIC_USER_SELECT = { id: true, name: true, email: true, avatarId: true } as const satisfies Prisma.UserSelect;

type UserRow = { id: string; name: string | null; email: string; avatarId?: string | null };
type MemberRow = Omit<PublicMember, "user"> & { user: UserRow };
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
