import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { channelOrder } from "@/lib/realtime/channel";
import { countLegacy, LEGACY_BACKUP_WINDOW_DAYS, toCutoverStatus } from "@/lib/legacy-cutover";
import { sealedOnWire } from "@/lib/sealed-names";

/**
 * GET /api/servers/[id]/e2ee
 * Where the server stands in its cut-over to end-to-end encryption: `{ status: { enabledAt, frozen, purgedAt, backupsRollAt,
 * backupsRolled }, backupWindowDays }` for every member, so the client can label the history as not encrypted and read-only. For
 * the owner it also carries `legacy`, what would disappear on a purge (messages, files and their size, edit trails,
 * reactions, copies of reported text), which is what the owner is shown before the switch and before the purge. Until the server
 * is switched the owner's answer also carries `names`: the server's name and the id and name of every channel it has, private
 * ones included. The switch is refused unless the owner's device sealed exactly these (409 `names_mismatch`), and a private
 * channel the owner is not listed on is in no list the owner can read once the encryption is on, so this is the list the device
 * seals from, read at the moment of the switch. Once it is switched the owner's answer carries `sealed` in its place: the sealed
 * name of the server and of every channel, private ones included, which the owner's device seals again when the name key is
 * replaced. 404 while the encryption is off, and for a person who is not in the server.
 */
export const GET = withStorableParams(async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    const off = e2eeOff();
    if (off) return off;

    const member = await getServerMember(user.id, serverId);
    if (!member) return NextResponse.json({ error: "Server not found" }, { status: 404 });

    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true, name: true, nameSealed: true, e2eeEnabledAt: true, legacyPurgedAt: true } });
    if (!server) return NextResponse.json({ error: "Server not found" }, { status: 404 });

    const isOwner = server.ownerId === user.id;
    const toSeal = isOwner && !server.e2eeEnabledAt;
    const channels = toSeal ? await prisma.channel.findMany({ where: { serverId }, select: { id: true, name: true }, orderBy: channelOrder }) : [];
    const sealed = isOwner && server.e2eeEnabledAt ? await prisma.channel.findMany({ where: { serverId }, select: { id: true, nameSealed: true }, orderBy: channelOrder }) : null;
    return NextResponse.json({
      status: toCutoverStatus(server),
      backupWindowDays: LEGACY_BACKUP_WINDOW_DAYS,
      ...(isOwner && { legacy: await countLegacy(serverId) }),
      ...(toSeal && { names: { server: { id: serverId, name: server.name }, channels } }),
      ...(sealed && { sealed: { server: sealedOnWire(server.nameSealed), channels: sealed.map((c) => ({ id: c.id, nameSealed: sealedOnWire(c.nameSealed) })) } }),
    });
  } catch (error) {
    console.error("GET /api/servers/[id]/e2ee error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
