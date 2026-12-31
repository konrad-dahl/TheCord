#!/usr/bin/env node
// Suspends an account that breaks the terms, and lifts a suspension. The manual is docs/suspending-an-account.md.
//
//   node scripts/suspend-account.mjs suspend <user id> --reason "<what the person reads>" [--days <n>]
//   node scripts/suspend-account.mjs lift <user id>
//
// It signs in with DATABASE_URL and wants the owner of the tables there, the account whose statements the database logs; the
// app's own account is refused. The change, its entry in SuspensionEntry and the line in the person's security log are written
// in one transaction, or none of them is. It reads no address and no name, and prints neither.
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `usage:
  node scripts/suspend-account.mjs suspend <user id> --reason "<what the person reads>" [--days <n>]
  node scripts/suspend-account.mjs lift <user id>`;

export const MAX_REASON = 500;
export const MAX_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Something the operator got wrong: said in one line, with nothing written. */
export class Refused extends Error {}

/** What the command line asks for. Throws `Refused` for anything it does not understand. */
export function readArguments(argv) {
  const [action, userId, ...rest] = argv;
  if (action !== "suspend" && action !== "lift") throw new Refused(USAGE);
  if (!userId || userId.startsWith("-")) throw new Refused(`the user id is missing\n${USAGE}`);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    if (action !== "suspend" || !["--reason", "--days"].includes(name) || name in options) throw new Refused(`unexpected: ${name}\n${USAGE}`);
    if (rest[i + 1] === undefined) throw new Refused(`${name} has no value\n${USAGE}`);
    options[name] = rest[i + 1];
  }
  if (action === "lift") return { action, userId };

  const reason = (options["--reason"] ?? "").replace(/\s+/g, " ").trim();
  if (!reason) throw new Refused("a suspension needs a reason: the person reads it");
  if (reason.length > MAX_REASON) throw new Refused(`the reason is ${reason.length} characters, at most ${MAX_REASON} fit`);
  if (/\S@\S/.test(reason)) throw new Refused("the reason holds an email address: leave it out, the reason is kept");
  let days = null;
  if (options["--days"] !== undefined) {
    days = Number(options["--days"]);
    if (!/^\d+$/.test(options["--days"]) || days < 1 || days > MAX_DAYS) throw new Refused(`--days is a whole number from 1 to ${MAX_DAYS}`);
  }
  return { action, userId, reason, days };
}

const isSuspended = (row, now) => row.suspendedAt !== null && (row.suspendedUntil === null || row.suspendedUntil > now);

async function findRow(tx, userId) {
  const row = await tx.user.findUnique({ where: { id: userId }, select: { id: true, suspendedAt: true, suspendedUntil: true } });
  if (!row) throw new Refused("no account has that id (it is the id in the User table, not the one at Clerk)");
  return row;
}

/** Suspends the account, or gives a suspension that is running a new reason and end. Returns when it ends, or null for no end. */
export function suspend(db, { userId, reason, days }, now = new Date()) {
  return db.$transaction(async (tx) => {
    const row = await findRow(tx, userId);
    const until = days === null ? null : new Date(now.getTime() + days * DAY_MS);
    // One that is running keeps the day it began
    const since = isSuspended(row, now) ? row.suspendedAt : now;
    await tx.user.update({ where: { id: row.id }, data: { suspendedAt: since, suspendedUntil: until, suspensionReason: reason }, select: { id: true } });
    await tx.suspensionEntry.create({ data: { userId: row.id, action: "SUSPENDED", reason, until, createdAt: now } });
    await tx.securityEvent.create({ data: { userId: row.id, kind: "ACCOUNT_SUSPENDED", createdAt: now } });
    return until;
  });
}

/** Lifts a suspension that is running, that of an account its person has deleted since included. */
export function lift(db, { userId }, now = new Date()) {
  return db.$transaction(async (tx) => {
    const { count } = await tx.suspensionAfterDeletion.deleteMany({ where: { id: userId, suspendedUntil: { gt: now } } });
    if (count > 0) {
      // Nobody has this id any more, so the entry names nobody, as the older ones of this account do
      await tx.suspensionEntry.create({ data: { userId: null, action: "LIFTED", createdAt: now } });
      return;
    }
    const row = await findRow(tx, userId);
    if (!isSuspended(row, now)) throw new Refused("that account is not suspended now: nothing was changed");
    await tx.user.update({ where: { id: row.id }, data: { suspendedAt: null, suspendedUntil: null, suspensionReason: null }, select: { id: true } });
    await tx.suspensionEntry.create({ data: { userId: row.id, action: "LIFTED", createdAt: now } });
    await tx.securityEvent.create({ data: { userId: row.id, kind: "ACCOUNT_RESTORED", createdAt: now } });
  });
}

/** Refuses every database account but the one that owns the tables: its statements are the ones that are logged. */
export async function requireOwner(db) {
  const [answer] = await db.$queryRaw`SELECT tableowner = current_user AS owner FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'User'`;
  if (!answer?.owner) throw new Refused("DATABASE_URL has to name the database account that owns the tables, not the app's own");
}

async function main() {
  const asked = readArguments(process.argv.slice(2));
  if (!process.env.DATABASE_URL) throw new Refused("DATABASE_URL is not set");
  // The schema names both; they are the same database
  process.env.DIRECT_URL ??= process.env.DATABASE_URL;
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    await requireOwner(db);
    if (asked.action === "lift") {
      await lift(db, asked);
      console.log(`lifted: ${asked.userId}. The person can use TheCord again from their next request`);
    } else {
      const until = await suspend(db, asked);
      console.log(`suspended: ${asked.userId}, ${until ? `until ${until.toISOString()}` : "until it is lifted"}. Open connections and a call end within half a minute`);
    }
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Refused ? error.message : `failed, nothing was changed: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
