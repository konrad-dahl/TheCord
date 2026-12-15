import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { enrolmentSchema } from "@/lib/e2ee-server/schemas";
import { ENROLMENT_RATE, ENROLMENT_TTL_MS, MAX_PENDING_ENROLMENTS } from "@/lib/e2ee-server/limits";
import { invalid, limited, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/enrolments
 * The requests of the caller's own new devices that are still waiting for a certificate (not approved, not expired):
 * { enrolments: [{ id, request, createdAt, expiresAt }] }. A device that holds the person's identity reads them to approve one;
 * it answers only the one whose short code the person typed (the code is computed from `request`, which the server cannot change
 * without the code changing).
 */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const now = new Date();
    const rows = await prisma.e2eeEnrolment.findMany({ where: { userId: user.id, approvedAt: null }, orderBy: { createdAt: "asc" } });
    return NextResponse.json({
      enrolments: rows
        .filter((r) => r.expiresAt > now)
        .map((r) => ({ id: r.id, request: encodeBytes(r.request), createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString() })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/enrolments", error);
  }
}

/**
 * POST /api/e2ee/enrolments { request }
 * A new device asks to be certified: `request` is what it made (its id and signature key, an ephemeral key, a nonce), kept as bytes.
 * It lives ten minutes; at most five wait for one person. Needs a proof of the second factor younger than ten minutes. The
 * person's other open connections are told (`e2ee.enrolment.requested`, on the user stream) so a device shows the request at once.
 * Answers 201 { id, expiresAt }.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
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

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = enrolmentSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const now = new Date();
    await prisma.e2eeEnrolment.deleteMany({ where: { userId: user.id, expiresAt: { lt: now } } });
    const waiting = await prisma.e2eeEnrolment.count({ where: { userId: user.id, approvedAt: null } });
    if (waiting >= MAX_PENDING_ENROLMENTS) return refuse("Too many devices are waiting to be added", 409);
    const row = await prisma.e2eeEnrolment.create({ data: { userId: user.id, request: parsed.data.request, expiresAt: new Date(now.getTime() + ENROLMENT_TTL_MS) } });
    publishToUsers([user.id], { type: "e2ee.enrolment.requested", id: row.id });
    return NextResponse.json({ id: row.id, expiresAt: row.expiresAt.toISOString() }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/enrolments", error);
  }
});
