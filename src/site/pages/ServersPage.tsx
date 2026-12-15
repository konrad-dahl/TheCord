import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { roleCanShareInvite } from "@/lib/rbac";
import { inviteSummary, liveInvitesInclude } from "@/lib/invites";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import { displayName } from "@/lib/display-name";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { ago } from "@/lib/relative-time";
import { mentionsAsText, tokenIds } from "@/lib/mentions";
import { settingsSelect } from "@/lib/notification-settings";
import { channelsForUnread, readableChannels, unreadByChannel, serverUnread } from "@/lib/unread";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";

const PREVIEW_LENGTH = 90;

/** One line of a message for the list: its start, on one line. */
function preview(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH).trimEnd()}...` : line;
}

/**
 * The app's home: the servers the person belongs to, the one with the newest message first. A person with none gets
 * the first-run screen (create a server, or join one with an invite).
 */
export default async function ServersPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "servers"));
    return null;
  }

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const { t } = getT(lang);
  const now = new Date();

  const memberships = await prisma.member.findMany({
    where: { userId: user.id },
    include: {
      // The read markers of this person, for the unread dot and the mention count of each server
      reads: { select: { channelId: true, lastReadAt: true } },
      // and their notification settings, which decide what those show
      notifications: settingsSelect,
      server: {
        include: {
          _count: {
            select: { members: true },
          },
          channels: channelsForUnread(user.id),
          invites: liveInvitesInclude(),
        },
      },
    },
  });

  const byChannel = await unreadByChannel(memberships);

  // The newest message of each server, from the channels the person reads: a private channel they are not on is never
  // the line under a server's name
  const newest = await Promise.all(
    memberships.map((m) =>
      prisma.message.findFirst({
        where: { serverId: m.serverId, channelId: { in: readableChannels(m).map((channel) => channel.id) } },
        orderBy: [{ sentAt: "desc" }, { sequence: "desc" }],
        select: {
          content: true,
          sentAt: true,
          member: { select: { user: { select: PUBLIC_USER_SELECT } } },
        },
      }),
    ),
  );
  const lastOf = new Map(memberships.map((m, index) => [m.serverId, newest[index]]));

  // A mention in the newest message of a server reads as @Name, from that server's members
  const mentioned = memberships.flatMap((m) => tokenIds(lastOf.get(m.serverId)?.content ?? "").map((userId) => ({ userId, serverId: m.serverId })));
  const mentionedMembers = mentioned.length
    ? await prisma.member.findMany({
        where: { OR: mentioned },
        select: { userId: true, serverId: true, user: { select: PUBLIC_USER_SELECT } },
      })
    : [];

  // The server with the newest message first; a server nobody has written in yet sorts by the day the person joined.
  const servers: ServerSummary[] = memberships
    .map((m) => {
      const last = lastOf.get(m.serverId);
      const names = new Map(
        mentionedMembers.filter((member) => member.serverId === m.serverId).map((member) => [member.userId, toPublicUser(member.user).name]),
      );
      return {
        at: (last?.sentAt ?? m.createdAt).getTime(),
        summary: {
          id: m.server.id,
          name: m.server.name,
          ...(roleCanShareInvite(m.role) && inviteSummary(m.server.invites)),
          isRestricted: m.server.isRestricted,
          description: m.server.description,
          iconId: m.server.iconId,
          memberCount: m.server._count.members,
          role: m.role,
          ...serverUnread(m.server.channels, byChannel),
          last: last
            ? {
                author: last.member ? toPublicUser(last.member.user).name : t.chat.deletedUser,
                text: preview(mentionsAsText(last.content, names, t.chat.deletedUser)),
                ago: ago(last.sentAt, now, t.dateLocale),
              }
            : null,
        },
      };
    })
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.summary);

  return (
    <div className="page">
      <ServersList initialServers={servers} firstName={displayName(user).split(/\s+/)[0]} />
    </div>
  );
}
