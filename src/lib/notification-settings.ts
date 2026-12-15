import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canReadChannel } from "@/lib/channel-access";
import type { NotificationLevel, SettingRow } from "@/lib/notification-levels";

/** Reading and writing the NotificationSetting table. What a level means is in notification-levels.ts. */

/** The settings of one membership, as rows. */
export async function settingsOfMember(memberId: string): Promise<SettingRow[]> {
  return prisma.notificationSetting.findMany({ where: { memberId }, select: { channelId: true, level: true } });
}

/** What a query reads of a membership to know its notification settings. */
export const settingsSelect = { select: { channelId: true, level: true } } satisfies Prisma.Member$notificationsArgs;

/** The channel is not one the caller may set: it is missing, in another server, or private to someone else. */
export class SettingTargetError extends Error {
  constructor() {
    super("Channel not found");
    this.name = "SettingTargetError";
  }
}

/**
 * Set (or, with `level` null, clear) one setting of a membership. `channelId` null is the server's default. A channel is
 * checked with canReadChannel first, so a person cannot make a row for a channel they cannot read and a setting never
 * reveals one. Clearing the server's default puts it back to "all messages, nothing chosen".
 */
export async function setSetting(input: {
  userId: string;
  memberId: string;
  serverId: string;
  channelId: string | null;
  level: NotificationLevel | null;
}): Promise<void> {
  const { userId, memberId, serverId, channelId, level } = input;
  if (channelId !== null) {
    const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true } });
    if (!channel || !(await canReadChannel(userId, channelId))) throw new SettingTargetError();
  }

  if (level === null) {
    await prisma.notificationSetting.deleteMany({ where: { memberId, channelId } });
    return;
  }
  const write = async () => {
    const existing = await prisma.notificationSetting.findFirst({ where: { memberId, channelId }, select: { id: true } });
    if (existing) await prisma.notificationSetting.update({ where: { id: existing.id }, data: { level } });
    else await prisma.notificationSetting.create({ data: { memberId, channelId, level } });
  };
  try {
    await write();
  } catch (error) {
    // Two presses at once both found no row: the unique index let one in, and the other finds it now
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") await write();
    else throw error;
  }
}
