"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MemberRole, Prisma } from "@prisma/client";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { getBan } from "@/lib/moderation-db";
import { prisma } from "@/lib/prisma";
import { hasAcceptedTerms } from "@/lib/terms";
import { pathTo } from "@/site/routes";
import { inviteCodeFrom } from "@/site/invite";

/**
 * Joins the signed-in person to the server behind an invite code, as a guest. This runs only when the person presses the
 * button on the invite card (a POST), never when the invite page is loaded, so a link preview or a prefetch that carries
 * a session joins nobody. The checks are the page's: the code has to belong to a server, a person who is already a member
 * just goes in, and a banned account is not added. Every outcome ends in a redirect.
 */
export async function joinInvite(formData: FormData): Promise<void> {
  const lang = formData.get("lang") === "en" ? "en" : "sv";
  const code = inviteCodeFrom(String(formData.get("code") ?? ""));
  const invitePath = pathTo(lang, "invite", { code: code ?? "" });

  const user = await getAuthenticatedUser(await headers());
  if (!user) return redirectToSignIn(invitePath);
  // The card and the terms screen are the same address: without accepted terms nobody is added
  if (!code || !hasAcceptedTerms(user)) return redirect(invitePath);

  const server = await prisma.server.findUnique({ where: { inviteCode: code }, select: { id: true } });
  if (!server) return redirect(invitePath);

  const member = await prisma.member.findFirst({ where: { userId: user.id, serverId: server.id }, select: { id: true } });
  if (!member) {
    // A banned account is not admitted: the invite page shows the ban and its reason. A kick leaves no mark.
    if (await getBan(user.id, server.id)) return redirect(invitePath);
    try {
      await prisma.member.create({ data: { userId: user.id, serverId: server.id, role: MemberRole.GUEST } });
    } catch (error) {
      // Two presses that overlap (two tabs, a replayed request) both pass the check above; the unique index on
      // (userId, serverId) lets one insert win and the other lands here, where the person is a member all the same
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
  }

  redirect(pathTo(lang, "server", { id: server.id }));
}
