import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { recoverySchema } from "@/lib/e2ee-server/schemas";
import { RECOVERY_WRITE_RATE } from "@/lib/e2ee-server/limits";
import { verifierOf } from "@/lib/e2ee-server/recovery";
import { invalid, limited, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/recovery
 * Where the caller's recovery stands, without a byte of it: { enrolled, acknowledgedAt, lockedUntil, passkeys: [{ passkeyId, credentialId }] }.
 * `lockedUntil` is set while the blob is locked by wrong proofs. Needs no proof of the second factor beyond the gate.
 */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const row = await prisma.e2eeRecovery.findUnique({ where: { userId: user.id }, select: { acknowledgedAt: true, lockedUntil: true } });
    const wraps = row ? await prisma.e2eeRecoveryPasskey.findMany({ where: { userId: user.id }, select: { passkeyId: true } }) : [];
    // the credential id is what the browser asks a passkey for; the id of the row is what the routes of the recovery name
    const keys = wraps.length > 0 ? await prisma.passkey.findMany({ where: { userId: user.id, id: { in: wraps.map((w) => w.passkeyId) } }, select: { id: true, credentialId: true } }) : [];
    const now = new Date();
    return NextResponse.json({
      enrolled: row !== null,
      acknowledgedAt: row?.acknowledgedAt.toISOString() ?? null,
      lockedUntil: row?.lockedUntil && row.lockedUntil > now ? row.lockedUntil.toISOString() : null,
      passkeys: keys.map((k) => ({ passkeyId: k.id, credentialId: k.credentialId })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/recovery", error);
  }
}

/**
 * POST /api/e2ee/recovery { blob, proof, acknowledged: true }
 * Stores the secret-storage blob a browser sealed under a new recovery key, with the SHA-256 of the proof that releases it, or
 * replaces the one there is (a new recovery key: the passkey wraps of the old key go, and the lock and the wrong tries are cleared).
 * `acknowledged` must be the literal true: the person has been told, and has confirmed, that losing every device and the key loses
 * the history; without it the answer is 400 `acknowledgement_required` and nothing is stored. Needs a proof of the second factor
 * younger than ten minutes (403 `reverification_required`). The server cannot open the blob.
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
    const slow = limited("recovery-write", user.id, RECOVERY_WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = recoverySchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const now = new Date();
    const data = { blob: parsed.data.blob, verifier: verifierOf(parsed.data.proof), acknowledgedAt: now, failedAttempts: 0, lockedUntil: null, updatedAt: now };
    await prisma.$transaction(async (tx) => {
      await tx.e2eeRecovery.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
      await tx.e2eeRecoveryPasskey.deleteMany({ where: { userId: user.id } });
    });
    return NextResponse.json({ enrolled: true, acknowledgedAt: now.toISOString() }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/recovery", error);
  }
});
