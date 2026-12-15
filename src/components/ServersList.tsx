"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createServerSchema } from "@/lib/validations/server";
import InviteControls from "@/components/InviteControls";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import JoinInvite from "@/components/JoinInvite";
import { useI18n } from "@/i18n/I18nProvider";
import { useMentionTitle } from "@/components/useMentionTitle";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";

export interface ServerSummary {
  id: string;
  name: string;
  /** Present for an owner or a moderator (null when no link admits anyone now); a guest's row has no code at all. */
  inviteCode?: string | null;
  inviteExpiresAt?: string | null;
  inviteMaxUses?: number | null;
  inviteUses?: number;
  isRestricted: boolean;
  /** What the server says about itself, plain text of up to 240 characters; null for none. */
  description?: string | null;
  /** The id of the server's icon; null or absent for the first letter of its name. */
  iconId?: string | null;
  memberCount: number;
  role: string;
  /** Some channel of the server has messages this person has not read. */
  unread: boolean;
  /** The unread messages across the server's channels that mention this person. */
  mentions: number;
  /** The newest message, with its time already worded in the page's language; null when nobody has written yet. */
  last: { author: string; text: string; ago: string } | null;
}

interface ServersListProps {
  initialServers: ServerSummary[];
  firstName: string;
}

/**
 * The app's home. A person with servers sees them with the newest conversation first; a person with none sees the
 * first-run screen, which offers the two ways in: start a server, or join one with an invite.
 */
export default function ServersList({ initialServers, firstName }: ServersListProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const [servers, setServers] = useState<ServerSummary[]>(initialServers);
  const [dialog, setDialog] = useState<"create" | "join" | null>(null);
  const [createName, setCreateName] = useState("");
  const [createRestricted, setCreateRestricted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opening, startOpening] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // The tab's title carries the mentions waiting in every server: (3) TheCord
  useMentionTitle(servers.reduce((sum, server) => sum + server.mentions, 0));

  // Escape closes a dialog
  useEffect(() => {
    if (!dialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialog(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    const validation = createServerSchema.safeParse({
      name: createName,
      isRestricted: createRestricted,
    });

    if (!validation.success) {
      setCreateError(err(validation.error.issues[0].message));
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: createName, isRestricted: createRestricted }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to create server");
      }

      // The new server opens at once: its owner's next step is to share the invite link, which sits in its side panel.
      const created = await res.json();
      startOpening(() => router.push(pathTo(lang, "server", { id: created.id })));
    } catch (e) {
      setCreateError(err(e instanceof Error ? e.message : "Unknown error"));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRestriction = async (serverId: string, currentValue: boolean) => {
    setBusy(true);
    setListError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ isRestricted: !currentValue }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update server");
      }

      setServers((prev) =>
        prev.map((s) => (s.id === serverId ? { ...s, isRestricted: !currentValue } : s))
      );
    } catch (e) {
      setListError(err(e instanceof Error ? e.message : "Failed to update server"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (serverId: string) => {
    setBusy(true);
    setListError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete server");
      }

      setServers((prev) => prev.filter((s) => s.id !== serverId));
      setConfirmDeleteId(null);
    } catch (e) {
      setListError(err(e instanceof Error ? e.message : "Failed to delete server"));
    } finally {
      setBusy(false);
    }
  };

  const working = busy || opening;

  return (
    <>
      {servers.length === 0 ? (
        <>
          <div className="page-header">
            <h1 className="page-title">{t.servers.welcome(firstName)}</h1>
            <p className="page-lede">{t.servers.welcomeLede}</p>
          </div>

          {listError && (
            <p className="inline-error" role="alert">
              {listError}
            </p>
          )}

          <div className="start-grid">
            <section className="start-card" aria-labelledby="start-create">
              <h2 id="start-create" className="start-title">{t.servers.startTitle}</h2>
              <p className="start-text">{t.servers.startText}</p>
              <button className="btn" onClick={() => setDialog("create")} disabled={working}>
                {t.servers.createFirst}
              </button>
            </section>
            <section className="start-card" aria-labelledby="start-join">
              <h2 id="start-join" className="start-title">{t.servers.joinTitle}</h2>
              <p className="start-text">{t.servers.joinText}</p>
              <JoinInvite quiet />
            </section>
          </div>

          <p className="start-more">
            <Link href={pathTo(lang, "about")}>{t.servers.rolesLink}</Link>
          </p>
        </>
      ) : (
        <>
          <div className="page-header page-header-row">
            <div>
              <h1 className="page-title">{t.servers.title}</h1>
              <p className="page-lede">{t.servers.lede}</p>
            </div>
            <div className="page-actions">
              <button className="btn btn-secondary" onClick={() => setDialog("join")} disabled={working}>
                {t.servers.joinWithInvite}
              </button>
              <button className="btn" onClick={() => setDialog("create")} disabled={working}>
                {t.servers.create}
              </button>
            </div>
          </div>

          {listError && (
            <p className="inline-error" role="alert">
              {listError}
            </p>
          )}

          <ul className="server-rows">
            {servers.map((server) => {
              const isOwner = server.role === "OWNER";
              const confirming = confirmDeleteId === server.id;
              return (
                <li key={server.id} className="server-row">
                  <div className="server-row-main">
                    <Avatar
                      className={`server-mark server-mark-${server.role.toLowerCase()}`}
                      name={server.name}
                      pictureId={server.iconId ?? null}
                     
                    />
                    <div className="server-row-text">
                      <h2 className="server-row-name">
                        <Link href={pathTo(lang, "server", { id: server.id })} className="server-row-link">
                          {server.name}
                        </Link>
                        {(server.unread || server.mentions > 0) && (
                          <>
                            {server.unread && <span className="unread-dot" aria-hidden="true" />}
                            {server.mentions > 0 && (
                              <span className="mention-badge" aria-hidden="true">
                                {server.mentions}
                              </span>
                            )}
                            <span className="sr-only">
                              {server.mentions > 0 ? t.unread.serverMentions(server.mentions) : t.unread.server}
                            </span>
                          </>
                        )}
                      </h2>
                      {server.description && <p className="server-row-description">{server.description}</p>}
                      <p className="server-row-meta">
                        <span className={`role-label role-${server.role.toLowerCase()}`}>
                          {t.common.roles[server.role] ?? server.role}
                        </span>
                        <span>{t.servers.members(server.memberCount)}</span>
                        {/* An owner's row says it once, on the switch below; for the others it is a chip */}
                        {server.isRestricted && !isOwner && (
                          <span className="chip">
                            <Icon name="lock" size={12} /> {t.servers.guestsReadOnly}
                          </span>
                        )}
                      </p>
                      {server.last ? (
                        <p className="server-row-last">
                          <span className="server-row-last-text">
                            <span className="server-row-last-author">{server.last.author}:</span> {server.last.text}
                          </span>
                          <span className="server-row-last-time">{server.last.ago}</span>
                        </p>
                      ) : (
                        <p className="server-row-last server-row-last-empty">{t.servers.noMessages}</p>
                      )}
                    </div>
                  </div>

                  {confirming ? (
                    <div className="server-row-confirm" role="alert">
                      <p>
                        {t.servers.confirmDelete(server.name)}
                      </p>
                      <div className="server-row-actions">
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => setConfirmDeleteId(null)}
                          disabled={busy}
                        >
                          {t.servers.keep}
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() => handleDelete(server.id)}
                          disabled={busy}
                        >
                          {t.servers.deleteServer}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="server-row-side">
                      {isOwner && (
                        <label className="switch-field">
                          <span>{t.servers.guestsReadOnly}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={server.isRestricted}
                            aria-label={t.servers.guestsReadOnlyIn(server.name)}
                            className={`switch ${server.isRestricted ? "active" : ""}`}
                            onClick={() => handleToggleRestriction(server.id, server.isRestricted)}
                            disabled={busy}
                          >
                            <span className="switch-knob" />
                          </button>
                        </label>
                      )}
                      <div className="server-row-actions">
                        {isOwner && (
                          <button
                            className="btn btn-ghost btn-sm btn-danger-quiet"
                            onClick={() => setConfirmDeleteId(server.id)}
                            disabled={busy}
                          >
                            {t.servers.delete}
                          </button>
                        )}
                        {server.inviteCode !== undefined && (
                          <InviteControls
                            serverId={server.id}
                            inviteCode={server.inviteCode}
                            expiresAt={server.inviteExpiresAt ?? null}
                            maxUses={server.inviteMaxUses ?? null}
                            uses={server.inviteUses ?? 0}
                            disabled={busy}
                            onChange={(view) =>
                              setServers((prev) =>
                                prev.map((s) =>
                                  s.id === server.id
                                    ? { ...s, inviteCode: view.inviteCode, inviteExpiresAt: view.inviteExpiresAt, inviteMaxUses: view.inviteMaxUses, inviteUses: view.inviteUses }
                                    : s,
                                ),
                              )
                            }
                          />
                        )}
                        <Link href={pathTo(lang, "server", { id: server.id })} className="btn btn-sm">
                          {t.servers.open}
                        </Link>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {dialog && (
        <div className="modal-backdrop" onClick={() => setDialog(null)}>
          <div
            className="modal modal-form"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialog-title"
            onClick={(e) => e.stopPropagation()}
          >
            {dialog === "create" ? (
              <>
                <h2 id="dialog-title" className="modal-title">{t.servers.createTitle}</h2>

                {createError && (
                  <p className="inline-error" role="alert">
                    {createError}
                  </p>
                )}

                <form onSubmit={handleCreate}>
                  <div className="form-field">
                    <label htmlFor="server-name">{t.servers.name}</label>
                    <input
                      id="server-name"
                      type="text"
                      value={createName}
                      onChange={(e) => setCreateName(e.target.value)}
                      placeholder={t.servers.namePlaceholder}
                      required
                      maxLength={100}
                      disabled={working}
                      autoFocus
                    />
                  </div>

                  <fieldset className="type-field">
                    <legend>{t.servers.typeLegend}</legend>
                    {[
                      { restricted: false, title: t.servers.typeOpen, text: t.servers.typeOpenText },
                      { restricted: true, title: t.servers.typeRestricted, text: t.servers.typeRestrictedText },
                    ].map((option) => (
                      <label key={String(option.restricted)} className="type-option">
                        <input
                          type="radio"
                          name="server-type"
                          checked={createRestricted === option.restricted}
                          onChange={() => setCreateRestricted(option.restricted)}
                          disabled={working}
                        />
                        <span className="type-option-text">
                          <span className="type-option-title">{option.title}</span>
                          <span className="type-option-detail">{option.text}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>

                  <div className="modal-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => setDialog(null)} disabled={working}>
                      {t.common.cancel}
                    </button>
                    <button type="submit" className="btn" disabled={working}>
                      {working ? t.servers.creating : t.servers.create}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <h2 id="dialog-title" className="modal-title">{t.servers.joinTitle}</h2>
                <p className="modal-text">{t.servers.joinText}</p>
                <JoinInvite autoFocus />
                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setDialog(null)}>
                    {t.common.cancel}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
