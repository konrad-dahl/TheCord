import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { beginTotp } from "@/lib/second-factor/store";
import { otpauthUrl, spacedSecret } from "@/lib/second-factor/totp";
import { qrSvg } from "@/lib/second-factor/qr";
import { accountLabel, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/totp/setup
 * Starts enrolling an authenticator app: makes a new secret, keeps it sealed and unconfirmed, and answers with what the
 * person scans or types in: `{ secret, spacedSecret, otpauthUrl, qrSvg }`. Nothing is on until POST .../totp/confirm
 * has seen a right code. Asking again before that replaces the secret. 409 `already_enabled` once it is on (turn it off first).
 * A person with no factor yet may call it (it is how they enrol); one who has a factor needs a proof of it younger than ten
 * minutes (403 `reverification_required`): an authenticator app is a lasting way in, and a session left open is not enough to add one.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, hasFactor, refusal } = await getFactorUser(request.headers, { save: true, ownData: true });
  if (refusal) return refusal;
  if (!user) return unauthorized();
  // The first factor has no earlier one to prove
  const stale = hasFactor ? await requireFreshProof(user, request.headers) : null;
  if (stale) return stale;

  const begun = await beginTotp(user.id);
  if (!begun) return NextResponse.json({ error: "already_enabled" }, { status: 409 });
  const url = otpauthUrl(begun.secret, accountLabel(user));
  return NextResponse.json({ secret: begun.secret, spacedSecret: spacedSecret(begun.secret), otpauthUrl: url, qrSvg: qrSvg(url) }, { headers: { "Cache-Control": "no-store" } });
}));
