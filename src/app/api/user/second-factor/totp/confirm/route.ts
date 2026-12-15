import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { grantProof } from "@/lib/second-factor/gate";
import { checkCode, confirmTotp } from "@/lib/second-factor/store";
import { codeFailure, codeSchema, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/totp/confirm  { code }
 * Turns the authenticator app on once a code from it is right, and answers with the ten single-use backup codes
 * `{ backupCodes }`. This is the only time they are shown; only a keyed hash of each is kept. For a person who had no
 * factor, the session gets its proof now (they have just shown one). Wrong codes count toward the lock (five, then fifteen minutes).
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, session, hasFactor, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const body = await readBody(request, codeSchema);
  if (!body.ok) return body.response;

  const now = new Date();
  const result = await checkCode(user.id, body.data.code, now, { allowPending: true, backup: false });
  if (!result.ok) return codeFailure(result, now);
  const backupCodes = await confirmTotp(user.id, now);
  if (!hasFactor) await grantProof(user, session, now.getTime());
  return NextResponse.json({ backupCodes }, { headers: { "Cache-Control": "no-store" } });
}));
