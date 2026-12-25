import { shownName } from "@/lib/sealed-names";
import { prisma } from "@/lib/prisma";
import { acceptMentions, tokenIds } from "@/lib/mentions";
import { notificationText } from "@/lib/notifications";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { filterChannelReaders } from "@/lib/channel-access";
import { alertsFor, resolveLevel, toServerSettings, type AlertReason, type SettingRow } from "@/lib/notification-levels";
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
 * Tell the right people's own streams about a new message, so their browser can notify them wherever they are in the
 * app. Called once the message is saved, for a new message only: an edit that adds a mention sends nothing. `content`
 * is the stored text, whose tokens `keepMemberMentions` limited to members. The write has committed, so a failure here
 * is logged and never fails the request.
 *
 * Who hears it depends on each person's notification setting for the channel (see notification-levels.ts): a person
 * who is mentioned or answered hears it unless the channel is muted for them; a person who chose "all messages" for
 * the channel hears every message; nobody else is told. The author never hears their own message. A person who cannot
 * read the channel (a private channel they are not on) hears nothing, whatever they set: the setting never grants access.
 */
export async function announceMentions(input: {
  serverId: string;
  channelId: string;
  messageId: string;
  content: string;
  author: { id: string; name: string };
  mentioned: readonly string[];
  /** The author of the message this one answers, when it answers one. */
  replyToUserId?: string | null;
}): Promise<void> {
  try {
    // The settings that can matter for this channel: every member's default for the server and their row for this channel
    const rows = await prisma.notificationSetting.findMany({
      where: { member: { serverId: input.serverId }, OR: [{ channelId: null }, { channelId: input.channelId }] },
      select: { channelId: true, level: true, member: { select: { userId: true } } },
    });
    const settingsOf = new Map<string, SettingRow[]>();
    for (const row of rows) {
      const list = settingsOf.get(row.member.userId) ?? [];
      list.push({ channelId: row.channelId, level: row.level });
      settingsOf.set(row.member.userId, list);
    }

    const mentioned = new Set(input.mentioned);
    const candidates = new Set<string>([...mentioned, ...settingsOf.keys()]);
    if (input.replyToUserId) candidates.add(input.replyToUserId);
    candidates.delete(input.author.id);

    const told: Record<AlertReason, string[]> = { mention: [], reply: [], message: [] };
    for (const userId of candidates) {
      const reason: AlertReason = mentioned.has(userId) ? "mention" : userId === input.replyToUserId ? "reply" : "message";
      const follows = resolveLevel(toServerSettings(settingsOf.get(userId) ?? []), input.channelId);
      if (alertsFor(follows, reason)) told[reason].push(userId);
    }
    if (told.mention.length + told.reply.length + told.message.length === 0) return;

    // Asked again now, at the moment of sending: a person whose place on the channel went in the meantime hears nothing
    const readers = new Set(await filterChannelReaders(input.channelId, [...told.mention, ...told.reply, ...told.message]));
    if (readers.size === 0) return;
    const [channel, people] = await Promise.all([
      prisma.channel.findFirst({
        where: { id: input.channelId, serverId: input.serverId },
        select: { name: true, nameSealed: true, server: { select: { name: true, nameSealed: true } } },
      }),
      prisma.user.findMany({ where: { id: { in: tokenIds(input.content) } }, select: PUBLIC_USER_SELECT }),
    ]);
    if (!channel) return;

    const names = new Map(people.map((person) => [person.id, toPublicUser(person).name]));
    const text = notificationText(input.content, names, "?");
    for (const reason of ["mention", "reply", "message"] as const) {
      const to = told[reason].filter((id) => readers.has(id));
      if (to.length === 0) continue;
      publishToUsers(to, {
        type: "mention.created",
        mention: {
          reason,
          messageId: input.messageId,
          serverId: input.serverId,
          serverName: shownName(channel.server),
          channelId: input.channelId,
          channelName: shownName(channel),
          author: input.author,
          text,
        },
      });
    }
  } catch (error) {
    console.error("Mention notice failed:", error);
  }
}
