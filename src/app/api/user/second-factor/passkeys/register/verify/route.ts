import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { MAX_PASSKEYS, PASSKEY_NAME_MAX, relyingParty } from "@/lib/second-factor/config";
import { recordFactorChange, requestOrigin } from "@/lib/second-factor/events";
import { grantProof, requireFreshProof } from "@/lib/second-factor/gate";
import { consumeChallenge } from "@/lib/second-factor/store";
import { WebAuthnError, verifyRegistration } from "@/lib/second-factor/webauthn";
import { b64urlField, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

const bodySchema = z.object({
  name: z.string().trim().min(1, "Give the passkey a name").max(PASSKEY_NAME_MAX, `A name is at most ${PASSKEY_NAME_MAX} characters`),
  credential: z.object({
    id: b64urlField(1400),
    clientDataJSON: b64urlField(4000),
    attestationObject: b64urlField(16000),
    transports: z.array(z.string().max(20)).max(10).optional(),
    extensions: z.object({ prf: z.object({ enabled: z.boolean().optional() }).optional() }).optional(),
  }),
});

/**
 * POST /api/user/second-factor/passkeys/register/verify  { name, credential }
 * Checks the answer to the challenge of .../register/options (the challenge is used up by the first look, right or wrong;
 * the origin and the relying party id have to be TheCord's) and stores the passkey: credential id, public key, signature
 * counter, transports, the two backup flags, and whether the PRF extension was offered. Up to ten per person. For a
 * person with no factor yet the session gets its proof now: a passkey is made with user verification, which is a factor shown.
 * A person who already has one needs a proof younger than ten minutes here too (403 `reverification_required`), asked
 * before the challenge is used up, so the same answer can be sent again with the new proof.
 * 400 for a challenge that is gone or expired, 403 for a response that does not check out, 409 for a passkey that is
 * already registered or the tenth+1. Writes PASSKEY_ADDED (with the passkey's name) once it is stored; the first factor of a
 * person is collected with what follows it into one mail.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, session, hasFactor, refusal } = await getFactorUser(request.headers, { ownData: true });
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const stale = hasFactor ? await requireFreshProof(user, request.headers) : null;
  if (stale) return stale;
  const body = await readBody(request, bodySchema);
  if (!body.ok) return body.response;

  const now = new Date();
  const challenge = await consumeChallenge(user.id, "register", now);
  if (!challenge) return NextResponse.json({ error: "challenge_expired" }, { status: 400 });

  const rp = relyingParty();
  let registered;
  try {
    registered = verifyRegistration(body.data.credential, { challenge, origins: rp.origins, rpId: rp.id });
  } catch (error) {
    if (error instanceof WebAuthnError) return NextResponse.json({ error: "passkey_refused", reason: error.code }, { status: 403 });
    throw error;
  }

  if ((await prisma.passkey.count({ where: { userId: user.id } })) >= MAX_PASSKEYS) {
    return NextResponse.json({ error: "too_many_passkeys", max: MAX_PASSKEYS }, { status: 409 });
  }
  if (await prisma.passkey.findUnique({ where: { credentialId: registered.credentialId }, select: { id: true } })) {
    return NextResponse.json({ error: "passkey_exists" }, { status: 409 });
  }
  const created = await prisma.passkey.create({
    data: {
      userId: user.id,
      name: body.data.name,
      credentialId: registered.credentialId,
      publicKey: registered.publicKey,
      counter: BigInt(registered.counter),
      transports: registered.transports,
      deviceType: registered.deviceType,
      backedUp: registered.backedUp,
      prfEnabled: registered.prfEnabled,
    },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true, transports: true, backedUp: true, prfEnabled: true },
  });
  await recordFactorChange(user.id, "PASSKEY_ADDED", { origin: requestOrigin(request.headers), detail: created.name, setup: !hasFactor });
  if (!hasFactor) await grantProof(user, session, now.getTime());
  return NextResponse.json({ passkey: created }, { status: 201 });
}));
