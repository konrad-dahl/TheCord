import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemberRole } from '@prisma/client';
import {
  canKickMember,
  isServerOwner,
  canPost,
  canGenerateInvite,
  canEditServer,
  canDeleteServer,
  canCreateChannel,
  canRenameChannel,
  canReorderChannels,
  canDeleteChannel,
} from '@/lib/rbac';
import { prisma } from '@/lib/prisma';

// Mock Prisma
vi.mock('@/lib/prisma', () => ({
  prisma: {
    member: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    server: {
      findUnique: vi.fn(),
    },
    channel: {
      findUnique: vi.fn(),
      count: vi.fn(),
    },
  },
}));

describe('RBAC Authorization Matrix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Member Management (canKickMember)', () => {
    const serverId = 'server-1';

    it('BDD: MODERATOR can kick GUEST', async () => {
      const modId = 'mod-1';
      const guestId = 'guest-1';
      const guestMemberId = 'member-guest';

      // Mock: Actor is MODERATOR
      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-mod',
        userId: modId,
        serverId,
        role: MemberRole.MODERATOR,
        createdAt: new Date(),
      });

      // Mock: Target is GUEST
      vi.mocked(prisma.member.findUnique).mockResolvedValue({
        id: guestMemberId,
        userId: guestId,
        serverId,
        role: MemberRole.GUEST,
        createdAt: new Date(),
        user: {
          id: guestId,
          clerkId: 'clerk-guest',
          email: 'guest@test.com',
          name: 'Guest User',
          createdAt: new Date(),
        },
      });

      const result = await canKickMember(modId, guestMemberId, serverId);
      expect(result).toBe(true);
    });

    it('BDD: MODERATOR cannot kick OWNER', async () => {
      const modId = 'mod-1';
      const ownerId = 'owner-1';
      const ownerMemberId = 'member-owner';

      // Mock: Actor is MODERATOR
      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-mod',
        userId: modId,
        serverId,
        role: MemberRole.MODERATOR,
        createdAt: new Date(),
      });

      // Mock: Target is OWNER
      vi.mocked(prisma.member.findUnique).mockResolvedValue({
        id: ownerMemberId,
        userId: ownerId,
        serverId,
        role: MemberRole.OWNER,
        createdAt: new Date(),
        user: {
          id: ownerId,
          clerkId: 'clerk-owner',
          email: 'owner@test.com',
          name: 'Owner User',
          createdAt: new Date(),
        },
      });

      const result = await canKickMember(modId, ownerMemberId, serverId);
      expect(result).toBe(false);
    });

    it('BDD: OWNER can kick MODERATOR', async () => {
      const ownerId = 'owner-1';
      const modId = 'mod-1';
      const modMemberId = 'member-mod';

      // Mock: Actor is OWNER
      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-owner',
        userId: ownerId,
        serverId,
        role: MemberRole.OWNER,
        createdAt: new Date(),
      });

      // Mock: Target is MODERATOR
      vi.mocked(prisma.member.findUnique).mockResolvedValue({
        id: modMemberId,
        userId: modId,
        serverId,
        role: MemberRole.MODERATOR,
        createdAt: new Date(),
        user: {
          id: modId,
          clerkId: 'clerk-mod',
          email: 'mod@test.com',
          name: 'Mod User',
          createdAt: new Date(),
        },
      });

      const result = await canKickMember(ownerId, modMemberId, serverId);
      expect(result).toBe(true);
    });

    it('BDD: GUEST cannot kick anyone', async () => {
      const guestId = 'guest-1';
      const targetGuestId = 'guest-2';
      const targetMemberId = 'member-guest2';

      // Mock: Actor is GUEST
      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-guest1',
        userId: guestId,
        serverId,
        role: MemberRole.GUEST,
        createdAt: new Date(),
      });

      // Mock: Target is also GUEST
      vi.mocked(prisma.member.findUnique).mockResolvedValue({
        id: targetMemberId,
        userId: targetGuestId,
        serverId,
        role: MemberRole.GUEST,
        createdAt: new Date(),
        user: {
          id: targetGuestId,
          clerkId: 'clerk-guest2',
          email: 'guest2@test.com',
          name: 'Guest 2',
          createdAt: new Date(),
        },
      });

      const result = await canKickMember(guestId, targetMemberId, serverId);
      expect(result).toBe(false);
    });

    it('BDD: User cannot kick themselves', async () => {
      const userId = 'user-1';
      const memberId = 'member-1';

      // Mock: Actor is OWNER
      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: memberId,
        userId,
        serverId,
        role: MemberRole.OWNER,
        createdAt: new Date(),
      });

      // Mock: Target is same user
      vi.mocked(prisma.member.findUnique).mockResolvedValue({
        id: memberId,
        userId,
        serverId,
        role: MemberRole.OWNER,
        createdAt: new Date(),
        user: {
          id: userId,
          clerkId: 'clerk-1',
          email: 'user@test.com',
          name: 'User',
          createdAt: new Date(),
        },
      });

      const result = await canKickMember(userId, memberId, serverId);
      expect(result).toBe(false);
    });
  });

  describe('Role Management Permissions', () => {
    const serverId = 'server-1';
    const userId = 'user-1';

    it('BDD: Only OWNER can change member roles', async () => {
      // Test isServerOwner (used for role changes)
      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: false,
        ownerId: userId,
        createdAt: new Date(),
      });

      const result = await isServerOwner(userId, serverId);
      expect(result).toBe(true);
    });

    it('BDD: Non-owner cannot change member roles', async () => {
      const nonOwnerId = 'non-owner-1';

      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: false,
        ownerId: 'different-user',
        createdAt: new Date(),
      });

      const result = await isServerOwner(nonOwnerId, serverId);
      expect(result).toBe(false);
    });
  });

  describe('Server Management Permissions', () => {
    const serverId = 'server-1';

    it('BDD: OWNER and MODERATOR can generate invites', async () => {
      const modId = 'mod-1';

      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-mod',
        userId: modId,
        serverId,
        role: MemberRole.MODERATOR,
        createdAt: new Date(),
        server: {
          id: serverId,
          name: 'Test Server',
          inviteCode: 'test123',
          isRestricted: false,
          ownerId: 'owner-1',
          createdAt: new Date(),
        },
        user: {
          id: modId,
          clerkId: 'clerk-mod',
          email: 'mod@test.com',
          name: 'Mod',
          createdAt: new Date(),
        },
      });

      const result = await canGenerateInvite(modId, serverId);
      expect(result).toBe(true);
    });

    it('BDD: GUEST cannot generate invites', async () => {
      const guestId = 'guest-1';

      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-guest',
        userId: guestId,
        serverId,
        role: MemberRole.GUEST,
        createdAt: new Date(),
        server: {
          id: serverId,
          name: 'Test Server',
          inviteCode: 'test123',
          isRestricted: false,
          ownerId: 'owner-1',
          createdAt: new Date(),
        },
        user: {
          id: guestId,
          clerkId: 'clerk-guest',
          email: 'guest@test.com',
          name: 'Guest',
          createdAt: new Date(),
        },
      });

      const result = await canGenerateInvite(guestId, serverId);
      expect(result).toBe(false);
    });

    it('BDD: Only OWNER can edit server settings', async () => {
      const ownerId = 'owner-1';

      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: false,
        ownerId,
        createdAt: new Date(),
      });

      const result = await canEditServer(ownerId, serverId);
      expect(result).toBe(true);
    });

    it('BDD: Only OWNER can delete server', async () => {
      const ownerId = 'owner-1';

      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: false,
        ownerId,
        createdAt: new Date(),
      });

      const result = await canDeleteServer(ownerId, serverId);
      expect(result).toBe(true);
    });
  });

  describe('Restricted Server Posting', () => {
    const serverId = 'server-1';

    it('BDD: GUEST cannot post in restricted server', async () => {
      const guestId = 'guest-1';

      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-guest',
        userId: guestId,
        serverId,
        role: MemberRole.GUEST,
        createdAt: new Date(),
        server: {
          id: serverId,
          name: 'Test Server',
          inviteCode: 'test123',
          isRestricted: false,
          ownerId: 'owner-1',
          createdAt: new Date(),
        },
        user: {
          id: guestId,
          clerkId: 'clerk-guest',
          email: 'guest@test.com',
          name: 'Guest',
          createdAt: new Date(),
        },
      });

      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: true, // Restricted server
        ownerId: 'owner-1',
        createdAt: new Date(),
      });

      const result = await canPost(guestId, serverId);
      expect(result).toBe(false);
    });

    it('BDD: MODERATOR can post in restricted server', async () => {
      const modId = 'mod-1';

      vi.mocked(prisma.member.findFirst).mockResolvedValue({
        id: 'member-mod',
        userId: modId,
        serverId,
        role: MemberRole.MODERATOR,
        createdAt: new Date(),
        server: {
          id: serverId,
          name: 'Test Server',
          inviteCode: 'test123',
          isRestricted: false,
          ownerId: 'owner-1',
          createdAt: new Date(),
        },
        user: {
          id: modId,
          clerkId: 'clerk-mod',
          email: 'mod@test.com',
          name: 'Mod',
          createdAt: new Date(),
        },
      });

      vi.mocked(prisma.server.findUnique).mockResolvedValue({
        id: serverId,
        name: 'Test Server',
        inviteCode: 'test123',
        isRestricted: true, // Restricted server
        ownerId: 'owner-1',
        createdAt: new Date(),
      });

      const result = await canPost(modId, serverId);
      expect(result).toBe(true);
    });
  });
  describe('Channel Management', () => {
    const serverId = 'server-1';
    const ownerId = 'owner-1';

    /** The server row the owner check reads: ownerId decides who the Owner is. */
    const serverOwnedBy = (id: string) =>
      vi.mocked(prisma.server.findUnique).mockResolvedValue({ ownerId: id } as never);

    describe('create, rename and reorder: Owner only', () => {
      const actions = [
        ['create', canCreateChannel],
        ['rename', canRenameChannel],
        ['reorder', canReorderChannels],
      ] as const;

      for (const [action, can] of actions) {
        it(`BDD: Owner can ${action} channels`, async () => {
          serverOwnedBy(ownerId);
          expect(await can(ownerId, serverId)).toBe(true);
        });

        it(`BDD: MODERATOR cannot ${action} channels`, async () => {
          serverOwnedBy(ownerId);
          expect(await can('moderator-1', serverId)).toBe(false);
        });

        it(`BDD: GUEST cannot ${action} channels`, async () => {
          serverOwnedBy(ownerId);
          expect(await can('guest-1', serverId)).toBe(false);
        });

        it(`BDD: someone outside the server cannot ${action} channels`, async () => {
          serverOwnedBy(ownerId);
          expect(await can('stranger-1', serverId)).toBe(false);
        });

        it(`BDD: nobody can ${action} channels of a server that does not exist`, async () => {
          vi.mocked(prisma.server.findUnique).mockResolvedValue(null);
          expect(await can(ownerId, serverId)).toBe(false);
        });
      }
    });

    describe('delete (canDeleteChannel)', () => {
      const channelId = 'channel-2';
      const inServer = (id: string) =>
        vi.mocked(prisma.channel.findUnique).mockResolvedValue({ serverId: id } as never);

      it('BDD: Owner can delete a channel while the server keeps another', async () => {
        serverOwnedBy(ownerId);
        inServer(serverId);
        vi.mocked(prisma.channel.count).mockResolvedValue(2);
        expect(await canDeleteChannel(ownerId, channelId, serverId)).toBe(true);
      });

      it('BDD: Owner cannot delete the last channel of a server', async () => {
        serverOwnedBy(ownerId);
        inServer(serverId);
        vi.mocked(prisma.channel.count).mockResolvedValue(1);
        expect(await canDeleteChannel(ownerId, channelId, serverId)).toBe(false);
      });

      it('BDD: MODERATOR cannot delete a channel', async () => {
        serverOwnedBy(ownerId);
        inServer(serverId);
        vi.mocked(prisma.channel.count).mockResolvedValue(3);
        expect(await canDeleteChannel('moderator-1', channelId, serverId)).toBe(false);
      });

      it('BDD: GUEST cannot delete a channel', async () => {
        serverOwnedBy(ownerId);
        inServer(serverId);
        vi.mocked(prisma.channel.count).mockResolvedValue(3);
        expect(await canDeleteChannel('guest-1', channelId, serverId)).toBe(false);
      });

      it('BDD: Owner cannot delete a channel that belongs to another server', async () => {
        serverOwnedBy(ownerId);
        inServer('server-2');
        vi.mocked(prisma.channel.count).mockResolvedValue(3);
        expect(await canDeleteChannel(ownerId, channelId, serverId)).toBe(false);
      });

      it('BDD: Owner cannot delete a channel that does not exist', async () => {
        serverOwnedBy(ownerId);
        vi.mocked(prisma.channel.findUnique).mockResolvedValue(null);
        expect(await canDeleteChannel(ownerId, channelId, serverId)).toBe(false);
      });

      it('BDD: the channel count is not read for a person who may not delete', async () => {
        serverOwnedBy(ownerId);
        await canDeleteChannel('guest-1', channelId, serverId);
        expect(prisma.channel.count).not.toHaveBeenCalled();
      });
    });
  });
});
