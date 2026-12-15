import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { recoveryReleaseSchema } from "@/lib/e2ee-server/schemas";
import { RECOVERY_RATE } from "@/lib/e2ee-server/limits";
import { rightProof, sameVerifier, takeAttempt, verifierOf, wrongProof } from "@/lib/e2ee-server/recovery";
import { invalid, limited, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

const locked = (retryAt: Date, now: Date) => {
  const seconds = Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000));
  return NextResponse.json({ error: "locked", retryAt: retryAt.toISOString(), retryAfterSeconds: seconds }, { status: 429, headers: { "Retry-After": String(seconds) } });
};

/**
 * POST /api/e2ee/recovery/blob { proof, passkeyId? }
 * Releases the secret-storage blob to whoever shows the proof of the recovery key (or, with `passkeyId`, the proof of that passkey's
 * PRF output; the wrap of the recovery key comes with it). Four things stand in front of it, in this order: the session's proof of
 * the second factor younger than ten minutes (403 `reverification_required`), a rate limit on requests (429), the lock (429
 * `locked` with the time it ends: ten wrong proofs lock the blob for a day, and while it is locked even a right one is refused) and the proof
 * itself (403 `invalid_proof`). Each try is counted before the proof is looked at, so requests made at the same moment get no more than
 * ten looks between them; a right proof clears the count. { blob, wrap?, acknowledgedAt }.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const stale = await requireFreshProof(user, await headers());
    if (stale) return stale;
    const slow = limited("recovery-release", user.id, RECOVERY_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = recoveryReleaseSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const now = new Date();
    const taken = await takeAttempt(user.id, now);
    if (!taken.ok) return taken.reason === "locked" ? locked(taken.retryAt, now) : notFound("There is no recovery set up");

    const row = await prisma.e2eeRecovery.findUnique({ where: { userId: user.id } });
    if (!row) return notFound("There is no recovery set up");
    const shown = verifierOf(parsed.data.proof);
    let wrap: Buffer | null = null;
    let match: boolean;
    if (parsed.data.passkeyId) {
      const passkey = await prisma.e2eeRecoveryPasskey.findFirst({ where: { userId: user.id, passkeyId: parsed.data.passkeyId } });
      match = passkey !== null && sameVerifier(passkey.verifier, shown);
      if (passkey && match) wrap = Buffer.from(passkey.wrap);
    } else {
      match = sameVerifier(row.verifier, shown);
    }
    if (!match) {
      const until = await wrongProof(user.id, now);
      return until ? locked(until, now) : refuse("invalid_proof", 403);
    }
    await rightProof(user.id);
    return NextResponse.json({ blob: encodeBytes(row.blob), ...(wrap ? { wrap: encodeBytes(wrap) } : {}), acknowledgedAt: row.acknowledgedAt.toISOString() });
  } catch (error) {
    return serverError("POST /api/e2ee/recovery/blob", error);
  }
});
