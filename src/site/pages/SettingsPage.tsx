import { headers } from "next/headers";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import GdprActions from "@/components/settings/GdprActions";
import PictureControl from "@/components/settings/PictureControl";
import { displayName } from "@/lib/display-name";
import NotificationSettings from "@/components/settings/NotificationSettings";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";

export default async function SettingsPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  const { t } = getT(lang);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "settings"));
    return null;
  }

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  // Fetch user data for display
  const userData = await prisma.user.findUnique({
    where: { id: user.id },
    include: {
      memberships: {
        include: {
          server: true,
          // The person's default for each server, if they chose one
          notifications: { where: { channelId: null }, select: { level: true } },
        },
      },
      servers: true,
    },
  });

  if (!userData) {
    redirect(pathTo(lang, "home"));
  }

  const owned = userData.servers.length;
  const joined = userData.memberships.length;
  const servers = userData.memberships
    .map((m) => ({ id: m.server.id, name: m.server.name, level: m.notifications[0]?.level ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, t.dateLocale));

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">{t.settings.title}</h1>
      </header>

      <section className="settings-section" aria-labelledby="settings-account">
        <h2 id="settings-account" className="settings-heading">{t.settings.account}</h2>
        <dl className="settings-list">
          <div className="settings-row">
            <dt>{t.settings.name}</dt>
            <dd>{userData.name || t.settings.notSet}</dd>
          </div>
          <div className="settings-row">
            <dt>{t.settings.email}</dt>
            <dd>{userData.email}</dd>
          </div>
          <div className="settings-row">
            <dt>{t.settings.memberSince}</dt>
            <dd>
              {new Date(userData.createdAt).toLocaleDateString(t.dateLocale, {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </dd>
          </div>
          <div className="settings-row">
            <dt>{t.settings.servers}</dt>
            <dd>
              {t.settings.serverCount(joined, owned)}
            </dd>
          </div>
        </dl>
      </section>

      <section className="settings-section" aria-labelledby="settings-profile">
        <h2 id="settings-profile" className="settings-heading">{t.settings.profileTitle}</h2>
        <div className="settings-body">
          <p className="settings-lead">{t.settings.profileLead}</p>
          <PictureControl name={displayName(userData)} pictureId={userData.avatarId} endpoint="/api/user/avatar" field="avatarId" />
        </div>
      </section>

      <NotificationSettings servers={servers} />

      <GdprActions />
    </div>
  );
}
