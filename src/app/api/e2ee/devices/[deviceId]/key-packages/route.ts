import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { publishToUsers } from "@/lib/realtime/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { uploadKeyPackagesSchema } from "@/lib/e2ee-server/schemas";
import { KEY_PACKAGE_MAX_LIFETIME_MS, MAX_UNCLAIMED_KEY_PACKAGES, REGISTER_RATE } from "@/lib/e2ee-server/limits";
import { chargeStorage } from "@/lib/e2ee-server/storage";
import { invalid, isUniqueViolation, limited, liveDevice, notFound, Refused, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ deviceId: string }>;
}

/**
 * GET /api/e2ee/devices/[deviceId]/key-packages
 * How many key packages of the caller's device wait to be claimed, so the browser knows when to upload more:
 * { available, lastResort }. A package past its expiry is not counted.
 */
export const GET = withStorableParams(async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;

    const { deviceId } = await context.params;
    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    const where = { deviceId, claimedAt: null, expiresAt: { gt: new Date() } };
    const [available, lastResort] = await Promise.all([
      prisma.e2eeKeyPackage.count({ where: { ...where, lastResort: false } }),
      prisma.e2eeKeyPackage.count({ where: { ...where, lastResort: true } }),
    ]);
    return NextResponse.json({ available, lastResort: lastResort > 0 });
  } catch (error) {
    return serverError("GET /api/e2ee/devices/[deviceId]/key-packages", error);
  }
});

/**
 * POST /api/e2ee/devices/[deviceId]/key-packages { keyPackages: [{ ref, keyPackage, lastResort?, expiresAt }] }
 * Publishes key packages of the caller's device. A package with `lastResort` replaces the device's earlier last resort one
 * (at most one in an upload). Each must expire in the future and within KEY_PACKAGE_MAX_LIFETIME_MS, and a device holds at most
 * MAX_UNCLAIMED_KEY_PACKAGES unclaimed. A claimed one stays stored for as long as the device lives, so what is published counts against the
 * person's day with everything else they store (429 `storage_budget`, storage.ts). A `ref` that is already stored answers 409 and nothing is stored.
 * A device that had none, a new one above all, can be added to groups from now on: the person's devices are told (`e2ee.device.ready`).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("register", user.id, REGISTER_RATE);
    if (slow) return slow;

    const { deviceId } = await context.params;
    if (!(await liveDevice(user.id, deviceId))) return notFound("Device not found");
    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = uploadKeyPackagesSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);

    const now = Date.now();
    const packages = parsed.data.keyPackages;
    if (packages.filter((p) => p.lastResort).length > 1) return refuse("Only one key package can be the last resort one", 400);
    if (packages.some((p) => Date.parse(p.expiresAt) <= now || Date.parse(p.expiresAt) > now + KEY_PACKAGE_MAX_LIFETIME_MS)) {
      return refuse("A key package must expire in the future, within 90 days", 400);
    }
    if (new Set(packages.map((p) => p.ref.toString("base64url"))).size !== packages.length) return refuse("Two key packages have the same ref", 400);

    let first = false;
    try {
      await prisma.$transaction(async (tx) => {
        const replacing = packages.some((p) => p.lastResort);
        if (replacing) await tx.e2eeKeyPackage.deleteMany({ where: { deviceId, lastResort: true } });
        const held = await tx.e2eeKeyPackage.count({ where: { deviceId, claimedAt: null } });
        first = held === 0;
        if (held + packages.length > MAX_UNCLAIMED_KEY_PACKAGES) {
          throw new Refused(refuse(`A device holds at most ${MAX_UNCLAIMED_KEY_PACKAGES} key packages that nobody has claimed`, 409));
        }
        for (const p of packages) {
          await tx.e2eeKeyPackage.create({ data: { deviceId, ref: p.ref, keyPackage: p.keyPackage, lastResort: p.lastResort === true, expiresAt: new Date(p.expiresAt) } });
        }
        await chargeStorage(tx, user.id, packages.reduce((sum, p) => sum + p.keyPackage.length, 0));
      });
    } catch (error) {
      if (error instanceof Refused) return error.response;
      if (isUniqueViolation(error)) return refuse("A key package with that ref is already stored", 409);
      throw error;
    }
    if (first) publishToUsers([user.id], { type: "e2ee.device.ready", deviceId });
    return NextResponse.json({ stored: packages.length }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/devices/[deviceId]/key-packages", error);
  }
}));
