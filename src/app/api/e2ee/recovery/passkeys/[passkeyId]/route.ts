import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { recoveryPasskeySchema } from "@/lib/e2ee-server/schemas";
import { RECOVERY_WRITE_RATE } from "@/lib/e2ee-server/limits";
import { verifierOf } from "@/lib/e2ee-server/recovery";
import { invalid, limited, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ passkeyId: string }>;
}

/**
 * PUT /api/e2ee/recovery/passkeys/[passkeyId] { wrap, proof }
 * Lets one of the caller's own passkeys (TheCord's WebAuthn credential, with the PRF extension) unlock the recovery: `wrap` is the
 * recovery key sealed in the browser under that passkey's PRF output and `proof` is derived from the same output, of which only
 * the SHA-256 is kept. Replaces an earlier wrap for the same passkey. Needs a recovery set up (409 `no_recovery`), a passkey that
 * offered the PRF extension (409 `passkey_without_prf`) and a proof of the second factor younger than ten minutes.
 */
export const PUT = guardMutation(withStorableParams(async function PUT(req: NextRequest, context: RouteContext) {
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

    const { passkeyId } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = recoveryPasskeySchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const passkey = await prisma.passkey.findFirst({ where: { id: passkeyId, userId: user.id }, select: { id: true, prfEnabled: true } });
    if (!passkey) return notFound("Passkey not found");
    if (!passkey.prfEnabled) return refuse("passkey_without_prf", 409);
    if (!(await prisma.e2eeRecovery.findUnique({ where: { userId: user.id }, select: { userId: true } }))) return refuse("no_recovery", 409);

    const data = { wrap: parsed.data.wrap, verifier: verifierOf(parsed.data.proof) };
    await prisma.e2eeRecoveryPasskey.upsert({ where: { userId_passkeyId: { userId: user.id, passkeyId } }, create: { userId: user.id, passkeyId, ...data }, update: data });
    return NextResponse.json({ passkeyId }, { status: 201 });
  } catch (error) {
    return serverError("PUT /api/e2ee/recovery/passkeys/[passkeyId]", error);
  }
}));

/**
 * DELETE /api/e2ee/recovery/passkeys/[passkeyId]
 * Takes the passkey's wrap away: it no longer unlocks the recovery. 404 when there was none.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const stale = await requireFreshProof(user, await headers());
    if (stale) return stale;

    const { passkeyId } = await context.params;
    const removed = await prisma.e2eeRecoveryPasskey.deleteMany({ where: { userId: user.id, passkeyId } });
    return removed.count === 1 ? NextResponse.json({ removed: true }) : notFound("No such wrap");
  } catch (error) {
    return serverError("DELETE /api/e2ee/recovery/passkeys/[passkeyId]", error);
  }
}));
