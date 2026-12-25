import { shownName } from "@/lib/sealed-names";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withStorableParams } from "@/lib/path-params";
import { readJson } from "@/lib/read-body";
import { getAcceptedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { publish } from "@/lib/realtime/bus";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { LEGACY_BACKUP_WINDOW_DAYS, purgeLegacy, toCutoverStatus } from "@/lib/legacy-cutover";

const purgeSchema = z.strictObject({ acknowledged: z.literal(true, { error: "Confirm that the earlier messages and files will be deleted for good" }) });

/**
 * POST /api/servers/[id]/e2ee/purge  { acknowledged: true }
 * The owner has the frozen plaintext of the server deleted: every message with its files, edit trails, reactions and
 * mentions, the files that never reached a message, the copy of the reported text in the server's reports, and the search
 * vector with the rows. Then the tables are vacuumed. It cannot be undone, and backups hold the rows for
 * LEGACY_BACKUP_WINDOW_DAYS days more (the answer says when). Only for a server that is switched (409 `not_switched`), once
 * (409 `already_purged`), by the owner (403). Needs a proof of the second factor younger than ten minutes. The answer says
 * what was deleted. 404 while the encryption is off.
 */
export const POST = guardMutation(withStorableParams(async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: serverId } = await context.params;
    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });
    const off = e2eeOff();
    if (off) return off;
    const stale = await requireFreshProof(user, request.headers);
    if (stale) return stale;

    const read = await readJson(request);
    if (!read.ok) return read.response;
    const parsed = purgeSchema.safeParse(read.data);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });

    const result = await purgeLegacy(serverId, user.id);
    if (!result.ok) {
      if (result.reason === "not_owner") return NextResponse.json({ error: "Forbidden: Only the server owner can delete the earlier messages" }, { status: 403 });
      return NextResponse.json({ error: result.reason }, { status: 409 });
    }
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true, nameSealed: true, e2eeEnabledAt: true, legacyPurgedAt: true } });
    if (server) publish(serverId, { type: "server.updated", name: shownName(server) });
    return NextResponse.json({
      deleted: result.deleted,
      vacuumed: result.vacuumed,
      backupWindowDays: LEGACY_BACKUP_WINDOW_DAYS,
      status: server ? toCutoverStatus(server) : null,
    });
  } catch (error) {
    console.error("POST /api/servers/[id]/e2ee/purge error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}));
