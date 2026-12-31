import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withStorableParams } from "@/lib/path-params";
import { guardMutation } from "@/lib/same-origin";
import { UPLOAD_RATE } from "@/lib/limits";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { declaredLength, readBytesUpTo } from "@/lib/e2ee-server/body";
import { uuidSchema } from "@/lib/e2ee-server/schemas";
import { BLOB_MAX_BYTES, BLOB_QUOTA_BYTES, BLOB_QUOTA_COUNT } from "@/lib/e2ee-server/limits";
import { storageRoom } from "@/lib/e2ee-server/storage";
import { groupFor, limited, liveDevice, notFound, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

interface RouteContext {
  params: Promise<{ groupId: string }>;
}

/**
 * POST /api/e2ee/groups/[groupId]/blobs?deviceId=<id>   (Content-Type: application/octet-stream, the encrypted bytes as the body)
 * Stores one encrypted blob of at most BLOB_MAX_BYTES, for a person with a device in the group; the device must be the caller's
 * and in the group. The body is raw bytes, so a 960 KiB piece fits the 1 MB the proxy takes (the origin guard still asks for an
 * Origin and refuses a cross-site request). A larger body is refused 413 before it is read, and one that does not say its size
 * is cut at the limit. A person keeps at most BLOB_QUOTA_BYTES in BLOB_QUOTA_COUNT blobs, and none
 * is taken while the database or the disk is nearly full (507 `storage_full`, storage.ts). Answers 201 { id, size }.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("blob", user.id, UPLOAD_RATE);
    if (slow) return slow;

    const { groupId } = await context.params;
    const deviceId = uuidSchema.safeParse(new URL(req.url).searchParams.get("deviceId"));
    if (!deviceId.success) return refuse("A deviceId is needed", 400);
    if (!(await groupFor(user.id, groupId))) return notFound("Group not found");
    if (!(await liveDevice(user.id, deviceId.data)) || !(await prisma.e2eeGroupMember.findFirst({ where: { groupId, deviceId: deviceId.data } }))) {
      return refuse("That device is not in the group", 403);
    }
    if ((req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/octet-stream") {
      return refuse("The body must be application/octet-stream", 415);
    }
    const declared = declaredLength(req.headers);
    if (declared !== null && declared > BLOB_MAX_BYTES) return refuse(`A blob is at most ${BLOB_MAX_BYTES} bytes`, 413);
    const noRoom = await storageRoom();
    if (noRoom) return noRoom;

    const bytes = await readBytesUpTo(req, BLOB_MAX_BYTES);
    if (bytes === null) return refuse(`A blob is at most ${BLOB_MAX_BYTES} bytes`, 413);
    if (bytes.length === 0) return refuse("The blob is empty", 400);

    const held = await prisma.e2eeBlob.aggregate({ where: { userId: user.id }, _sum: { size: true }, _count: true });
    if ((held._sum.size ?? 0) + bytes.length > BLOB_QUOTA_BYTES || held._count >= BLOB_QUOTA_COUNT) {
      return refuse("You have stored as much encrypted data as is allowed. Delete some first", 409);
    }
    const blob = await prisma.e2eeBlob.create({ data: { groupId, userId: user.id, size: bytes.length, data: bytes } });
    return NextResponse.json({ id: blob.id, size: blob.size }, { status: 201 });
  } catch (error) {
    return serverError("POST /api/e2ee/groups/[groupId]/blobs", error);
  }
}), { upload: true });
