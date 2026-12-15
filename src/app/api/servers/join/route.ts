import { NextRequest, NextResponse } from "next/server";
import { MemberRole, Prisma } from "@prisma/client";
import { getAcceptedUser } from "@/lib/auth";
import { JOIN_RATE } from "@/lib/limits";
import { getBan } from "@/lib/moderation-db";
import { prisma } from "@/lib/prisma";
import { storedRateRefusal } from "@/lib/stored-limits";
import { inviteCodeFrom } from "@/site/invite";
import { pathTo } from "@/site/routes";

/** A redirect that makes the browser follow with a GET, as a form's answer should (a 307 would send the POST on). */
function seeOther(path: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: path } });
}

/** Whether a form posted from another site: the browser names the page's origin on a POST, and it has to be ours. */
function fromOtherSite(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host !== request.headers.get("host") && host !== request.headers.get("x-forwarded-host");
  } catch {
    return true;
  }
}

/**
 * POST /api/servers/join (a form: `lang` and `code`)
 * Joins the signed-in person to the server behind an invite code, as a guest. It runs only when the person presses the
 * button on the invite card (a POST), never when the invite page is loaded, so a link preview or a prefetch that carries
 * a session joins nobody. The checks are the page's: the code has to belong to a server, a person who is already a member
 * just goes in, and a banned account is not added. Every outcome but a refusal ends in a 303 to a page: the server when
 * the person is in, the invite page otherwise (which sends a visitor who is not signed in to sign in and shows a banned
 * account the reason).
 * A person may press the button JOIN_RATE times in a window (lib/limits.ts, counted in the database, a wrong code
 * included); the next answers 429 with `Retry-After`.
 */
export async function POST(request: NextRequest) {
  try {
    if (fromOtherSite(request)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const form = await request.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
    const lang = form.get("lang") === "en" ? "en" : "sv";
    const code = inviteCodeFrom(String(form.get("code") ?? ""));
    const invitePath = pathTo(lang, "invite", { code: code ?? "" });

    const { user, refusal } = await getAcceptedUser(request.headers);
    if (refusal) return refusal;
    // The invite page asks a visitor who is not signed in to sign in, and comes back to the card
    if (!user || !code) return seeOther(invitePath);

    const tooMany = await storedRateRefusal("join", user.id, JOIN_RATE);
    if (tooMany) return tooMany;

    const server = await prisma.server.findUnique({ where: { inviteCode: code }, select: { id: true } });
    if (!server) return seeOther(invitePath);

    const member = await prisma.member.findFirst({ where: { userId: user.id, serverId: server.id }, select: { id: true } });
    if (!member) {
      // A banned account is not admitted: the invite page shows the ban and its reason. A kick leaves no mark.
      if (await getBan(user.id, server.id)) return seeOther(invitePath);
      try {
        await prisma.member.create({ data: { userId: user.id, serverId: server.id, role: MemberRole.GUEST } });
      } catch (error) {
        // Two presses that overlap (two tabs, a replayed request) both pass the check above; the unique index on
        // (userId, serverId) lets one insert win and the other lands here, where the person is a member all the same
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      }
    }

    return seeOther(pathTo(lang, "server", { id: server.id }));
  } catch (error) {
    console.error("POST /api/servers/join error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
