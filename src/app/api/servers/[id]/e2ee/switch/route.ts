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
import { switchServer, toCutoverStatus } from "@/lib/legacy-cutover";
import { switchNamesSchema } from "@/lib/sealed-names";

const CONFIRM = "Confirm that you understood what happens to the earlier messages";

const switchSchema = z
  .strictObject({
    acknowledged: z.literal(true, { error: CONFIRM }).optional(),
    emptyOnly: z.literal(true).optional(),
    names: switchNamesSchema,
  })
  // One or the other: the owner's own act, or the device's switch of a server with nothing to freeze
  .refine((body) => !!body.acknowledged !== !!body.emptyOnly, { error: CONFIRM });

/**
 * POST /api/servers/[id]/e2ee/switch  { acknowledged: true, names: { server, channels: { [channelId]: sealed } } }
 * The owner switches the server to end-to-end encryption, once and for good. From then on the server's plaintext history is
 * read-only (every plaintext write route answers 409 `legacy_frozen`) and the messages said in it are encrypted. `names` are the
 * server's name and each channel's name, sealed on the owner's device (src/lib/sealed-names.ts), one for every channel the server
 * has: the plain names are overwritten with the rows' ids in the same transaction (409 `names_mismatch` when a channel was made or
 * deleted since the list was read). Nothing else is deleted by this: the earlier messages stay readable, labelled as not encrypted, until the owner purges them
 * (`POST .../e2ee/purge`). `acknowledged: true` is required, so a request is only valid from a client that showed what the
 * switch does (`GET /api/servers/[id]/e2ee` carries the counts). Needs a proof of the second factor younger than ten minutes.
 * One audit entry, E2EE_SWITCH, in the same transaction. Owner only (403); 409 `already_switched` on a second call; 404 while
 * the encryption is off. Tells the server's open clients (`server.updated`) so they reload and show the label.
 *
 * `{ emptyOnly: true, names }` is what the owner's device sends by itself for a server with no history (no message, readable file
 * or copy of a reported text): there is nothing to acknowledge and nothing is frozen, so it asks for no fresh proof. For a server
 * with history it is 409 `has_history` and nothing is written.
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
    const { names, emptyOnly } = parsed.data;
    if (!emptyOnly) {
      const stale = await requireFreshProof(user, request.headers);
      if (stale) return stale;
    }

    const result = await switchServer(serverId, user.id, names, { emptyOnly });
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
