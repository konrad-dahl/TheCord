import Link from "next/link";
import Icon from "@/components/Icon";
import LocalTime from "@/components/LocalTime";
import UnbanButton from "@/components/server/UnbanButton";
import DeviceJoinApproval from "@/components/server/DeviceJoinApproval";
import JoinApproval from "@/components/server/JoinApproval";
import ServerIdentityForm from "@/components/settings/ServerIdentityForm";
import ServerTransferForm from "@/components/settings/ServerTransferForm";
import ServerRenameForm from "@/components/settings/ServerRenameForm";
import ServerDangerZone from "@/components/settings/ServerDangerZone";
import { ServerNameText } from "@/components/chat/SealedNames";
import SealedSettingsName from "@/components/settings/SealedSettingsName";
import DeviceEncryptionPanel, { type OpenDevice } from "@/components/settings/DeviceEncryptionPanel";
import ServerEncryptionPanel from "@/components/settings/ServerEncryptionPanel";
import RestartEncryption from "@/components/settings/RestartEncryption";
import { getT, type Lang } from "@/i18n/dictionary";
import type { ServerSettingsOk } from "@/lib/chat-page-data/types";
import { hasHistory, namesWereSealed } from "@/lib/server-names";
import { pathTo } from "@/site/routes";

/** What a person who may not open a server's settings reads: the same page whether the server exists or not. */
export function ServerSettingsNoAccess({ lang }: { lang: Lang }) {
  const { t } = getT(lang);
  const s = t.serverSettings;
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

/**
 * A server's settings, drawn from its data (lib/chat-page-data/settings): the old page and the chat client draw this one body.
 * The moderation log pages by link (`?before=`), so the address of each page is the page's own. `openDevice` is given by the chat client
 * only, the page that runs the encryption: the owner's switch of a server with history that is not switched yet opens the person's device through it.
 * The main origin's page gives none, and its switch button stays off. With it, letting somebody in is a decision of that device
 * (DeviceJoinApproval).
 */
export default function ServerSettingsView({ lang, data, openDevice }: { lang: Lang; data: ServerSettingsOk; openDevice?: OpenDevice }) {
  const { t } = getT(lang);
  const s = t.serverSettings;
  const { serverId, server, role, audit: page, before, bans, cutover, restartable } = data;
  // A server on end-to-end encryption holds its row's id as its name, which this page never gets: the name is the one the device opens
  const sealed = !!server.nameSealed;
  const nameOf = (person: { name: string } | null) => person?.name ?? s.deletedUser;
  const here = pathTo(lang, "serverSettings", { id: serverId });

  const body = (
    <div className="page server-settings">
      <header className="page-header">
        <p className="eyebrow">{sealed ? <ServerNameText plain="" sealed /> : server.name}</p>
        <h1 className="page-title">{s.title}</h1>
        <Link href={pathTo(lang, "server", { id: serverId })} className="btn btn-secondary btn-sm">
          <Icon name="arrow-left" /> {s.back}
        </Link>
      </header>

      {role === "OWNER" && (
        <section className="settings-section" aria-labelledby="identity-heading">
          <h2 id="identity-heading" className="settings-heading">
            {s.profileTitle}
          </h2>
          <div className="settings-body">
            <p className="settings-lead">{s.profileLead}</p>
            <ServerIdentityForm serverId={serverId} serverName={server.name} sealed={sealed} iconId={server.iconId} description={server.description} />
          </div>
        </section>
      )}

      {role === "OWNER" && (
        <section className="settings-section" aria-labelledby="name-heading">
          <h2 id="name-heading" className="settings-heading">
            {s.nameTitle}
          </h2>
          <div className="settings-body">
            {sealed && !openDevice ? (
              <p className="settings-lead">{s.renameSealed}</p>
            ) : (
              <>
                <p className="settings-lead">{s.nameLead}</p>
                <ServerRenameForm serverId={serverId} serverName={server.name} sealed={sealed} wasSealed={openDevice && (() => namesWereSealed(() => openDevice(data.viewerId), serverId))} />
              </>
            )}
          </div>
        </section>
      )}

      {role === "OWNER" && (
        <section className="settings-section" aria-labelledby="transfer-heading">
          <h2 id="transfer-heading" className="settings-heading">
            {s.transferTitle}
          </h2>
          <div className="settings-body">
            <p className="settings-lead">{s.transferLead}</p>
            <ServerTransferForm serverId={serverId} serverName={server.name} sealed={sealed} candidates={data.transferCandidates} />
          </div>
        </section>
      )}

      {cutover && (
        <section className="settings-section" aria-labelledby="encryption-heading">
          <h2 id="encryption-heading" className="settings-heading">
            {t.encryption.title}
          </h2>
          <div className="settings-body">
            {openDevice && !cutover.status.frozen && hasHistory(cutover.legacy) ? (
              <DeviceEncryptionPanel serverId={serverId} status={cutover.status} legacy={cutover.legacy} backupWindowDays={cutover.backupWindowDays} profile={data.viewerId} openDevice={openDevice} />
            ) : (
              <ServerEncryptionPanel serverId={serverId} status={cutover.status} legacy={cutover.legacy} backupWindowDays={cutover.backupWindowDays} />
            )}
          </div>
        </section>
      )}

      {restartable && (
        <section className="settings-section" aria-labelledby="restart-heading">
          <h2 id="restart-heading" className="settings-heading">
            {t.encryptionRestart.title}
          </h2>
          <div className="settings-body">
            <RestartEncryption serverId={serverId} groups={restartable} />
          </div>
        </section>
      )}

      <section className="settings-section" aria-labelledby="approval-heading">
        <h2 id="approval-heading" className="settings-heading">
          {s.approvalTitle}
        </h2>
        {openDevice ? (
          <DeviceJoinApproval serverId={serverId} sealed={sealed} pending={data.pending} profile={data.viewerId} openDevice={openDevice} />
        ) : (
          <JoinApproval serverId={serverId} requireApproval={server.requireApproval} pending={data.pending} />
        )}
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
                    {!["INVITE_REGENERATED", "CHANNEL_ACCESS", "E2EE_SWITCH", "LEGACY_PURGE", "E2EE_RESTART"].includes(entry.action) && (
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
              <Link href={here} className="btn btn-secondary btn-sm">
                {s.newest}
              </Link>
            )}
            {page.nextBefore && (
              <Link href={`${here}?before=${encodeURIComponent(page.nextBefore)}`} className="btn btn-secondary btn-sm">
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
              {bans.map((ban) => (
                <li key={ban.id} className="ban-item">
                  <div className="ban-text">
                    <p className="ban-name">{ban.user.name}</p>
                    <p className="ban-meta">
                      {s.bannedOn} <LocalTime iso={ban.createdAt} />
                    </p>
                    <p className="ban-reason">{ban.reason}</p>
                  </div>
                  {ban.canUnban && <UnbanButton serverId={serverId} userId={ban.userId} name={ban.user.name} />}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {role === "OWNER" && (
        <section className="settings-section" aria-labelledby="danger-heading">
          <h2 id="danger-heading" className="settings-heading">
            {s.dangerTitle}
          </h2>
          <div className="settings-body">
            <ServerDangerZone serverId={serverId} serverName={server.name} sealed={sealed} />
          </div>
        </section>
      )}
    </div>
  );
  // Where the device can open the sealed name (the chat client gives a loader), the page opens it; elsewhere the placeholder stays
  return openDevice && server.nameSealed ? (
    <SealedSettingsName serverId={serverId} nameSealed={server.nameSealed} profile={data.viewerId} openDevice={openDevice}>
      {body}
    </SealedSettingsName>
  ) : (
    body
  );
}
