import { NextRequest, NextResponse } from "next/server";
import { getFactorUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { recordFactorChange, requestOrigin } from "@/lib/second-factor/events";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { unauthorized, withKeyCheck } from "@/lib/second-factor/route-helpers";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";

/**
 * DELETE /api/user/second-factor/passkeys/[id]
 * Removes one of the person's passkeys. Taking a second factor away needs a proof younger than ten minutes (403
 * `reverification_required` otherwise), and is refused for an impersonated session. A person left with no factor is
 * sent to enrolment at their next page. Writes PASSKEY_REMOVED (with the passkey's name) once it is gone; an id that is not the
 * person's is 404 and writes nothing.
 */
export const DELETE = guardMutation(withStorableParams(withKeyCheck(async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const { user, refusal } = await getFactorUser(request.headers);
  if (refusal) return refusal;
  if (!user) return unauthorized();
  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  const key = await prisma.passkey.findFirst({ where: { id, userId: user.id }, select: { name: true } });
  const removed = await prisma.passkey.deleteMany({ where: { id, userId: user.id } });
  if (removed.count === 0) return NextResponse.json({ error: "Passkey not found" }, { status: 404 });
  await recordFactorChange(user.id, "PASSKEY_REMOVED", { origin: requestOrigin(request.headers), detail: key?.name ?? null });
  return NextResponse.json({ ok: true });
})));
