import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { readJson } from "@/lib/read-body";
import { fileReport } from "@/lib/reports";
import { createReportSchema } from "@/lib/validations/report";

/**
 * POST /api/reports
 * Report a channel message, a direct message or a person: `{ kind: "message" | "directMessage", messageId, reason, note? }`
 * or `{ kind: "user", userId, serverId?, reason, note? }`, with a reason from the short list and an optional line.
 * The report lands in the queue of the message's or the person's server, read by its owner and moderators; a direct
 * message, and a person met in a conversation (no `serverId`), go to the site's owner only. 201 with `{ report: { id } }`
 * (200 when the same report is still open). The answer holds nothing about the queue, and the reported person is told
 * nothing and reads nothing. A target the reporter cannot see answers 404, their own message or themselves 400.
 */
export async function POST(req: NextRequest) {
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
}
