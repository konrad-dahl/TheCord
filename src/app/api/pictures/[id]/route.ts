import { NextRequest, NextResponse } from "next/server";
import { withStorableParams } from "@/lib/path-params";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { getReadablePicture } from "@/lib/rbac";
import { isPictureId, isPictureType } from "@/lib/pictures";
import { openStored } from "@/lib/uploads";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/pictures/[id]
 * The file of a profile picture or a server icon. As for the files on messages there is no public path to the folder:
 * this route is the only way to the bytes, and it asks on every request whether this person may read the picture (a
 * profile picture: its owner, and whoever shares a server or a conversation with them; a server icon: its members). A
 * person who is not signed in gets 401; everyone else who may not, and an id that does not exist, gets the same 404.
 *
 * Only png, jpeg, gif and webp are ever stored, and they are sent inline with their own type. `X-Content-Type-Options:
 * nosniff` and a sandboxing CSP are on every answer, so the address can run nothing if it is opened as a page. A
 * picture never changes under its id (a new picture has a new id), so the answer may be kept by the browser for five
 * minutes: a list of fifty messages by the same person is fetched once, not fifty times. It is private, so no shared
 * cache keeps it.
 */
export const GET = withStorableParams(async function GET(req: NextRequest, context: RouteContext) {
  try {
    const headersList = await headers();
    const { user, refusal } = await getAcceptedUser(headersList);
    if (refusal) return refusal;

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    const picture = isPictureId(id) ? await getReadablePicture(user.id, id) : null;
    if (!picture || !isPictureType(picture.contentType)) {
      return NextResponse.json({ error: "Picture not found" }, { status: 404 });
    }

    const common: Record<string, string> = {
      ETag: `"${picture.id}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };

    if (req.headers.get("if-none-match") === common.ETag) {
      return new NextResponse(null, { status: 304, headers: common });
    }

    const stream = await openStored(picture.id);
    if (!stream) {
      console.error(`The file of picture ${picture.id} is missing from the uploads folder`);
      return NextResponse.json({ error: "Picture not found" }, { status: 404 });
    }

    return new NextResponse(stream, {
      status: 200,
      headers: {
        ...common,
        "Content-Type": picture.contentType,
        "Content-Disposition": "inline",
        "Content-Length": String(picture.size),
      },
    });
  } catch (error) {
    console.error("GET /api/pictures/[id] error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
