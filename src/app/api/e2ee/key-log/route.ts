import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { keyLogSchema } from "@/lib/e2ee-server/schemas";
import { KEY_LOG_START, WRITE_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isUniqueViolation, limited, num, serverError, unauthorized } from "@/lib/e2ee-server/access";


/**
 * POST /api/e2ee/key-log { prevHash, entry }
 * Appends an entry to the caller's own key log. `prevHash` is the hash of the last entry the sender saw (32 zero bytes for the
 * first), and it must be the head: otherwise 409 with the head, so two devices appending at once do not both succeed (the
 * database also holds (userId, prevHash) unique). The server stores `entry` as bytes and chains it: hash = SHA-256(prevHash || entry).
 * Answers 201 { seq, hash }.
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

    const hash = createHash("sha256").update(parsed.data.prevHash).update(parsed.data.entry).digest();
    try {
      const row = await prisma.e2eeKeyLogEntry.create({ data: { userId: user.id, prevHash: parsed.data.prevHash, entry: parsed.data.entry, hash } });
      return NextResponse.json({ seq: num(row.seq), hash: encodeBytes(hash) }, { status: 201 });
    } catch (error) {
      if (isUniqueViolation(error)) return stale();
      throw error;
    }
  } catch (error) {
    return serverError("POST /api/e2ee/key-log", error);
  }
});

