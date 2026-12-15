import { prisma } from "@/lib/prisma";
import { acceptMentions, tokenIds } from "@/lib/mentions";
import { notificationText } from "@/lib/notifications";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { filterChannelReaders } from "@/lib/channel-access";
import { publishToUsers } from "@/lib/realtime/direct";

/**
 * The content to store for a message written by `authorUserId` in a channel of a server, and the members it mentions: a
 * token stays only for a current member of the server who reads the channel (see acceptMentions). A member who cannot
 * read it (a private channel they are not on) is left as plain "@Name", with no mention row and no notice: a mention must
 * not tell anyone that a channel they cannot see exists. Content with no token costs no query.
 */
export async function keepMemberMentions(
  content: string,
  serverId: string,
  authorUserId: string,
  channelId: string,
): Promise<{ content: string; mentioned: string[] }> {
  if (!content.includes("<@")) return { content, mentioned: [] };
  const members = await prisma.member.findMany({ where: { serverId }, select: { userId: true } });
  const readers = new Set(await filterChannelReaders(channelId, members.map((m) => m.userId)));

  // A token of a member who cannot read the channel reads as their name; any other token that is not a reader's is dealt with by acceptMentions
  const outside = tokenIds(content).filter((id) => !readers.has(id) && members.some((m) => m.userId === id));
  let text = content;
  if (outside.length > 0) {
    const people = await prisma.user.findMany({ where: { id: { in: outside } }, select: PUBLIC_USER_SELECT });
    // The angle brackets go from the name, so a name cannot write a token of its own into the message
    for (const person of people) text = text.split(`<@${person.id}>`).join(`@${toPublicUser(person).name.replace(/[<>]/g, "")}`);
  }
  return acceptMentions(text, readers, authorUserId);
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
    // Asked again now, at the moment of sending: a person whose place on the channel went in the meantime hears nothing
    const readers = await filterChannelReaders(input.channelId, input.mentioned);
    if (readers.length === 0) return;
    const [channel, people] = await Promise.all([
      prisma.channel.findFirst({
        where: { id: input.channelId, serverId: input.serverId },
        select: { name: true, server: { select: { name: true } } },
      }),
      prisma.user.findMany({ where: { id: { in: tokenIds(input.content) } }, select: PUBLIC_USER_SELECT }),
    ]);
    if (!channel) return;

    const names = new Map(people.map((person) => [person.id, toPublicUser(person).name]));
    publishToUsers(readers, {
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
