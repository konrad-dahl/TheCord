import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { findConversationFor, mayMessage, otherParticipantId } from "@/lib/direct";
import { receiveUpload } from "@/lib/upload-route";
import { guardMutation } from "@/lib/same-origin";
import { boundGroupId } from "@/lib/e2ee-server/direct";
import { e2eeOff } from "@/lib/e2ee-server/flag";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/conversations/[id]/attachments
 * Upload one encrypted file for a message in this conversation. The body is ciphertext made in the browser, padded to one of the
 * size buckets (400 for any other size; see receiveUpload); the answer is `{ attachment: { id, size } }`. Only a participant may
 * upload (anyone else gets 404), and, as for sending, the two people have to share a server at this moment (403 otherwise). A
 * conversation that has no encrypted group yet takes no file (409 `end_to_end_required`), and none does while the encryption is
 * off (404). The name and the type of the file are inside the encrypted message, and the ciphertext's size is what the person's
 * budget counts.
 */
export const POST = guardMutation(withStorableParams(async function POST(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList, { outsideProxy: true });
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const off = e2eeOff();
    if (off) return off;

    const { id: conversationId } = await context.params;
    const conversation = await findConversationFor(user.id, conversationId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const otherId = otherParticipantId(conversation, user.id);
    if (!otherId || !(await mayMessage(user.id, otherId))) {
      return NextResponse.json({ error: "You cannot message this person" }, { status: 403 });
    }

    // A file is named only by an encrypted message, so a conversation with no group has nothing to carry it
    if (!(await boundGroupId(conversationId))) {
      return NextResponse.json({ error: "This conversation takes only encrypted files", code: "end_to_end_required" }, { status: 409 });
    }
    return await receiveUpload(req, user.id, { conversationId });
  } catch (error) {
    console.error("POST /api/conversations/[id]/attachments error:", error);
    return NextResponse.json({ error: "Failed to upload the file" }, { status: 500 });
  }
}), { upload: true });
