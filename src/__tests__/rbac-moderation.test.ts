// The permission ladder in rbac.ts, for every pair of roles: the same rule for a kick, a ban, a time-out and the removal
// of a message. Nobody acts on an equal or a higher role, never on themselves, never across servers.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { canBanMember, canDeleteMessage, canKickMember, canTimeoutMember, getMessageRemoval, resolveMemberAction } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findFirst: vi.fn(), findUnique: vi.fn() },
    message: { findUnique: vi.fn() },
  },
}));

const { OWNER, MODERATOR, GUEST } = MemberRole;
const roles = [OWNER, MODERATOR, GUEST] as const;
const at = new Date("2026-12-14T09:00:00Z");

const membership = (userId: string, role: MemberRole, serverId = "s1") => ({
  id: `member-${userId}`,
  userId,
  serverId,
  role,
  createdAt: at,
  user: { id: userId, name: userId, email: `${userId}@example.test` },
  server: { id: serverId },
});

/** The actor as getServerMember finds them, and the target as the member lookup finds them. */
function seat(actor: MemberRole, target: MemberRole, { sameServer = true, same = false } = {}) {
  vi.mocked(prisma.member.findFirst).mockResolvedValue(membership("actor", actor) as never);
  vi.mocked(prisma.member.findUnique).mockResolvedValue(
    (same ? membership("actor", actor) : membership("target", target, sameServer ? "s1" : "s2")) as never,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

// Allowed: the owner on a moderator or a guest, a moderator on a guest. Nothing else.
const allowed = (actor: MemberRole, target: MemberRole) =>
  (actor === OWNER && target !== OWNER) || (actor === MODERATOR && target === GUEST);

describe.each([
  ["canKickMember", canKickMember],
  ["canBanMember", canBanMember],
  ["canTimeoutMember", canTimeoutMember],
])("%s", (_name, can) => {
  describe.each(roles)("when the actor is %s", (actor) => {
    it.each(roles)(`acts on a ${"%s"} member: ${actor} → target`, async (target) => {
      seat(actor, target);
      expect(await can("actor", "member-target", "s1")).toBe(allowed(actor, target));
    });
  });

  it("never acts on oneself, whatever the role", async () => {
    for (const role of roles) {
      seat(role, role, { same: true });
      expect(await can("actor", "member-actor", "s1")).toBe(false);
    }
  });

  it("never acts on a member of another server", async () => {
    seat(OWNER, GUEST, { sameServer: false });
    expect(await can("actor", "member-target", "s1")).toBe(false);
  });

  it("is refused to someone who is not a member, and for a member who does not exist", async () => {
    vi.mocked(prisma.member.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.member.findUnique).mockResolvedValue(membership("target", GUEST) as never);
    expect(await can("outsider", "member-target", "s1")).toBe(false);

    vi.mocked(prisma.member.findFirst).mockResolvedValue(membership("actor", OWNER) as never);
    vi.mocked(prisma.member.findUnique).mockResolvedValue(null);
    expect(await can("actor", "member-nobody", "s1")).toBe(false);
  });
});

describe("resolveMemberAction", () => {
  it("hands over both memberships when the ladder allows, so a route can write the audit entry from them", async () => {
    seat(MODERATOR, GUEST);
    const hit = await resolveMemberAction("actor", "member-target", "s1");
    expect(hit?.actor.role).toBe(MODERATOR);
    expect(hit?.target).toMatchObject({ userId: "target", role: GUEST });
  });

  it("hands over nothing when it does not", async () => {
    seat(MODERATOR, MODERATOR);
    expect(await resolveMemberAction("actor", "member-target", "s1")).toBeNull();
  });
});

describe("removing a message (getMessageRemoval, canDeleteMessage)", () => {
  /** A message in channel c1 of s1 written by an author of the given role (or by nobody). */
  function message(author: MemberRole | null, { userId = "author", serverId = "s1", channelId = "c1" } = {}) {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg",
      serverId,
      channelId,
      memberId: author ? `member-${userId}` : null,
      member: author ? membership(userId, author) : null,
    } as never);
  }
  const actorIs = (role: MemberRole) => vi.mocked(prisma.member.findFirst).mockResolvedValue(membership("actor", role) as never);

  describe.each(roles)("when the actor is %s", (actor) => {
    it.each(roles)(`removes the message of a ${"%s"}: ${actor} → author`, async (author) => {
      actorIs(actor);
      message(author);
      const removal = await getMessageRemoval("actor", "msg", "s1", "c1");
      expect(removal !== null).toBe(allowed(actor, author));
      if (removal) expect(removal).toEqual({ own: false, authorUserId: "author" });
      expect(await canDeleteMessage("actor", "msg", "s1", "c1")).toBe(allowed(actor, author));
    });
  });

  it("always lets the author remove their own, whatever the role, and says it is their own", async () => {
    for (const role of roles) {
      actorIs(role);
      message(role, { userId: "actor" });
      expect(await getMessageRemoval("actor", "msg", "s1", "c1")).toEqual({ own: true, authorUserId: "actor" });
    }
  });

  it("lets an owner or a moderator remove a message nobody wrote any more, and a guest not", async () => {
    message(null);
    actorIs(OWNER);
    expect(await getMessageRemoval("actor", "msg", "s1")).toEqual({ own: false, authorUserId: null });
    actorIs(MODERATOR);
    expect(await getMessageRemoval("actor", "msg", "s1")).toEqual({ own: false, authorUserId: null });
    actorIs(GUEST);
    expect(await getMessageRemoval("actor", "msg", "s1")).toBeNull();
  });

  it("reaches only a message of this server and of the channel the route names", async () => {
    actorIs(OWNER);
    message(GUEST, { serverId: "s2" });
    expect(await getMessageRemoval("actor", "msg", "s1")).toBeNull();
    message(GUEST, { channelId: "c2" });
    expect(await getMessageRemoval("actor", "msg", "s1", "c1")).toBeNull();
    expect(await getMessageRemoval("actor", "msg", "s1", "c2")).not.toBeNull();
  });

  it("is refused to someone outside the server, and for a message that does not exist", async () => {
    message(GUEST);
    vi.mocked(prisma.member.findFirst).mockResolvedValue(null);
    expect(await getMessageRemoval("outsider", "msg", "s1")).toBeNull();
    actorIs(OWNER);
    vi.mocked(prisma.message.findUnique).mockResolvedValue(null);
    expect(await getMessageRemoval("actor", "gone", "s1")).toBeNull();
  });
});
