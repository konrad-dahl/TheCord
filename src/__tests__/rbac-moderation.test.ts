// The permission ladder in rbac.ts, for every pair of roles: the same rule for a kick, a ban and a time-out. Nobody acts on an equal or a higher role, never on themselves, never across servers.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberRole } from "@prisma/client";
import { canBanMember, canKickMember, canTimeoutMember, resolveMemberAction } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    member: { findFirst: vi.fn(), findUnique: vi.fn() },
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
