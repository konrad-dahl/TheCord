import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { findConversationFor, mayMessage, otherParticipantId } from "@/lib/direct";
import { receiveUpload } from "@/lib/upload-route";
import { guardMutation } from "@/lib/same-origin";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/conversations/[id]/attachments?name=<file name>
 * Upload one file for a message in this conversation. The body is the file's bytes (see receiveUpload); the answer is
 * `{ attachment }`. Only a participant may upload (anyone else gets 404), and, as for sending, the two people have to
 * share a server at this moment (403 otherwise).
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList, { outsideProxy: true });
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = await context.params;
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const otherId = otherParticipantId(conversation, user.id);
    if (!otherId || !(await mayMessage(user.id, otherId))) {
      return NextResponse.json({ error: "You cannot message this person" }, { status: 403 });
    }

    return await receiveUpload(req, user.id, { conversationId });
  } catch (error) {
    console.error("POST /api/conversations/[id]/attachments error:", error);
    return NextResponse.json({ error: "Failed to upload the file" }, { status: 500 });
  }
}), { upload: true });
