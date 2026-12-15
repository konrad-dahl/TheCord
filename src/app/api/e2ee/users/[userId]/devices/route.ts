import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { notFound, serverError, sharesServer, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ userId: string }>;
}

/**
 * GET /api/e2ee/users/[userId]/devices
 * The live devices, with their certificates, of a person who shares a server with the caller (or is the caller):
 * { devices: [{ deviceId, certificate }] }. For anyone else the answer is 404, as for a person who does not exist.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { userId } = await context.params;
    if (!(await sharesServer(user.id, userId))) return notFound("Person not found");
    const rows = await prisma.e2eeDevice.findMany({ where: { userId, revokedAt: null }, orderBy: { createdAt: "asc" } });
    return NextResponse.json({ devices: rows.map((d) => ({ deviceId: d.id, certificate: encodeBytes(d.certificate) })) });
  } catch (error) {
    return serverError("GET /api/e2ee/users/[userId]/devices", error);
  }
});
