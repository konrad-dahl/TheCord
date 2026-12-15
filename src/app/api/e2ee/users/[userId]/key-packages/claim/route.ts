import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readOptionalBody } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { claimKeyPackagesSchema } from "@/lib/e2ee-server/schemas";
import { CLAIM_RATE } from "@/lib/e2ee-server/limits";
import { limited, notFound, refuse, serverError, sharesServer, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ userId: string }>;
}

/** Attempts to take a package another caller took first, before the device is reported as having none. */
const CLAIM_TRIES = 5;

/**
 * POST /api/e2ee/users/[userId]/key-packages/claim { deviceIds? }
 * Takes one key package for each live device of a person who shares a server with the caller (or is the caller), to add those
 * devices to a group. A package is handed out once (`claimedAt` is set by a conditional update, so two callers never get the
 * same one); a device with none left gets its last resort package, which is not marked. A device with nothing to give is
 * listed in `missing`. Answers { devices: [{ deviceId, certificate, keyPackage, ref, lastResort }], missing: [deviceId] }.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("claim", user.id, CLAIM_RATE);
    if (slow) return slow;

    const { userId } = await context.params;
    const body = await readOptionalBody(req, claimKeyPackagesSchema);
    if (!body.ok) return refuse(body.error, 400);
    if (!(await sharesServer(user.id, userId))) return notFound("Person not found");

    const devices = await prisma.e2eeDevice.findMany({
      where: { userId, revokedAt: null, ...(body.data.deviceIds ? { id: { in: body.data.deviceIds } } : {}) },
      orderBy: { createdAt: "asc" },
    });
    const now = new Date();
    const claimed: { deviceId: string; certificate: string; keyPackage: string; ref: string; lastResort: boolean }[] = [];
    const missing: string[] = [];
    for (const device of devices) {
      let taken: { keyPackage: Buffer; ref: Buffer; lastResort: boolean } | null = null;
      for (let attempt = 0; attempt < CLAIM_TRIES && !taken; attempt++) {
        const candidate = await prisma.e2eeKeyPackage.findFirst({
          where: { deviceId: device.id, lastResort: false, claimedAt: null, expiresAt: { gt: now } },
          orderBy: { createdAt: "asc" },
        });
        if (!candidate) break;
        const won = await prisma.e2eeKeyPackage.updateMany({ where: { id: candidate.id, claimedAt: null }, data: { claimedAt: now } });
        if (won.count === 1) taken = candidate;
      }
      if (!taken) {
        taken = await prisma.e2eeKeyPackage.findFirst({ where: { deviceId: device.id, lastResort: true, expiresAt: { gt: now } } });
      }
      if (taken) {
        claimed.push({ deviceId: device.id, certificate: encodeBytes(device.certificate), keyPackage: encodeBytes(taken.keyPackage), ref: encodeBytes(taken.ref), lastResort: taken.lastResort });
      } else {
        missing.push(device.id);
      }
    }
    return NextResponse.json({ devices: claimed, missing });
  } catch (error) {
    return serverError("POST /api/e2ee/users/[userId]/key-packages/claim", error);
  }
}));
