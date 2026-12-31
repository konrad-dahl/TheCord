import { shownName } from "@/lib/sealed-names";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { publish } from "@/lib/realtime/bus";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { switchServer, toCutoverStatus } from "@/lib/legacy-cutover";
import { switchNamesSchema } from "@/lib/sealed-names";

const switchSchema = z.strictObject({ emptyOnly: z.literal(true), names: switchNamesSchema });

/**
 * POST /api/servers/[id]/e2ee/switch  { emptyOnly: true, names: { server, channels: { [channelId]: sealed } } }
 * Switches the server to end-to-end encryption, once and for good. `names` are the server's name and each channel's name, sealed on
 * the owner's device (src/lib/sealed-names.ts), one for every channel the server has: the plain names are overwritten with the
 * rows' ids in the same transaction (409 `names_mismatch` when a channel was made or deleted since the list was read). The owner's
 * device sends it by itself when the owner opens the server. Nothing is deleted and nothing becomes unreadable to a member, so it
 * asks for no fresh proof of the second factor. `emptyOnly` says that no history is given up by it, which has been true of every
 * server since the readable messages went; it stays in the request so that this version and the one before accept the same one. One audit entry,
 * E2EE_SWITCH, in the same transaction. Owner only (403); 409 `already_switched` on a second call; 404 while the encryption is off.
 * Tells the server's open clients (`server.updated`) so they reload.
 */
export const POST = guardMutation(withStorableParams(async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    const off = e2eeOff();
    if (off) return off;

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = switchSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });

    const result = await switchServer(serverId, user.id, parsed.data.names);
    if (!result.ok) {
      return result.reason === "not_owner"
        ? NextResponse.json({ error: "Forbidden: Only the server owner can switch it to end-to-end encryption" }, { status: 403 })
        : NextResponse.json({ error: result.reason }, { status: 409 });
    }
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true, e2eeEnabledAt: true, legacyPurgedAt: true } });
    if (server) publish(serverId, { type: "server.updated", name: shownName(server) });
    return NextResponse.json({ status: server ? toCutoverStatus(server) : null });
  } catch (error) {
    console.error("POST /api/servers/[id]/e2ee/switch error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
