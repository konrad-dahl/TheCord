import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { grantProof } from "@/lib/second-factor/gate";
import { relyingParty } from "@/lib/second-factor/config";
import { requestOrigin } from "@/lib/second-factor/events";
import { checkCode, consumeChallenge } from "@/lib/second-factor/store";
import { WebAuthnError, verifyAssertion } from "@/lib/second-factor/webauthn";
import { b64urlField, codeFailure, codeSchema, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

const bodySchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("code") }).extend(codeSchema.shape),
  z.object({
    method: z.literal("passkey"),
    credential: z.object({
      id: b64urlField(1400),
      clientDataJSON: b64urlField(4000),
      authenticatorData: b64urlField(4000),
      signature: b64urlField(2000),
    }),
  }),
]);

/**
 * POST /api/user/second-factor/verify
 * Shows the second factor for this Clerk session: a code from the authenticator app or a backup code
 * `{ method: "code", code }`, or a passkey's signature over the challenge the last
 * POST .../passkeys/authenticate/options handed out `{ method: "passkey", credential }`. On success the response sets
 * the proof cookie (signed, HTTP-only, bound to the Clerk session id) and the session may use the app; it is also how a
 * stale proof is refreshed before a destructive action is retried.
 * 429 when the factor is locked (five wrong codes, fifteen minutes), 403 for a wrong code or a refused passkey,
 * 409 when the person has no factor of that kind. Open to a session with no proof yet: it is what gives one. A backup code
 * that gets a person in, and the lock after the fifth wrong code, are written to the security log and mailed (in the store).
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, session, hasFactor, refusal } = await getFactorUser(request.headers, { unproven: true, ownData: true });
  if (refusal) return refusal;
  if (!user) return unauthorized();
  if (!hasFactor) return NextResponse.json({ error: "no_factor" }, { status: 409 });

  const body = await readBody(request, bodySchema);
  if (!body.ok) return body.response;
  const now = new Date();

  if (body.data.method === "code") {
    const result = await checkCode(user.id, body.data.code, now, { origin: requestOrigin(request.headers) });
    if (!result.ok) return codeFailure(result, now);
  } else {
    const { credential } = body.data;
    const challenge = await consumeChallenge(user.id, "assert", now);
    if (!challenge) return NextResponse.json({ error: "challenge_expired" }, { status: 400 });
    const stored = await prisma.passkey.findFirst({ where: { userId: user.id, credentialId: credential.id } });
    if (!stored) return NextResponse.json({ error: "passkey_unknown" }, { status: 403 });
    const rp = relyingParty();
    try {
      const result = verifyAssertion(credential, { publicKey: stored.publicKey, counter: Number(stored.counter) }, { challenge, origins: rp.origins, rpId: rp.id });
      await prisma.passkey.update({ where: { id: stored.id }, data: { counter: BigInt(result.counter), backedUp: result.backedUp, lastUsedAt: now } });
    } catch (error) {
      if (error instanceof WebAuthnError) return NextResponse.json({ error: "passkey_refused", reason: error.code }, { status: 403 });
      throw error;
    }
  }

  await grantProof(user, session, now.getTime());
  return NextResponse.json({ ok: true });
}));
