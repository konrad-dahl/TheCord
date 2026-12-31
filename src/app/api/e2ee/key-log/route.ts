import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { storedRateRefusal } from "@/lib/stored-limits";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { keyLogSchema } from "@/lib/e2ee-server/schemas";
import { KEY_LOG_DAY_RATE, KEY_LOG_START, WRITE_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isUniqueViolation, limited, num, serverError, unauthorized } from "@/lib/e2ee-server/access";


/**
 * Tells the person and everyone who shares a server with them that the log has a new entry. The entry is stored whether or not
 * they can be told: a page that misses it reads the log again when it next opens or reconnects.
 */
async function announceKeys(userId: string): Promise<void> {
  try {
    const mine = await prisma.member.findMany({ where: { userId }, select: { serverId: true } });
    const others = mine.length ? await prisma.member.findMany({ where: { serverId: { in: mine.map((m) => m.serverId) } }, select: { userId: true } }) : [];
    publishToUsers([userId, ...others.map((m) => m.userId)], { type: "e2ee.keys.changed", userId });
  } catch (error) {
    console.error("Failed to announce a changed key log:", error);
  }
}

/**
 * POST /api/e2ee/key-log { prevHash, entry }
 * Appends an entry to the caller's own key log. `prevHash` is the hash of the last entry the sender saw (32 zero bytes for the
 * first), and it must be the head: otherwise 409 with the head, so two devices appending at once do not both succeed (the
 * database also holds (userId, prevHash) unique). The server stores `entry` as bytes and chains it: hash = SHA-256(prevHash || entry).
 * The log is kept for good, so a person adds at most KEY_LOG_DAY_RATE entries a day (429). Answers 201 { seq, hash }.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("write", user.id, WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = keyLogSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const stale = async () => {
      const head = await prisma.e2eeKeyLogEntry.findFirst({ where: { userId: user.id }, orderBy: { seq: "desc" } });
      return NextResponse.json({ error: "The key log has moved on", head: encodeBytes(head?.hash ?? KEY_LOG_START) }, { status: 409 });
    };
    const head = await prisma.e2eeKeyLogEntry.findFirst({ where: { userId: user.id }, orderBy: { seq: "desc" } });
    if (!parsed.data.prevHash.equals(head?.hash ?? KEY_LOG_START)) return stale();
    const tooMany = await storedRateRefusal("e2ee-key-log", user.id, KEY_LOG_DAY_RATE);
    if (tooMany) return tooMany;

    const hash = createHash("sha256").update(parsed.data.prevHash).update(parsed.data.entry).digest();
    try {
      const row = await prisma.e2eeKeyLogEntry.create({ data: { userId: user.id, prevHash: parsed.data.prevHash, entry: parsed.data.entry, hash } });
      await announceKeys(user.id);
      return NextResponse.json({ seq: num(row.seq), hash: encodeBytes(hash) }, { status: 201 });
    } catch (error) {
      if (isUniqueViolation(error)) return stale();
      throw error;
    }
  } catch (error) {
    return serverError("POST /api/e2ee/key-log", error);
  }
});

