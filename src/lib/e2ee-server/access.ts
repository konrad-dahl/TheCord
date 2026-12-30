import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateRefusal, type RateRule } from "@/lib/limits";
import { readableBy } from "./removal";

/** `{ error }` with a status: the shape every route answers a refusal in. */
export const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });
export const unauthorized = () => refuse("Unauthorized", 401);
export const notFound = (what = "Not found") => refuse(what, 404);

/** Rate limit of one person under a named rule; null when the call may go on, otherwise the 429 to send. */
export const limited = (bucket: string, userId: string, rule: RateRule) => rateRefusal(`e2ee:${bucket}`, userId, rule);

/** The first message of a zod failure, as a 400. */
export const invalid = (error: { issues: { message: string }[] }) => refuse(error.issues[0]?.message ?? "Invalid request", 400);

/** A device of this person that is not revoked, or null. A device of someone else is the same as no device. */
export async function liveDevice(userId: string, deviceId: string) {
  return prisma.e2eeDevice.findFirst({ where: { id: deviceId, userId, revokedAt: null } });
}

/** Whether the person is a member of the server. */
export async function isServerMember(userId: string, serverId: string): Promise<boolean> {
  return (await prisma.member.findFirst({ where: { userId, serverId }, select: { id: true } })) !== null;
}

/** Whether two people are members of one server (or are the same person): what lets one read the other's devices and key log. */
export async function sharesServer(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const mine = await prisma.member.findMany({ where: { userId: a }, select: { serverId: true } });
  if (mine.length === 0) return false;
  return (await prisma.member.findFirst({ where: { userId: b, serverId: { in: mine.map((m) => m.serverId) } }, select: { id: true } })) !== null;
}

/**
 * Whether one person may read another's key log: those who share a server, and an owner or a moderator of a server the other asks to
 * join, whose device shows whom they are about to let in by the key in it. A request that was refused gives nobody that.
 */
export async function mayReadKeyLog(reader: string, userId: string): Promise<boolean> {
  if (await sharesServer(reader, userId)) return true;
  const asked = await prisma.joinRequest.findMany({ where: { userId, status: "PENDING" }, select: { serverId: true } });
  if (asked.length === 0) return false;
  return (await prisma.member.findFirst({ where: { userId: reader, serverId: { in: asked.map((r) => r.serverId) }, role: { in: ["OWNER", "MODERATOR"] } }, select: { id: true } })) !== null;
}

/**
 * The group, for a person who is allowed to read it: one of their devices is in it and, when the group belongs to a server,
 * they are still a member of that server and, when it is the group of a private channel, still listed on the channel (a person
 * who was removed from the server or taken off the list is shut out at once, before any commit has taken their devices out of
 * the tree: see removal.ts). Null for anyone else, which the routes answer as 404, so a group's id says nothing.
 */
export async function groupFor(userId: string, groupId: string) {
  return prisma.e2eeGroup.findFirst({ where: { id: groupId, ...readableBy(userId) } });
}

/** The numbers of a group as JSON: epochs and sequence numbers stay far below 2^53. */
export const num = (value: bigint | number): number => Number(value);

/** A whole number from a query string, between 0 and `max`; `fallback` when it is absent, null when it is not a number. */
export function queryInt(url: URL, name: string, fallback: number, max: number): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,15}$/.test(raw)) return null;
  return Math.min(Number(raw), max);
}

/** Whether Prisma refused a write for a value that must be unique. */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

/** What a route logs and answers when something it did not expect went wrong. */
export function serverError(label: string, error: unknown): NextResponse {
  console.error(`${label} error:`, error);
  return refuse("Internal server error", 500);
}

/** Thrown inside a transaction to roll it back and answer with `response`. */
export class Refused extends Error {
  constructor(readonly response: NextResponse) {
    super("refused");
  }
}
