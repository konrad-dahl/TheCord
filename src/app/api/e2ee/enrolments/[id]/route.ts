import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/e2ee/enrolments/[id]
 * What became of one of the caller's requests: { approved: false } while it waits, { approved: true, answer } once a device has
 * answered. The answer is sealed to a key only the requesting device holds. 404 once it has expired, was withdrawn or is not the caller's.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    const row = await prisma.e2eeEnrolment.findFirst({ where: { id, userId: user.id } });
    if (!row || row.expiresAt <= new Date()) return notFound("Enrolment not found");
    return NextResponse.json(row.answer ? { approved: true, answer: encodeBytes(row.answer) } : { approved: false });
  } catch (error) {
    return serverError("GET /api/e2ee/enrolments/[id]", error);
  }
});

/**
 * DELETE /api/e2ee/enrolments/[id]
 * Withdraws a request, or clears it once the device has taken the answer. 404 when there is none.
 */
export const DELETE = guardMutation(withStorableParams(async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { id } = await context.params;
    const removed = await prisma.e2eeEnrolment.deleteMany({ where: { id, userId: user.id } });
    return removed.count === 1 ? NextResponse.json({ removed: true }) : notFound("Enrolment not found");
  } catch (error) {
    return serverError("DELETE /api/e2ee/enrolments/[id]", error);
  }
}));
