import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { isStorableText, readJson } from "@/lib/read-body";
import { fileReport, readQueue } from "@/lib/reports";
import { createReportSchema } from "@/lib/validations/report";
import { guardMutation } from "@/lib/same-origin";

/**
 * GET /api/reports?serverId=<id>&show=handled
 * A queue of reports: a server's (`serverId`) or, with none, the site's own, which holds the reports of direct messages and of
 * people met outside a server and the reports about the owner of a server. Open reports first by default, oldest first; `show=handled` lists the handled ones, newest first.
 * A server's queue is read by its owner and its moderators, the site's own by the site's owner (SITE_OWNER_CLERK_IDS), and nobody
 * else: anyone else gets 404, the same answer as for a server that does not exist, and no report is loaded for them. A report
 * about the reader is left out whatever their role, so the reported person never reads one. Each report is the reporter's
 * name, the reported person in the public shape, the reason, the line, the text kept with it and the times; no email address.
 */
export async function GET(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const params = new URL(req.url).searchParams;
    const serverId = params.get("serverId");
    if (serverId !== null && (serverId === "" || serverId.length > 100 || !isStorableText(serverId))) {
      return NextResponse.json({ error: "serverId must be an id" }, { status: 400 });
    }

    const reports = await readQueue(user, { serverId }, params.get("show") === "handled");
    if (!reports) return NextResponse.json({ error: "Reports not found" }, { status: 404 });
    return NextResponse.json({ reports });
  } catch (error) {
    console.error("GET /api/reports error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/reports
 * Report a person, `{ kind: "user", userId, serverId?, reason, note? }`, or a message of an encrypted direct conversation,
 * `{ kind: "e2eeMessage", conversationId, evidence, reason, note? }`, with a reason from the short list and an optional line.
 * A person reported from a server's member list lands in that server's queue, read by its owner and moderators, and one who owns the
 * server in the site's owner's as well; a person met in a
 * conversation (no `serverId`) and a message go to the site's owner only. 201 with `{ report: { id } }` (200 when the same report is
 * still open). The answer holds nothing about the queue, and the reported person is told nothing and reads nothing. A target the
 * reporter cannot see answers 404, their own message or themselves 400.
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const validation = createReportSchema.safeParse(read.data);
    if (!validation.success) return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });

    const filed = await fileReport(user.id, validation.data);
    if (!filed.ok) return NextResponse.json({ error: filed.error }, { status: filed.status });
    return NextResponse.json({ report: { id: filed.id } }, { status: filed.created ? 201 : 200 });
  } catch (error) {
    console.error("POST /api/reports error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
