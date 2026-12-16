import { headers } from "next/headers";
import Link from "next/link";
import { getAuthenticatedUser, redirectToSignIn } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getServerMember } from "@/lib/rbac";
import { loadAuditPage } from "@/lib/audit";
import { outranks, roleCanModerate } from "@/lib/moderation";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import Icon from "@/components/Icon";
import LocalTime from "@/components/LocalTime";
import UnbanButton from "@/components/server/UnbanButton";
import JoinApproval from "@/components/server/JoinApproval";
import ServerIdentityForm from "@/components/settings/ServerIdentityForm";
import ServerTransferForm from "@/components/settings/ServerTransferForm";
import ServerRenameForm from "@/components/settings/ServerRenameForm";
import ServerDangerZone from "@/components/settings/ServerDangerZone";
import ServerEncryptionPanel from "@/components/settings/ServerEncryptionPanel";
import { countLegacy, LEGACY_BACKUP_WINDOW_DAYS, toCutoverStatus } from "@/lib/legacy-cutover";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import { hasAcceptedTerms } from "@/lib/terms";
import TermsGate from "@/site/pages/TermsGate";
import { secondFactorBarrier } from "@/site/pages/SecondFactorBarrier";

interface ServerSettingsPageProps {
  lang: Lang;
  params: Promise<{ id: string }>;
  /** `before` is the id of the last entry of the page before, and asks for the older ones. */
  searchParams: Promise<{ before?: string }>;
}

/**
 * A server's settings: its moderation log (every kick, ban, time-out and removed message, with who did it, to whom, why
 * and when) and the people who are banned, with the way to lift each ban. Only the server's owner and its moderators open
 * it; a guest, and anyone who is not a member, gets the same "no access" page, with no entry read for them.
 */
export default async function ServerSettingsPage({ lang, params, searchParams }: ServerSettingsPageProps) {
  const { id: serverId } = await params;
  const { before } = await searchParams;
  const { t } = getT(lang);
  const s = t.serverSettings;
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    await redirectToSignIn(pathTo(lang, "serverSettings", { id: serverId }));
    return null;
  }
  // The second factor comes before the terms: a session that has not shown it sees the check, not the page
  const barrier = await secondFactorBarrier(user, headersList);
  if (barrier) return barrier;

  if (!hasAcceptedTerms(user)) return <TermsGate lang={lang} acceptedVersion={user.termsVersion} />;

  const member = await getServerMember(user.id, serverId);
  if (!member || !roleCanModerate(member.role)) {
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="lock" size={24} />
          </span>
          <h1 className="state-title">{s.noAccessTitle}</h1>
          <p className="state-text">{s.noAccessText}</p>
          <Link href={pathTo(lang, "servers")} className="btn">
            {t.common.yourServers}
          </Link>
        </div>
      </div>
    );
  }

  // The members the owner may hand the server to; a moderator is not offered the form
  const others =
    member.role === "OWNER"
      ? await prisma.member.findMany({
          where: { serverId, userId: { not: user.id } },
          include: { user: { select: PUBLIC_USER_SELECT } },
          orderBy: { createdAt: "asc" },
        })
      : [];

  // The people waiting to be let in (a refused request is not in the list), oldest first
  const waiting = await prisma.joinRequest.findMany({
    where: { serverId, status: "PENDING" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { createdAt: true, user: { select: PUBLIC_USER_SELECT } },
  });

  const [page, bans] = await Promise.all([
    loadAuditPage(serverId, before),
    prisma.ban.findMany({
      where: { serverId },
      include: { user: { select: PUBLIC_USER_SELECT } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const nameOf = (person: { name: string } | null) => person?.name ?? s.deletedUser;

  // The owner's switch to end-to-end encryption, shown only while the encryption is on
  const cutover = member.role === "OWNER" && e2eeEnabled() ? { status: toCutoverStatus(member.server), legacy: await countLegacy(serverId) } : null;

  return (
    <div className="page server-settings">
      <header className="page-header">
        <p className="eyebrow">{member.server.name}</p>
        <h1 className="page-title">{s.title}</h1>
        <Link href={pathTo(lang, "server", { id: serverId })} className="btn btn-secondary btn-sm">
          <Icon name="arrow-left" /> {s.back}
        </Link>
      </header>

      {member.role === "OWNER" && (
        <section className="settings-section" aria-labelledby="identity-heading">
          <h2 id="identity-heading" className="settings-heading">
            {s.profileTitle}
          </h2>
          <div className="settings-body">
            <p className="settings-lead">{s.profileLead}</p>
            <ServerIdentityForm
              serverId={serverId}
              serverName={member.server.name}
              iconId={member.server.iconId}
              description={member.server.description}
            />
          </div>
        </section>
      )}

      {member.role === "OWNER" && (
        <section className="settings-section" aria-labelledby="name-heading">
          <h2 id="name-heading" className="settings-heading">
            {s.nameTitle}
          </h2>
          <div className="settings-body">
            <p className="settings-lead">{s.nameLead}</p>
            <ServerRenameForm serverId={serverId} serverName={member.server.name} />
          </div>
        </section>
      )}

      {member.role === "OWNER" && (
        <section className="settings-section" aria-labelledby="transfer-heading">
          <h2 id="transfer-heading" className="settings-heading">
            {s.transferTitle}
          </h2>
          <div className="settings-body">
            <p className="settings-lead">{s.transferLead}</p>
            <ServerTransferForm
              serverId={serverId}
              serverName={member.server.name}
              candidates={others.map((m) => toPublicUser(m.user))}
            />
          </div>
        </section>
      )}

      {cutover && (
        <section className="settings-section" aria-labelledby="encryption-heading">
          <h2 id="encryption-heading" className="settings-heading">
            {t.encryption.title}
          </h2>
          <div className="settings-body">
            <ServerEncryptionPanel serverId={serverId} status={cutover.status} legacy={cutover.legacy} backupWindowDays={LEGACY_BACKUP_WINDOW_DAYS} />
          </div>
        </section>
      )}

      <section className="settings-section" aria-labelledby="approval-heading">
        <h2 id="approval-heading" className="settings-heading">
          {s.approvalTitle}
        </h2>
        <JoinApproval
          serverId={serverId}
          requireApproval={member.server.requireApproval}
          pending={waiting.map((row) => ({
            userId: row.user.id,
            name: toPublicUser(row.user).name,
            avatarId: toPublicUser(row.user).avatarId,
            requestedAt: row.createdAt.toISOString(),
          }))}
        />
      </section>

      <section className="settings-section" aria-labelledby="audit-heading">
        <h2 id="audit-heading" className="settings-heading">
          {s.logTitle}
        </h2>
        <div className="settings-body">
          <p className="settings-lead">{s.logLead}</p>

          {page.entries.length === 0 ? (
            <p className="audit-empty">{s.empty}</p>
          ) : (
            <ol className="audit-list" aria-label={s.tableLabel}>
              {page.entries.map((entry) => (
                <li key={entry.id} className="audit-entry">
                  <p className="audit-action">
                    <span className={`audit-badge audit-${entry.action.toLowerCase()}`}>{s.actions[entry.action] ?? entry.action}</span>
                    {entry.action === "TIMEOUT" && entry.durationSeconds !== null && (
                      <span className="audit-detail">{s.timedOutFor(t.moderation.duration(entry.durationSeconds))}</span>
                    )}
                    {entry.action === "ROLE_CHANGE" && entry.role && (
                      <span className="audit-detail">{s.roleGiven(t.common.roles[entry.role] ?? entry.role)}</span>
                    )}
                  </p>
                  <dl className="audit-fields">
                    <div>
                      <dt>{s.actor}</dt>
                      <dd>{nameOf(entry.actor)}</dd>
                    </div>
                    {!["INVITE_REGENERATED", "CHANNEL_ACCESS", "E2EE_SWITCH", "LEGACY_PURGE"].includes(entry.action) && (
                      <div>
                        <dt>{s.target}</dt>
                        <dd>{nameOf(entry.target)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>{s.reason}</dt>
                      <dd>{entry.reason ?? <span className="audit-none">{s.noReason}</span>}</dd>
                    </div>
                    <div>
                      <dt>{s.time}</dt>
                      <dd>
                        <LocalTime iso={entry.createdAt} />
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
          )}

          <nav className="audit-paging" aria-label={s.logTitle}>
            {before && (
              <Link href={pathTo(lang, "serverSettings", { id: serverId })} className="btn btn-secondary btn-sm">
                {s.newest}
              </Link>
            )}
            {page.nextBefore && (
              <Link
                href={`${pathTo(lang, "serverSettings", { id: serverId })}?before=${encodeURIComponent(page.nextBefore)}`}
                className="btn btn-secondary btn-sm"
              >
                {s.older}
              </Link>
            )}
          </nav>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="bans-heading">
        <h2 id="bans-heading" className="settings-heading">
          {s.bansTitle}
        </h2>
        <div className="settings-body">
          <p className="settings-lead">{s.bansLead}</p>

          {bans.length === 0 ? (
            <p className="audit-empty">{s.bansEmpty}</p>
          ) : (
            <ul className="ban-list">
              {bans.map((ban) => {
                const person = toPublicUser(ban.user);
                return (
                  <li key={ban.id} className="ban-item">
                    <div className="ban-text">
                      <p className="ban-name">{person.name}</p>
                      <p className="ban-meta">
                        {s.bannedOn} <LocalTime iso={ban.createdAt.toISOString()} />
                      </p>
                      <p className="ban-reason">{ban.reason}</p>
                    </div>
                    {outranks(member.role, ban.role) && <UnbanButton serverId={serverId} userId={ban.userId} name={person.name} />}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {member.role === "OWNER" && (
        <section className="settings-section" aria-labelledby="danger-heading">
          <h2 id="danger-heading" className="settings-heading">
            {s.dangerTitle}
          </h2>
          <div className="settings-body">
            <ServerDangerZone serverId={serverId} serverName={member.server.name} />
          </div>
        </section>
      )}
    </div>
  );
}
