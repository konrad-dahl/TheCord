import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CHALLENGE_TTL_MS, relyingParty } from "@/lib/second-factor/config";
import { issueChallenge } from "@/lib/second-factor/store";
import { unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/passkeys/authenticate/options
 * The options for navigator.credentials.get: a single-use challenge good for two minutes, and the person's own passkeys.
 * It is the first step of showing a passkey as the second factor (the second is POST .../verify with method "passkey"),
 * so it is open to a session that has no proof yet. 409 when the person has no passkey.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, refusal } = await getFactorUser(request.headers, { unproven: true, ownData: true });
  if (refusal) return refusal;
  if (!user) return unauthorized();

  const keys = await prisma.passkey.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
  if (keys.length === 0) return NextResponse.json({ error: "no_passkey" }, { status: 409 });
  const challenge = await issueChallenge(user.id, "assert", new Date());
  return NextResponse.json(
    {
      rpId: relyingParty().id,
      challenge,
      timeout: CHALLENGE_TTL_MS,
      userVerification: "required",
      allowCredentials: keys.map((key) => ({ type: "public-key", id: key.credentialId, transports: key.transports })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}));
