import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { checkCode, factorStatus, removeTotp } from "@/lib/second-factor/store";
import { codeFailure, codeSchema, readBody, unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/second-factor/totp/disable  { code }
 * Turns the authenticator app off and removes its secret and its backup codes. It needs a fresh code, a code from the
 * app or a backup code, in the body: the code is the proof, so it is checked here and not read from the cookie. A person
 * with no other factor is asked to enrol again at their next page.
 */
export const POST = guardMutation(withKeyCheck(async function POST(request: NextRequest) {
  const { user, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const body = await readBody(request, codeSchema);
  if (!body.ok) return body.response;

  if (!(await factorStatus(user.id)).totp) return NextResponse.json({ error: "no_authenticator" }, { status: 409 });
  const now = new Date();
  const result = await checkCode(user.id, body.data.code, now);
  if (!result.ok) return codeFailure(result, now);
  await removeTotp(user.id);
  return NextResponse.json({ ok: true });
}));
