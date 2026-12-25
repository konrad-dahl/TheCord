import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { grantProof } from "@/lib/second-factor/gate";
import { recordFactorChange, requestOrigin } from "@/lib/second-factor/events";
import { checkCode, confirmTotp } from "@/lib/second-factor/store";
import { codeFailure, codeSchema, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/totp/confirm  { code }
 * Turns the authenticator app on once a code from it is right, and answers with the ten single-use backup codes
 * `{ backupCodes }`. This is the only time they are shown; only a keyed hash of each is kept. For a person who had no
 * factor, the session gets its proof now (they have just shown one). Wrong codes count toward the lock (five, then fifteen minutes).
 * 409 `already_enabled` when the app is on already: it changes nothing and gives no codes. The turn-on is the event: the log gets
 * SECOND_FACTOR_ADDED and BACKUP_CODES_REGENERATED, told in one mail, and a first set-up is collected with what follows it
 * (lib/second-factor/events.ts). A wrong code writes nothing here.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, session, hasFactor, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const body = await readBody(request, codeSchema);
  if (!body.ok) return body.response;

  const now = new Date();
  const origin = requestOrigin(request.headers);
  const result = await checkCode(user.id, body.data.code, now, { allowPending: true, backup: false, origin });
  if (!result.ok) return codeFailure(result, now);
  const backupCodes = await confirmTotp(user.id, now);
  if (!backupCodes) return NextResponse.json({ error: "already_enabled" }, { status: 409 });
  await recordFactorChange(user.id, ["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED"], { origin, setup: !hasFactor });
  if (!hasFactor) await grantProof(user, session, now.getTime());
  return NextResponse.json({ backupCodes }, { headers: { "Cache-Control": "no-store" } });
}));
