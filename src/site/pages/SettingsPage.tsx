import { shownName } from "@/lib/sealed-names";
import { headers } from "next/headers";
import { getAuthenticatedUser, getSessionState, redirectToSignIn } from "@/lib/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import GdprActions from "@/components/settings/GdprActions";
import TwoStepSettings from "@/components/settings/TwoStepSettings";
import { factorStatus, listPasskeys } from "@/lib/second-factor/store";
import ThemeChoice from "@/components/settings/ThemeChoice";
import PictureControl from "@/components/settings/PictureControl";
import { displayName } from "@/lib/display-name";
import NotificationSettings from "@/components/settings/NotificationSettings";
import { ENCRYPTION_SECTION } from "@/site/anchors";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import BlockedPeople from "@/components/settings/BlockedPeople";
import SecurityLog from "@/components/settings/SecurityLog";
import { listSecurityEvents } from "@/lib/security-events";
import Link from "next/link";
import { listBlocked } from "@/lib/blocks";
import { isSiteOwner } from "@/lib/site-owner";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";
import OwnDataScreen from "@/site/pages/OwnDataScreen";
import { themeOf } from "@/site/theme";

export default async function SettingsPage({ lang }: { lang: Lang }) {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);
  const { t } = getT(lang);

  if (!user) {
    // Somebody whose account is suspended, or a tester taken off the list: this address still gives them their data, or takes it away
    const { suspended, turnedAway } = await getSessionState(headersList);
    if (turnedAway) return (await secondFactorBarrier(turnedAway, headersList)) ?? <OwnDataScreen lang={lang} user={turnedAway} suspended={Boolean(suspended)} />;
    await redirectToSignIn(pathTo(lang, "settings"));
    return null;
  }

  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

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

  const blockedPeople = await listBlocked(user.id);
  const [factors, passkeys] = await Promise.all([factorStatus(user.id), listPasskeys(user.id)]);
  // The person's own security events, the latest 50; the data download holds all of them
  const securityEvents = (await listSecurityEvents(user.id, 50)).map((event) => ({ kind: event.kind, detail: event.detail, at: event.at.toISOString() }));
  const owned = userData.servers.length;
  const joined = userData.memberships.length;
  const servers = userData.memberships
    .map((m) => ({ id: m.server.id, name: shownName(m.server), level: m.notifications[0]?.level ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, t.dateLocale));

  const siteOwner = isSiteOwner(user);
  const nav = [
    { id: "settings-account", label: t.settings.account },
    { id: "settings-profile", label: t.settings.profileTitle },
    { id: "settings-look", label: t.settings.lookTitle },
    ...(e2eeEnabled() ? [{ id: "settings-devices", label: t.e2ee.devicesTitle }] : []),
    { id: "settings-two-step", label: t.secondFactor.settingsTitle },
    { id: "settings-blocked", label: t.safety.settingsTitle },
    { id: "settings-security", label: t.settings.securityTitle },
    ...(siteOwner ? [{ id: "settings-site-reports", label: t.safety.siteReportsLink }] : []),
    { id: "settings-notifications", label: t.notifications.title },
    { id: "settings-export", label: t.settings.yourData },
    { id: "settings-delete", label: t.settings.deleteTitle },
  ];

  return (
    <div className="page settings-page">
      <header className="page-header">
        <h1 className="page-title">{t.settings.title}</h1>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t.settings.title}>
          <ul>
            {nav.map((item) => (
              <li key={item.id}>
                <a href={`#${item.id}`}>{item.label}</a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="settings-main">
          <section className="settings-section" aria-labelledby="settings-account">
            <h2 id="settings-account" className="settings-heading">{t.settings.account}</h2>
            <dl className="settings-list">
              <div className="settings-row">
                <dt>{t.settings.name}</dt>
                <dd>{userData.name || t.settings.notSet}</dd>
              </div>
              <div className="settings-row">
                <dt>{t.settings.email}</dt>
                <dd>{user.email}</dd>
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
              <PictureControl tintId={userData.id} name={displayName(userData)} pictureId={userData.avatarId} endpoint="/api/user/avatar" field="avatarId" />
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-look">
            <h2 id="settings-look" className="settings-heading">{t.settings.lookTitle}</h2>
            <div className="settings-body">
              <p className="settings-lead">{t.settings.lookLead}</p>
              <ThemeChoice initial={themeOf(headersList.get("cookie"))} />
            </div>
          </section>

          {/* The devices hold the keys, so they are managed where the keys are: on the messages page */}
          {e2eeEnabled() && (
            <section className="settings-section" aria-labelledby="settings-devices">
              <h2 id="settings-devices" className="settings-heading">{t.e2ee.devicesTitle}</h2>
              <div className="settings-body">
                <p className="settings-lead">{t.settings.devicesLead}</p>
                <a className="btn btn-secondary btn-sm" href={`${pathTo(lang, "messages")}#${ENCRYPTION_SECTION}`}>
                  {t.settings.devicesOpen}
                </a>
              </div>
            </section>
          )}

          <TwoStepSettings
            totp={factors.totp}
            backupCodesLeft={factors.backupCodesLeft}
            passkeys={passkeys.map((key) => ({
              id: key.id,
              name: key.name,
              createdAt: key.createdAt.toISOString(),
              lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
              backedUp: key.backedUp,
            }))}
          />

          <section className="settings-section" aria-labelledby="settings-blocked">
            <h2 id="settings-blocked" className="settings-heading">{t.safety.settingsTitle}</h2>
            <BlockedPeople people={blockedPeople} />
          </section>

          <section className="settings-section" aria-labelledby="settings-security">
            <h2 id="settings-security" className="settings-heading">{t.settings.securityTitle}</h2>
            <SecurityLog events={securityEvents} />
          </section>

          {siteOwner && (
            <section className="settings-section" aria-labelledby="settings-site-reports">
              <h2 id="settings-site-reports" className="settings-heading">{t.safety.siteReportsLink}</h2>
              <div className="settings-body">
                <p className="settings-lead">{t.safety.siteReportsLinkLead}</p>
                <Link href={pathTo(lang, "siteReports")} className="btn btn-secondary btn-sm">{t.safety.reportsTitle}</Link>
              </div>
            </section>
          )}

          <NotificationSettings servers={servers} closedPush={e2eeEnabled()} />

          <GdprActions />
        </div>
      </div>
    </div>
  );
}
