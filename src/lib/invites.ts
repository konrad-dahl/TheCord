import { nanoid } from "nanoid";
import { MemberRole, Prisma, type Invite, type JoinRequestStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { getBan } from "./moderation-db";
import { e2eeEnabled } from "./e2ee-server/flag";
import { announceWaiting } from "./join-waiting";
import { shownName } from "./sealed-names";

/**
 * Invites: a way into a server that expires, can be limited in uses and, on a server that asks for it, lands the person in a
 * list of join requests instead of in the server. The secret is the invite's `token`. It is in the fragment of the address
 * (/invite#<token>), which a browser does not send to a server, so Caddy's access log never holds it, and it reaches the app in
 * the body of a POST. Nothing here is in a path or a query. The model is `Invite` in prisma/schema.prisma.
 */

/** What an owner or a moderator picks the lifetime of a new link from, in seconds; the first is what they get when they pick nothing. */
export const INVITE_EXPIRIES = { "7d": 7 * 86_400, "1h": 3_600, "1d": 86_400, "30d": 30 * 86_400 } as const;
export type InviteExpiry = keyof typeof INVITE_EXPIRIES;
export const DEFAULT_INVITE_EXPIRY: InviteExpiry = "7d";
/** The most uses a link may be limited to. A link with no limit is the others' choice, not a very large number. */
export const MAX_INVITE_USES = 1000;
/** The length of a new token: 24 characters of 64, so a guess is hopeless; the codes of the first kind are 10 long and still redeem. */
export const INVITE_TOKEN_LENGTH = 24;

export const newInviteToken = (): string => nanoid(INVITE_TOKEN_LENGTH);

type Usable = Pick<Invite, "expiresAt" | "maxUses" | "uses" | "revokedAt">;

/** Whether an invite admits anyone now: not replaced, not expired, not used up. The one rule; every reader asks it. */
export function inviteUsable(invite: Usable, now: Date = new Date()): boolean {
  return invite.revokedAt === null && invite.expiresAt.getTime() > now.getTime() && (invite.maxUses === null || invite.uses < invite.maxUses);
}

/** What the people who may share a server's link are shown of it. `inviteCode` is the token, kept under the name the clients have. */
export interface InviteView {
  inviteCode: string;
  inviteExpiresAt: string;
  inviteMaxUses: number | null;
  inviteUses: number;
  /** The sealed card of the link, base64url, when it has one: from it a device of an owner or a moderator writes the whole link again. */
  invitePreview?: string;
}

export const toInviteView = (invite: Pick<Invite, "token" | "expiresAt" | "maxUses" | "uses"> & { preview?: Uint8Array | null }): InviteView => ({
  inviteCode: invite.token,
  inviteExpiresAt: invite.expiresAt.toISOString(),
  inviteMaxUses: invite.maxUses,
  inviteUses: invite.uses,
  ...(invite.preview ? { invitePreview: Buffer.from(invite.preview).toString("base64url") } : {}),
});

/** The newest invite of a server that still admits people, from the invites a query returned; null when there is none. */
export function pickLiveInvite<T extends Usable & Pick<Invite, "createdAt">>(invites: readonly T[] | undefined | null, now: Date = new Date()): T | null {
  return [...(invites ?? [])].filter((invite) => inviteUsable(invite, now)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
}

/** The link of a server for whoever may share it: the live invite's view, or `inviteCode: null` when none admits anyone now. */
export function inviteSummary(invites: readonly (Usable & Pick<Invite, "token" | "createdAt"> & { preview?: Uint8Array | null })[] | undefined | null, now: Date = new Date()): InviteView | { inviteCode: null; inviteExpiresAt: null; inviteMaxUses: null; inviteUses: 0 } {
  const live = pickLiveInvite(invites, now);
  return live ? toInviteView(live) : { inviteCode: null, inviteExpiresAt: null, inviteMaxUses: null, inviteUses: 0 };
}

/** The part of a query that reads a server's invites for pickLiveInvite: the ones not replaced and not expired, newest first. */
export const liveInvitesInclude = () => ({
  where: { revokedAt: null, expiresAt: { gt: new Date() } },
  orderBy: { createdAt: "desc" as const },
  take: 5,
});

/** What the owner or moderator picked for a new link, checked: the lifetime (a key of INVITE_EXPIRIES) and the use limit (null for none). */
export function inviteOptions(input: { expiresIn?: unknown; maxUses?: unknown } | null | undefined): { expiresAt: Date; maxUses: number | null } | null {
  const expiresIn = input?.expiresIn ?? DEFAULT_INVITE_EXPIRY;
  if (typeof expiresIn !== "string" || !Object.hasOwn(INVITE_EXPIRIES, expiresIn)) return null;
  const maxUses = input?.maxUses ?? null;
  if (maxUses !== null && (!Number.isInteger(maxUses) || (maxUses as number) < 1 || (maxUses as number) > MAX_INVITE_USES)) return null;
  return { expiresAt: new Date(Date.now() + INVITE_EXPIRIES[expiresIn as InviteExpiry] * 1000), maxUses: maxUses as number | null };
}

// ---------------------------------------------------------------------------------------------------------------------
// Redeeming
// ---------------------------------------------------------------------------------------------------------------------

/** What an invite says to the person who holds it, before they press join. Nothing is written. */
export type InvitePreview =
  | { state: "invalid" }
  | { state: "member"; serverId: string }
  | { state: "banned"; serverName: string; reason: string }
  | { state: "pending"; serverName: string; encrypted?: true; identity?: boolean; encryptedPreview?: string }
  | { state: "ok"; serverId: string; serverName: string; memberCount: number; needsApproval: boolean; encryptedPreview?: string };

export type InviteOutcome =
  | { outcome: "invalid" }
  | { outcome: "member"; serverId: string }
  | { outcome: "joined"; serverId: string }
  | { outcome: "pending"; serverName: string; encrypted?: true; identity?: boolean }
  | { outcome: "banned"; serverName: string; reason: string };

/** Which tokens the invite page and the join field take: what nanoid writes, at the lengths the first kind and this kind have. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

/**
 * Says, with "pending", that the person is let in by their identity (lib/e2ee/admission.ts), and whether they have set one up (`identity`):
 * without it there is nothing to approve, and the page leads there.
 */
async function byIdentity(userId: string): Promise<{ encrypted?: true; identity?: boolean }> {
  if (!e2eeEnabled()) return {};
  return { encrypted: true, identity: (await prisma.e2eeDevice.findFirst({ where: { userId, revokedAt: null }, select: { id: true } })) !== null };
}

async function findInvite(token: string) {
  if (!TOKEN_PATTERN.test(token)) return null;
  return prisma.invite.findUnique({
    where: { token },
    include: { server: { select: { id: true, name: true, nameSealed: true, requireApproval: true, _count: { select: { members: true } } } } },
  });
}

/** Reads what a token leads to, for the card the person sees. A token that does not work for any reason reads the same. */
export async function previewInvite(userId: string, token: string): Promise<InvitePreview> {
  const invite = await findInvite(token);
  if (!invite || !inviteUsable(invite)) return { state: "invalid" };
  const { server } = invite;
  const member = await prisma.member.findFirst({ where: { userId, serverId: server.id }, select: { id: true } });
  if (member) return { state: "member", serverId: server.id };
  // A link with a sealed card names the server to nobody who has only the link: the name is in the card, under a key in the fragment.
  // A server whose name is sealed holds its row's id as its name, which no answer gives as one (`shownName`), card or no card
  const sealed = e2eeEnabled() && invite.preview !== null && invite.preview !== undefined;
  const name = sealed ? "" : shownName(server);
  const ban = await getBan(userId, server.id);
  if (ban) return { state: "banned", serverName: name, reason: ban.reason };
  const waiting = await prisma.joinRequest.findUnique({ where: { serverId_userId: { serverId: server.id, userId } }, select: { id: true } });
  const card = sealed ? { encryptedPreview: Buffer.from(invite.preview!).toString("base64url") } : {};
  if (waiting) return { state: "pending", serverName: name, ...(await byIdentity(userId)), ...card };
  return {
    state: "ok",
    serverId: server.id,
    serverName: name,
    // 0 is "not said": the size of a server with a sealed name is not told to somebody who has only the link
    memberCount: sealed || server.nameSealed ? 0 : server._count.members,
    // With the encryption on every link needs an owner's or a moderator's approval: a leaked link yields a request and nothing more
    needsApproval: server.requireApproval || e2eeEnabled(),
    ...card,
  };
}

/**
 * Redeems a token for a person, the one place anyone is let in through an invite. The checks are the card's, again, because the
 * card is only a view: the invite has to work, a member just goes in, a banned account is not admitted, and on a server that
 * asks for approval the person is put in its list of join requests and not in the server (a person who was kicked has no
 * way round it; one who was refused is told they wait, so they learn nothing and ask nobody twice). A use is counted in the
 * same transaction as the membership or the request, by a write that only lands on an invite that still admits people,
 * so two presses at the limit cannot both get in.
 */
export async function redeemInvite(userId: string, token: string): Promise<InviteOutcome> {
  const invite = await findInvite(token);
  if (!invite || !inviteUsable(invite)) return { outcome: "invalid" };
  const { server } = invite;
  // As in the preview: the name of the card, or of a sealed server, is not the server's to give
  const name = e2eeEnabled() && invite.preview ? "" : shownName(server);

  const member = await prisma.member.findFirst({ where: { userId, serverId: server.id }, select: { id: true } });
  if (member) return { outcome: "member", serverId: server.id };
  const ban = await getBan(userId, server.id);
  if (ban) return { outcome: "banned", serverName: name, reason: ban.reason };
  const waiting = await prisma.joinRequest.findUnique({ where: { serverId_userId: { serverId: server.id, userId } }, select: { id: true } });
  if (waiting) return { outcome: "pending", serverName: name, ...(await byIdentity(userId)) };

  try {
    const outcome = await prisma.$transaction(async (tx): Promise<InviteOutcome> => {
      const now = new Date();
      const counted = await tx.invite.updateMany({
        where: {
          id: invite.id,
          revokedAt: null,
          expiresAt: { gt: now },
          ...(invite.maxUses === null ? {} : { uses: { lt: invite.maxUses } }),
        },
        data: { uses: { increment: 1 } },
      });
      if (counted.count === 0) return { outcome: "invalid" };
      if (server.requireApproval || e2eeEnabled()) {
        await tx.joinRequest.create({ data: { serverId: server.id, userId } });
        return { outcome: "pending", serverName: name };
      }
      await tx.member.create({ data: { userId, serverId: server.id, role: MemberRole.GUEST } });
      return { outcome: "joined", serverId: server.id };
    });
    if (outcome.outcome !== "pending") return outcome;
    // The person can only wait: whoever can let them in is told
    await announceWaiting(server.id);
    return { ...outcome, ...(await byIdentity(userId)) };
  } catch (error) {
    // Two presses that overlap (two tabs, a replayed request) both pass the checks above; the unique index on the
    // membership or on the request lets one win. The transaction of the other is rolled back, its use with it.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const joined = await prisma.member.findFirst({ where: { userId, serverId: server.id }, select: { id: true } });
      return joined ? { outcome: "member", serverId: server.id } : { outcome: "pending", serverName: name, ...(await byIdentity(userId)) };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The list of join requests
// ---------------------------------------------------------------------------------------------------------------------

/** One person waiting, as the owners and moderators read the list: the public shape, never an address. */
export interface PendingRequest {
  userId: string;
  name: string;
  avatarId: string | null;
  requestedAt: string;
}

export type JoinDecision = "accept" | "refuse";

/**
 * Decides a request of a server: accepting makes the person a guest (a ban stands in the way, as it does at the door) and
 * removes the request; refusing keeps the row as REFUSED, which still reads to the person as waiting. Returns null when there
 * is no pending request of that person here (the route answers 404). Whoever may decide is the route's check.
 */
export async function decideJoinRequest(
  serverId: string,
  userId: string,
  decision: JoinDecision,
  decidedById: string,
): Promise<{ status: "accepted" | "refused" | "banned" } | null> {
  const request = await prisma.joinRequest.findUnique({ where: { serverId_userId: { serverId, userId } } });
  if (!request || request.status !== ("PENDING" satisfies JoinRequestStatus)) return null;
  if (decision === "refuse") {
    const changed = await prisma.joinRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: { status: "REFUSED", decidedById, decidedAt: new Date() },
    });
    if (changed.count === 0) return null;
    await announceWaiting(serverId);
    return { status: "refused" };
  }
  if (await getBan(userId, serverId)) return { status: "banned" };
  try {
    const accepted = await prisma.$transaction(async (tx) => {
      const gone = await tx.joinRequest.deleteMany({ where: { id: request.id, status: "PENDING" } });
      if (gone.count === 0) return false;
      await tx.member.create({ data: { userId, serverId, role: MemberRole.GUEST } });
      return true;
    });
    if (!accepted) return null;
    await announceWaiting(serverId);
    return { status: "accepted" };
  } catch (error) {
    // The person is a member already: the request is removed all the same, and the answer is the same
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      await prisma.joinRequest.deleteMany({ where: { id: request.id } });
      await announceWaiting(serverId);
      return { status: "accepted" };
    }
    throw error;
  }
}
