import { prisma } from "@/lib/prisma";
import { acceptMentions, tokenIds } from "@/lib/mentions";
import { notificationText } from "@/lib/notifications";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { publishToUsers } from "@/lib/realtime/direct";

/**
 * The content to store for a message written by `authorUserId` in a server, and the members it mentions: a token stays
 * only for a current member of the server (see acceptMentions). Content with no token costs no query.
 */
export async function keepMemberMentions(
  content: string,
  serverId: string,
  authorUserId: string,
): Promise<{ content: string; mentioned: string[] }> {
  if (!content.includes("<@")) return { content, mentioned: [] };
  const members = await prisma.member.findMany({ where: { serverId }, select: { userId: true } });
  return acceptMentions(content, new Set(members.map((m) => m.userId)), authorUserId);
}

/**
 * Tell each mentioned person's own stream about a new message that mentions them, so their browser can notify them
 * wherever they are in the app. Called once the message is saved, for a new message only: an edit that adds a mention
 * sends nothing. `content` is the stored text, whose tokens `keepMemberMentions` limited to members. The write has
 * committed, so a failure here is logged and never fails the request.
 */
export async function announceMentions(input: {
  serverId: string;
  channelId: string;
  messageId: string;
  content: string;
  author: { id: string; name: string };
  mentioned: readonly string[];
}): Promise<void> {
  if (input.mentioned.length === 0) return;
  try {
    const [channel, people] = await Promise.all([
      prisma.channel.findFirst({
        where: { id: input.channelId, serverId: input.serverId },
        select: { name: true, server: { select: { name: true } } },
      }),
      prisma.user.findMany({ where: { id: { in: tokenIds(input.content) } }, select: PUBLIC_USER_SELECT }),
    ]);
    if (!channel) return;

    const names = new Map(people.map((person) => [person.id, toPublicUser(person).name]));
    publishToUsers(input.mentioned, {
      type: "mention.created",
      mention: {
        messageId: input.messageId,
        serverId: input.serverId,
        serverName: channel.server.name,
        channelId: input.channelId,
        channelName: channel.name,
        author: input.author,
        text: notificationText(input.content, names, "?"),
      },
    });
  } catch (error) {
    console.error("Mention notice failed:", error);
  }
}
