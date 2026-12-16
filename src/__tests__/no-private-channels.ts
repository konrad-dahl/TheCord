// A stand-in for lib/channel-access in the tests that hand-mock the database for another reason (what a route publishes,
// which status a bad request gets, what a page shows): every channel is public and readable, and each lookup asks
// the mocked prisma the question the route asked before channels could be private, so these tests keep saying what they
// say. The rule itself, and every reader of it, is tested over real queries in the private-channels-* tests.
/** `readable` is the ids of the channels the person reads, for the export, which names a channel only when it is one of them. */
export function noPrivateChannels(readable: string[] = []) {
  return {
    mayReadChannel: () => true,
    staffReadByRole: () => true,
    canReadChannel: async () => true,
    findReadableChannel: async (_userId: string, serverId: string, channelId: string) => {
      const { prisma } = await import("@/lib/prisma");
      return prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true } });
    },
    listReadableChannels: async (_userId: string, serverId: string) => {
      const { prisma } = await import("@/lib/prisma");
      const { channelOrder } = await import("@/lib/realtime/channel");
      return prisma.channel.findMany({ where: { serverId }, orderBy: channelOrder });
    },
    readableChannelIds: async () => [...readable],
    channelAudience: async () => null,
    serverUserIds: async () => [] as string[],
    audienceIds: (audience: readonly string[] | null, everyone: readonly string[]) => (audience === null ? [...everyone] : [...audience]),
    filterChannelReaders: async (_channelId: string, userIds: readonly string[]) => [...userIds],
    listedMemberIds: async (_serverId: string, userIds: readonly string[]) => [...userIds],
    setChannelMembers: async () => {},
    listedUserIds: async () => [] as string[],
    UnknownMemberError: class UnknownMemberError extends Error {},
  };
}
