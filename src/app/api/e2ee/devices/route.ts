import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { takeRate, tooManyRequests, TOO_MANY_TIMES } from "@/lib/limits";
import { withLock } from "@/lib/storage-budget";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { encodeBytes } from "@/lib/e2ee-server/bytes";
import { registerDeviceSchema } from "@/lib/e2ee-server/schemas";
import { DEVICE_REGISTRATION_RATE, MAX_LIVE_DEVICES, REGISTER_RATE } from "@/lib/e2ee-server/limits";
import { invalid, isUniqueViolation, limited, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/devices
 * The caller's own devices, revoked ones included, and the caller's own id (the certificates name it): { userId, devices: [{ deviceId, certificate, createdAt, revokedAt }] }.
 */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const rows = await prisma.e2eeDevice.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    return NextResponse.json({
      userId: user.id,
      devices: rows.map((d) => ({ deviceId: d.id, certificate: encodeBytes(d.certificate), createdAt: d.createdAt.toISOString(), revokedAt: d.revokedAt?.toISOString() ?? null })),
    });
  } catch (error) {
    return serverError("GET /api/e2ee/devices", error);
  }
}

/**
 * POST /api/e2ee/devices { deviceId, certificate }
 * Registers a browser's device. `deviceId` is the UUID the browser made and put in its certificate; `certificate` is the
 * certificate the person's identity key signed for it, kept as bytes and never read here (the readers check it). A person holds at most
 * MAX_LIVE_DEVICES devices that are not revoked (409) and registers at most DEVICE_REGISTRATION_RATE of them a day (429); the
 * requests of one person take turns here, so two cannot both take the last place. Registering a device is an enrolment, so it
 * needs a proof of the second factor younger than ten minutes (403 `reverification_required`).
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
    const slow = limited("register", user.id, REGISTER_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = registerDeviceSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const { deviceId, certificate } = parsed.data;
    return await withLock(`e2ee-device:${user.id}`, async () => {
      const live = await prisma.e2eeDevice.count({ where: { userId: user.id, revokedAt: null } });
      if (live >= MAX_LIVE_DEVICES) return refuse(`A person can have at most ${MAX_LIVE_DEVICES} devices`, 409);
      if (await prisma.e2eeDevice.findUnique({ where: { id: deviceId } })) return refuse("That device id is taken", 409);
      // Only a registration that is about to be made is counted
      const today = takeRate("e2ee:registration", user.id, DEVICE_REGISTRATION_RATE);
      if (!today.ok) return tooManyRequests(today.retryAfterMs, TOO_MANY_TIMES);
      try {
        const device = await prisma.e2eeDevice.create({ data: { id: deviceId, userId: user.id, certificate } });
        return NextResponse.json({ deviceId: device.id, createdAt: device.createdAt.toISOString() }, { status: 201 });
      } catch (error) {
        if (isUniqueViolation(error)) return refuse("That device id is taken", 409);
        throw error;
      }
    });
  } catch (error) {
    return serverError("POST /api/e2ee/devices", error);
  }
});
