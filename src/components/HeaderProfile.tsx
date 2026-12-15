import Link from "next/link";
import Avatar from "@/components/Avatar";
import { displayName } from "@/lib/display-name";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

/** The signed-in person's own picture in the header, or the letter of their name: a link to their settings, where the picture is changed. */
export default function HeaderProfile({ lang, user }: { lang: Lang; user: { name: string | null; email: string; avatarId: string | null } }) {
  const { t } = getT(lang);
  const name = displayName(user);
  return (
    <Link href={pathTo(lang, "settings")} className="header-profile" aria-label={t.header.profile(name)} title={name}>
      <Avatar className="avatar avatar-sm bg-tertiary header-profile-avatar" name={name} pictureId={user.avatarId} />
    </Link>
  );
}
