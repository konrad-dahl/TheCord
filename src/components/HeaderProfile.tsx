import Link from "next/link";
import Avatar from "@/components/Avatar";
import { displayName } from "@/lib/display-name";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/** The signed-in person's own picture in the header, or the letter of their name: a link to their settings, where the picture is changed. */
export default function HeaderProfile({
  lang,
  user,
  href,
}: {
  lang: Lang;
  user: { id: string; name: string | null; email: string; avatarId: string | null };
  /** Where the link goes, when it is not this origin's settings page (the chat origin's is on the main origin). */
  href?: string;
}) {
  const { t } = getT(lang);
  const name = displayName(user);
  return (
    <Link href={href ?? pathTo(lang, "settings")} className="header-profile" aria-label={t.header.profile(name)} title={name}>
      <Avatar className="avatar avatar-sm header-profile-avatar" name={name} tintId={user.id} pictureId={user.avatarId} />
    </Link>
  );
}
