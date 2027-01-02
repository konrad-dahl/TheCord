import { prisma } from "@/lib/prisma";
import { MAX_BYTES_IN_ALL, MAX_BYTES_PER_SERVER, MAX_BYTES_PER_USER } from "@/lib/attachments";

/**
 * How many bytes of files a person, a server and everybody together hold. The totals are sums over the `Attachment` rows, read from the
 * database every time, so they cannot drift from the files: a row that goes (a deleted upload, a message, a channel, a
 * server, a conversation or an account, by the cascades) gives its bytes back with no bookkeeping of its own.
 */

/** The answers the budgets give; the Swedish text of each is in the dictionary's error list. */
export const USER_BUDGET_REACHED = "You have reached your limit for stored files. Delete some to upload more";
export const SERVER_BUDGET_REACHED = "This server has reached its limit for stored files";
export const DISK_ALMOST_FULL = "Uploads are paused because the server is almost out of disk space. Try again later";
export const FILES_FULL = "There is no room for more files in TheCord right now. Messages still work. Try again later";

export interface Usage {
  /** Bytes of every file this person uploaded. */
  user: number;
  /** Bytes of the files in this server's channels; null for a file in a conversation, which has no server. */
  server: number | null;
  /** Bytes of every file there is. */
  all: number;
}

/** The bytes in use by this person, by everybody and, for a channel's file, by its server. */
export async function storageUsed(uploaderId: string, serverId: string | null): Promise<Usage> {
  const [user, server, all] = await Promise.all([
    prisma.attachment.aggregate({ where: { uploaderId }, _sum: { size: true } }),
    serverId ? prisma.attachment.aggregate({ where: { channel: { serverId } }, _sum: { size: true } }) : null,
    prisma.attachment.aggregate({ _sum: { size: true } }),
  ]);
  return { user: user._sum.size ?? 0, server: server ? (server._sum.size ?? 0) : null, all: all._sum.size ?? 0 };
}

/** How many more bytes each budget takes, never below zero. */
export function remaining(used: Usage): { user: number; server: number; all: number } {
  return {
    user: Math.max(0, MAX_BYTES_PER_USER - used.user),
    server: used.server === null ? Infinity : Math.max(0, MAX_BYTES_PER_SERVER - used.server),
    all: Math.max(0, MAX_BYTES_IN_ALL - used.all),
  };
}

/** The refusal text for a file of `size` bytes that does not fit, or null when it fits. The person's own budget is told first, then the server's. */
export function budgetRefusal(used: Usage, size: number): string | null {
  const left = remaining(used);
  if (size > left.user) return USER_BUDGET_REACHED;
  if (size > left.server) return SERVER_BUDGET_REACHED;
  if (size > left.all) return FILES_FULL;
  return null;
}

/** The status of a refusal: 413 for the person's or the server's budget, 507 when there is no room for anybody's file. */
export const refusalStatus = (refusal: string): 413 | 507 => (refusal === FILES_FULL ? 507 : 413);

// The bytes that uploads on their way may still write, by the person who sends them: their rows do not exist yet, so the sums above do not
// see them. Held on globalThis like the locks below.
const globalForRoom = globalThis as unknown as { thecordUploadRoom?: Map<string, number> };
const onTheWay: Map<string, number> = (globalForRoom.thecordUploadRoom ??= new Map());

/** What is in use together with what uploads on their way may still write, so that many begun at once do not all find the same room. */
export function withUploadsOnTheWay(used: Usage, uploaderId: string): Usage {
  let all = used.all;
  for (const bytes of onTheWay.values()) all += bytes;
  return { ...used, user: used.user + (onTheWay.get(uploaderId) ?? 0), all };
}

/** Holds room for an upload that is about to be read. The answer gives the room back, and has to be called however the upload ends. */
export function holdRoom(uploaderId: string, bytes: number): () => void {
  onTheWay.set(uploaderId, (onTheWay.get(uploaderId) ?? 0) + bytes);
  return () => {
    const rest = (onTheWay.get(uploaderId) ?? 0) - bytes;
    if (rest > 0) onTheWay.set(uploaderId, rest);
    else onTheWay.delete(uploaderId);
  };
}

// One process serves the app (see docs/engineering.md), so a promise chain per key is enough to make "read the totals, then
// write the row" one step for the people and the server it is about. Held on globalThis like the other in-process state.
const globalForBudget = globalThis as unknown as { thecordBudgetLocks?: Map<string, Promise<unknown>> };
const tails: Map<string, Promise<unknown>> = (globalForBudget.thecordBudgetLocks ??= new Map());

/** Runs `work` after whatever else holds `key` in this process. */
export async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = tails.get(key) ?? Promise.resolve();
  const run = before.then(work, work);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/**
 * Runs `work` with this person's, this server's and everybody's totals held still against other uploads in this process, so one file
 * at a time is written into the books. The locks are always taken person first, then server, then everybody's, so two uploads cannot
 * wait on each other.
 */
export function withBudgetLock<T>(uploaderId: string, serverId: string | null, work: () => Promise<T>): Promise<T> {
  const all = () => withLock("all", work);
  const inner = serverId ? () => withLock(`server:${serverId}`, all) : all;
  return withLock(`user:${uploaderId}`, inner);
}
