import type { Prisma } from "@prisma/client";
import type { RealtimeMessage } from "./bus";

/** What to load with a message so it can be published: the author's membership and the few user fields the list shows. */
export const messageWithAuthor = {
  member: {
    include: {
      user: { select: { id: true, name: true, email: true } },
    },
  },
} satisfies Prisma.MessageInclude;

export type MessageWithAuthor = Prisma.MessageGetPayload<{ include: typeof messageWithAuthor }>;

/** The shape of a message on the wire: the same fields the messages routes return, dates as ISO strings. */
export function toRealtimeMessage(message: MessageWithAuthor): RealtimeMessage {
  return {
    id: message.id,
    clientId: message.clientId,
    content: message.content,
    status: message.status,
    sentAt: message.sentAt.toISOString(),
    sequence: message.sequence,
    serverId: message.serverId,
    createdAt: message.createdAt.toISOString(),
    member: message.member
      ? {
          id: message.member.id,
          role: message.member.role,
          user: {
            id: message.member.user.id,
            name: message.member.user.name,
            email: message.member.user.email,
          },
        }
      : null,
  };
}
