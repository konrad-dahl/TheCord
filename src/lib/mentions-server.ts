import { prisma } from "@/lib/prisma";
import { acceptMentions } from "@/lib/mentions";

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
