import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CHALLENGE_TTL_MS, MAX_PASSKEYS, relyingParty } from "@/lib/second-factor/config";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { issueChallenge } from "@/lib/second-factor/store";
import { COSE_ES256, COSE_RS256, b64u } from "@/lib/second-factor/webauthn";
import { accountLabel, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/passkeys/register/options
 * The options for navigator.credentials.create: the relying party (the host name of TheCord), the person (a handle made
 * from their id, and their name, never their email), a single-use challenge good for two minutes, the passkeys they
 * already have (so one device is not registered twice), user verification required, no attestation, and the PRF extension
 * asked for (whether the authenticator offers it is recorded at registration; its output is not used yet).
 * A person who already has a factor needs a proof of it younger than ten minutes (403 `reverification_required`): a passkey
 * is a lasting way in, and a session left open is not enough to add one. 409 `too_many_passkeys` at ten.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, hasFactor, refusal } = await getFactorUser(request.headers, { save: true, ownData: true });
  if (refusal) return refusal;
  if (!user) return unauthorized();
  // The first factor has no earlier one to prove
  const stale = hasFactor ? await requireFreshProof(user, request.headers) : null;
  if (stale) return stale;

  const existing = await prisma.passkey.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
  if (existing.length >= MAX_PASSKEYS) return NextResponse.json({ error: "too_many_passkeys", max: MAX_PASSKEYS }, { status: 409 });

  const rp = relyingParty();
  const challenge = await issueChallenge(user.id, "register", new Date());
  return NextResponse.json(
    {
      rp: { id: rp.id, name: rp.name },
      user: { id: b64u(createHash("sha256").update(user.id).digest()), name: accountLabel(user), displayName: accountLabel(user) },
      challenge,
      pubKeyCredParams: [
        { type: "public-key", alg: COSE_ES256 },
        { type: "public-key", alg: COSE_RS256 },
      ],
      timeout: CHALLENGE_TTL_MS,
      attestation: "none",
      excludeCredentials: existing.map((key) => ({ type: "public-key", id: key.credentialId, transports: key.transports })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: {} },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}));
