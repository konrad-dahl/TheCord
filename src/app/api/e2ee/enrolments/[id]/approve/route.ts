import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { enrolmentAnswerSchema } from "@/lib/e2ee-server/schemas";
import { ENROLMENT_RATE } from "@/lib/e2ee-server/limits";
import { invalid, limited, notFound, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/e2ee/enrolments/[id]/approve { answer }
 * A device that holds the person's identity answers one of their requests: `answer` is the seed and the new device's certificate,
 * sealed to the key in the request. Only one answer is taken (a conditional update), and only before the request expires. Needs a
 * proof of the second factor younger than ten minutes. The requesting device is told (`e2ee.enrolment.approved`, on the user stream).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const stale = await requireFreshProof(user, await headers());
    if (stale) return stale;
    const slow = limited("enrol", user.id, ENROLMENT_RATE);
    if (slow) return slow;

    const { id } = await context.params;
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = enrolmentAnswerSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const now = new Date();
    const taken = await prisma.e2eeEnrolment.updateMany({ where: { id, userId: user.id, approvedAt: null, expiresAt: { gt: now } }, data: { answer: parsed.data.answer, approvedAt: now } });
    if (taken.count !== 1) return notFound("Enrolment not found");
    publishToUsers([user.id], { type: "e2ee.enrolment.approved", id });
    return NextResponse.json({ approved: true });
  } catch (error) {
    return serverError("POST /api/e2ee/enrolments/[id]/approve", error);
  }
}));
