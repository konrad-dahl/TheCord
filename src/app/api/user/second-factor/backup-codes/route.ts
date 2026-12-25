import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { recordFactorChange, requestOrigin } from "@/lib/second-factor/events";
import { checkCode, factorStatus, replaceBackupCodes } from "@/lib/second-factor/store";
import { codeFailure, codeSchema, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/backup-codes  { code }
 * Replaces the backup codes with ten new ones, shown once, and the old ones stop working. Needs a fresh code in the
 * body, as turning the app off does. 409 when the authenticator app is not on (the codes belong to it). Writes
 * BACKUP_CODES_REGENERATED once the new codes are stored.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const body = await readBody(request, codeSchema);
  if (!body.ok) return body.response;

  if (!(await factorStatus(user.id)).totp) return NextResponse.json({ error: "no_authenticator" }, { status: 409 });
  const now = new Date();
  const origin = requestOrigin(request.headers);
  const result = await checkCode(user.id, body.data.code, now, { origin });
  if (!result.ok) return codeFailure(result, now);
  const backupCodes = await replaceBackupCodes(user.id);
  await recordFactorChange(user.id, "BACKUP_CODES_REGENERATED", { origin });
  return NextResponse.json({ backupCodes }, { headers: { "Cache-Control": "no-store" } });
}));
