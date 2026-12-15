import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";

/**
 * DELETE /api/user/second-factor/passkeys/[id]
 * Removes one of the person's passkeys. Taking a second factor away needs a proof younger than ten minutes (403
 * `reverification_required` otherwise), and is refused for an impersonated session. A person left with no factor is
 * sent to enrolment at their next page.
 */
export const DELETE = guardMutation(withStorableParams(withKeyCheck(async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { user, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  const removed = await prisma.passkey.deleteMany({ where: { id, userId: user.id } });
  if (removed.count === 0) return NextResponse.json({ error: "Passkey not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
})));
