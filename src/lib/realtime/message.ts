import type { Prisma } from "@prisma/client";
import { PUBLIC_USER_SELECT, groupReactions, toMessageAuthor, toPublicUser, toReplyQuote } from "@/lib/public-user";
import { ATTACHMENT_SELECT, toAttachmentWire } from "@/lib/attachments";
import type { RealtimeMessage } from "./bus";

/**
 * What to load with a message so it can be sent to a client: the author's membership, the original it answers (for the
 * quote), the reactions with the people behind them and the files on it. Every field a person's public name needs is read here and
 * leaves the server only through the mappers of public-user.ts.
 */
export const messageWithAuthor = {
  author: { select: PUBLIC_USER_SELECT },
  member: {
    include: {
      user: { select: PUBLIC_USER_SELECT },
    },
  },
  replyTo: {
    select: {
      id: true,
      content: true,
      author: { select: PUBLIC_USER_SELECT },
      member: { include: { user: { select: PUBLIC_USER_SELECT } } },
    },
  },
  reactions: {
    include: { user: { select: PUBLIC_USER_SELECT } },
    orderBy: { createdAt: "asc" },
  },
  attachments: { select: ATTACHMENT_SELECT, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.MessageInclude;

export type MessageWithAuthor = Prisma.MessageGetPayload<{ include: typeof messageWithAuthor }>;

/**
 * What a row needs to become a wire message. The reply, edit and reaction fields are optional so a row from a query
 * that did not load them (an older caller) still maps, as no reply, never edited and no reactions.
 */
type WireSource = Omit<MessageWithAuthor, "author" | "replyToId" | "replyToDeleted" | "replyTo" | "editedAt" | "pinnedAt" | "reactions" | "attachments"> &
  Partial<Pick<MessageWithAuthor, "author" | "replyToId" | "replyToDeleted" | "replyTo" | "editedAt" | "pinnedAt" | "reactions" | "attachments">>;

/** The shape of a message on the wire: the same fields the messages routes return, dates as ISO strings. */
export function toRealtimeMessage(message: WireSource): RealtimeMessage {
  return {
    id: message.id,
    clientId: message.clientId,
    content: message.content,
    status: message.status,
    sentAt: message.sentAt.toISOString(),
    sequence: message.sequence,
    serverId: message.serverId,
    channelId: message.channelId,
    createdAt: message.createdAt.toISOString(),
    member: message.member
      ? {
          id: message.member.id,
          role: message.member.role,
          user: toPublicUser(message.member.user),
        }
      : null,
    author: toMessageAuthor(message),
    replyToId: message.replyToId ?? null,
    replyToDeleted: message.replyToDeleted ?? false,
    replyTo: message.replyTo ? toReplyQuote(message.replyTo) : null,
    editedAt: message.editedAt ? message.editedAt.toISOString() : null,
    pinnedAt: message.pinnedAt ? message.pinnedAt.toISOString() : null,
    reactions: groupReactions(message.reactions ?? []),
    attachments: (message.attachments ?? []).map(toAttachmentWire),
  };
}
