import type { Prisma, User } from "@prisma/client";
import { NextResponse } from "next/server";

/**
 * Whoever runs the site can suspend an account that breaks the terms, and lift it again: scripts/suspend-account.mjs writes
 * the row (docs/suspending-an-account.md) and the app only reads it. The rule is written once, here: an account is suspended
 * from `suspendedAt` until `suspendedUntil`, or until it is lifted when there is no end. An end that has passed lifts it by
 * comparison, so nothing has to run at that time. Deleting the account does not end it (src/lib/suspension-after-deletion.ts).
 *
 * What a suspended person gets is decided where the person is read, in src/lib/auth.ts: they are no user there, on the site
 * and on the chat origin alike, so every page and route refuses them, but for the few that hand them their own data (the
 * export, the two deletions and the second factor those ask for). What does not pass that gate is ended by
 * src/lib/suspension-watch.ts (open streams, a call) and left out by src/lib/e2ee-server/push.ts (push alerts).
 */

type Standing = Pick<User, "suspendedAt" | "suspendedUntil">;

/** A suspension as the person reads it; `id` is the account's, which they give when they object. */
export type Suspension = Pick<User, "id" | "suspendedAt" | "suspendedUntil" | "suspensionReason">;

/** Whether the account is suspended now. */
export function isSuspended(user: Standing, now: Date = new Date()): boolean {
  if (!user.suspendedAt) return false;
  return !user.suspendedUntil || user.suspendedUntil > now;
}

/** The same rule as a filter: the accounts that are suspended now. */
export const suspendedWhere = (now: Date = new Date()) =>
  ({ suspendedAt: { not: null }, OR: [{ suspendedUntil: null }, { suspendedUntil: { gt: now } }] }) satisfies Prisma.UserWhereInput;

/** The 403 every route answers to a suspended person. The reason is on the pages, in the person's language around it, and not here. */
export const suspendedRefusal = (): NextResponse => NextResponse.json({ error: "account_suspended" }, { status: 403 });
