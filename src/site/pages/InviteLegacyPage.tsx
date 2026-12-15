import { redirect } from "next/navigation";
import { TOKEN_PATTERN } from "@/lib/invites";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/**
 * The first kind of invite link, /invite/<code>, with the code in the path where an access log holds it. It still works for one
 * release: every such code was copied into the invites table as one that expires (the migration invites_expire_and_join_requests),
 * and this page sends the visitor on to /invite#<code>, where the code is in the fragment like any other secret and is
 * redeemed the same way. A path that holds no code is sent to the plain invite page.
 */
export default async function InviteLegacyPage({ lang, params }: { lang: Lang; params: Promise<{ code: string }> }): Promise<never> {
  const { code } = await params;
  const secret = TOKEN_PATTERN.test(code) ? code : "";
  return redirect(`${pathTo(lang, "invite")}${secret ? `#${secret}` : ""}`);
}
