"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MemberRole } from "@prisma/client";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { onlineFirst, stateOf } from "@/lib/realtime/presence-state";
import { usePutOut } from "./GroupPeople";
import { usePresence } from "./PresenceContext";
import { tintOf } from "@/lib/tint";
import { pathTo } from "@/site/routes";
import { outranks, REASON_MAX, TIMEOUT_PRESET_SECONDS } from "@/lib/moderation";
import SafetyChoices, { type SafetyMode } from "@/components/safety/SafetyChoices";
import { fetchWithReverification } from "@/lib/reverify-client";

interface Member {
  id: string;
  role: MemberRole;
  user: PublicUser;
}

/** The moderation form that is open on a member: what it will do. */
type ModerationKind = "kick" | "timeout" | "ban";

interface MembersListProps {
  members: Member[];
  currentUserId: string;
  currentUserRole: MemberRole;
  serverId: string;
  /** Who is timed out and until when (person id to an ISO time), for an owner or a moderator; the list keeps it current after their own actions. */
  timeouts?: Record<string, string>;
}

export default function MembersList({
  members,
  currentUserId,
  currentUserRole,
  serverId,
  timeouts = {},
}: MembersListProps) {
  const [membersList, setMembersList] = useState<Member[]>(members);
  // The page asks again when a role changes (member.updated): the members it sends win over the ones held here. They are
  // compared by value, since the page builds a new array on every render.
  const sent = JSON.stringify(members);
  const [sentSeen, setSentSeen] = useState(sent);
  if (sentSeen !== sent) {
    setSentSeen(sent);
    setMembersList(members);
  }
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  const [kickingMemberId, setKickingMemberId] = useState<string | null>(null);
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  // The moderation form open on one member (a kick, a time-out or a ban), what has been typed in it and the length chosen
  const [form, setForm] = useState<{ memberId: string; kind: ModerationKind } | null>(null);
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState<number>(TIMEOUT_PRESET_SECONDS[3]);
  const [timeoutUntil, setTimeoutUntil] = useState<Record<string, string>>(timeouts);
  const [liftingId, setLiftingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The block and report choices of one member (the "more" button on their row): who it is open on, and what it shows
  const [safety, setSafety] = useState<{ memberId: string; mode: SafetyMode } | null>(null);
  // The row whose button takes the focus back once its choices close, so a keyboard user is not left on nothing
  const refocus = useRef<string | null>(null);
  const formId = useId();

  // A time-out ends at its time: one timer is set for the soonest end, and the entries that are over are dropped. Nothing
  // checks again and again; a new time-out or a lifted one sets the timer anew.
  useEffect(() => {
    const ends = Object.values(timeoutUntil).map((until) => Date.parse(until));
    if (ends.length === 0) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setTimeoutUntil((prev) => {
        const kept = Object.entries(prev).filter(([, until]) => Date.parse(until) > now);
        return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
      });
    }, Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [timeoutUntil]);
  const { lang, t, err } = useI18n();
  const presence = usePresence();
  const putOut = usePutOut(serverId);
  const router = useRouter();
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);

  const isOwner = currentUserRole === MemberRole.OWNER;

  const handleRoleChange = async (memberId: string, newRole: MemberRole) => {
    setUpdatingMemberId(memberId);
    setActionError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}/members/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ role: newRole }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to update role");
      }

      const { member: updatedMember } = data;

      // Update local state
      setMembersList((prev) =>
        prev.map((m) => (m.id === memberId ? updatedMember : m))
      );
    } catch (error) {
      console.error("Failed to update role:", error);
      setActionError(err(error instanceof Error ? error.message : "Failed to update member role"));
    } finally {
      setUpdatingMemberId(null);
    }
  };

  /** Open the direct conversation with this person (the one the two already have, or a new one) and go to it. */
  const openConversation = async (userId: string) => {
    setActionError(null);
    setOpeningUserId(userId);
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.conversation?.id) {
        setActionError(typeof data.error === "string" ? err(data.error) : t.direct.openFailed);
        setOpeningUserId(null);
        return;
      }
      router.push(pathTo(lang, "conversation", { id: data.conversation.id }));
    } catch (error) {
      console.error("Failed to open conversation:", error);
      setActionError(t.direct.openFailed);
      setOpeningUserId(null);
    }
  };

  const closeSafety = (memberId: string) => {
    refocus.current = memberId;
    setSafety(null);
  };

  useEffect(() => {
    if (safety !== null || refocus.current === null) return;
    const memberId = refocus.current;
    refocus.current = null;
    document.querySelector<HTMLElement>(`[data-safety-toggle="${CSS.escape(memberId)}"]`)?.focus();
  }, [safety]);

  const openForm = (memberId: string, kind: ModerationKind) => {
    setActionError(null);
    setReason("");
    setForm({ memberId, kind });
  };

  /** Send the open form: a kick, a ban or a time-out, each with its reason. The route checks the ladder again. */
  const submitForm = async (member: Member) => {
    if (!form || form.memberId !== member.id) return;
    const text = reason.trim();
    // A ban and a time-out are given with a reason, which the member sees; a kick may go without
    if (form.kind !== "kick" && !text) {
      setActionError(t.moderation.reasonRequired);
      return;
    }

    const base = `/api/servers/${serverId}/members/${member.id}`;
    const request =
      form.kind === "kick"
        ? { path: base, method: "DELETE", body: text ? { reason: text } : null, fallback: "Failed to kick member" }
        : form.kind === "ban"
          ? { path: `${base}/ban`, method: "POST", body: { reason: text }, fallback: "Failed to ban member" }
          : {
              path: `${base}/timeout`,
              method: "PUT",
              body: { durationSeconds: duration, reason: text },
              fallback: "Failed to time out member",
            };

    setActionError(null);
    setKickingMemberId(member.id);
    try {
      const res = await fetchWithReverification(request.path, {
        method: request.method,
        credentials: "include",
        ...(request.body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body) }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data.error || request.fallback);
      }

      setForm(null);
      setReason("");
      if (form.kind === "timeout") {
        setTimeoutUntil((prev) => ({ ...prev, [member.user.id]: data.timeout.until }));
      } else {
        // Removed or banned: the person is no longer in the list
        setMembersList((prev) => prev.filter((m) => m.id !== member.id));
        putOut(member.user.id);
      }
    } catch (error) {
      console.error("Moderation action failed:", error);
      setActionError(err(error instanceof Error ? error.message : request.fallback));
    } finally {
      setKickingMemberId(null);
    }
  };

  /** End a time-out before its time. */
  const liftTimeout = async (member: Member) => {
    const path = `/api/servers/${serverId}/members/${member.id}/timeout`;
    setActionError(null);
    setLiftingId(member.id);
    try {
      const res = await fetch(path, { method: "DELETE", credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to lift the time-out");
      }
      setTimeoutUntil((prev) => Object.fromEntries(Object.entries(prev).filter(([userId]) => userId !== member.user.id)));
    } catch (error) {
      console.error("Failed to lift the time-out:", error);
      setActionError(err(error instanceof Error ? error.message : "Failed to lift the time-out"));
    } finally {
      setLiftingId(null);
    }
  };

  // Who is here comes first. In each part the owner stands on top, then the moderators, then everybody else.
  const inOrder = [MemberRole.OWNER, MemberRole.MODERATOR, MemberRole.GUEST].flatMap((role) =>
    onlineFirst(
      membersList.filter((m) => m.role === role),
      (m) => m.user.id,
      presence,
    ),
  );
  const isHere = (m: Member) => stateOf(presence, m.user.id) !== "offline";
  const groups = [
    { key: "here", label: t.members.here, people: inOrder.filter(isHere) },
    { key: "away", label: t.members.away, people: inOrder.filter((m) => !isHere(m)) },
  ];

  const renderMember = (member: Member) => {
    const isCurrentUser = member.user.id === currentUserId;
    const isExpanded = expandedMemberId === member.id;
    const canManageRole =
      isOwner && member.role !== MemberRole.OWNER && !isCurrentUser;
    const isUpdating = updatingMemberId === member.id;

    // Kick, ban and time-out follow one ladder (canKickMember): a role acts only on a role below its own, never on itself
    const canKick = !isCurrentUser && outranks(currentUserRole, member.role);
    const isKicking = kickingMemberId === member.id;
    const timedOutUntil = timeoutUntil[member.user.id];
    const isTimedOut = timedOutUntil !== undefined;
    const openKind = form?.memberId === member.id ? form.kind : null;
    const presenceState = stateOf(presence, member.user.id);
    const presenceLabel = t.members.presence[presenceState];

    const hasActions = canManageRole || canKick;
    const confirmLabel =
      openKind === "ban" ? t.moderation.confirmBan(member.user.name)
      : openKind === "timeout" ? t.moderation.confirmTimeout(member.user.name)
      : t.members.removeName(member.user.name);

    const toggleExpand = () => {
      if (!hasActions) return;
      setSafety(null);
      setExpandedMemberId(isExpanded ? null : member.id);
    };

    return (
      <div
        key={member.id}
        className={`member-item ${tintOf(member.user.id)}${isCurrentUser ? " is-current-user" : ""}${isHere(member) ? "" : " is-away"}`}
      >
        {/* The row: picture, name and buttons. A press anywhere on the row opens the actions; the button at its end is the keyboard's. */}
        <div
          className={`member-row ${hasActions ? "clickable" : ""}`}
          onClick={hasActions ? toggleExpand : undefined}
        >
          <div className="member-avatar-wrap">
            <Avatar
              className="avatar avatar-sm member-avatar"
              name={member.user.name}
              tintId={member.user.id}
              pictureId={member.user.avatarId}
            />
            <span
              className={`presence-dot presence-${presenceState}`}
              role="img"
              aria-label={presenceLabel}
              title={presenceLabel}
            />
          </div>
          <div className="member-info">
            <p
              className="member-name"
            >
              {member.user.name}
            </p>
            {/* Only the ones who run the server are told apart: for everybody else the word would say nothing */}
            {member.role !== MemberRole.GUEST && <p className="member-role">{t.common.roles[member.role]}</p>}
          </div>
          {isCurrentUser && <span className="member-you">{t.members.you}</span>}

          {/* A direct message to this person: a server the two share is what makes it possible */}
          {!isCurrentUser && (
            <button
              type="button"
              className="btn btn-ghost btn-icon member-message"
              onClick={(e) => {
                e.stopPropagation();
                void openConversation(member.user.id);
              }}
              disabled={openingUserId === member.user.id}
              title={t.direct.messageTitle(member.user.name)}
              aria-label={t.direct.messageTitle(member.user.name)}
            >
              <Icon name="message" />
            </button>
          )}

          {/* Block and report: open to everyone on everyone else. For an owner or a moderator it is in the one panel with what they may do */}
          {!isCurrentUser && !hasActions && (
            <button
              type="button"
              className="btn btn-ghost btn-icon member-safety-toggle"
              data-safety-toggle={member.id}
              onClick={(e) => {
                e.stopPropagation();
                setSafety((open) => (open?.memberId === member.id ? null : { memberId: member.id, mode: "menu" }));
              }}
              title={t.safety.moreTitle(member.user.name)}
              aria-label={t.safety.moreTitle(member.user.name)}
              aria-expanded={safety?.memberId === member.id}
            >
              <Icon name="more" />
            </button>
          )}

          {/* What an owner or a moderator may do about this person, blocking and reporting included */}
          {hasActions && (
            <button
              type="button"
              className={`btn btn-ghost btn-icon member-chevron${isExpanded ? " expanded" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand();
              }}
              data-safety-toggle={member.id}
              title={t.members.actionsFor(member.user.name)}
              aria-label={t.members.actionsFor(member.user.name)}
              aria-expanded={isExpanded}
            >
              <Icon name="more" />
            </button>
          )}
        </div>

        {/* Block and report this person */}
        {!isCurrentUser && !hasActions && safety?.memberId === member.id && (
          <div className="member-safety">
            <SafetyChoices
              userId={member.user.id}
              name={member.user.name}
              serverId={serverId}
              mode={safety.mode}
              onMode={(mode) => setSafety({ memberId: member.id, mode })}
              onClose={() => closeSafety(member.id)}
            />
          </div>
        )}

        {/* Everything one can do about this person, as a menu under the row */}
        {hasActions && isExpanded && (
          <div className="member-actions">
            {/* Role Management (owner only) */}
            {canManageRole && (
              <div className="flex-1">
                {isUpdating ? (
                  <span className="text-xs text-secondary">{t.members.updatingRole}</span>
                ) : (
                  <>
                    <select
                      value={member.role}
                      onChange={(e) => {
                        e.stopPropagation();
                        handleRoleChange(member.id, e.target.value as MemberRole);
                      }}
                      className="member-role-select"
                      aria-label={t.members.changeRoleOf(member.user.name)}
                      title={t.members.changeRole}
                    >
                      <option value="MODERATOR">{t.common.roles.MODERATOR}</option>
                      <option value="GUEST">{t.common.roles.GUEST}</option>
                    </select>
                  </>
                )}
              </div>
            )}

            {/* Moderation (owner and moderators): the ladder of the kick decides who may act on whom */}
            {canKick && (
              <div className="member-moderation">
                {isTimedOut && (
                  <span className="member-timeout-badge">
                    <Icon name="clock" size={12} />{" "}
                    {t.moderation.timedOutBadge(
                      new Date(timedOutUntil).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
                    )}
                  </span>
                )}
                {isTimedOut && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void liftTimeout(member);
                    }}
                    disabled={liftingId === member.id}
                    className="btn btn-ghost btn-sm"
                    title={t.moderation.liftTitle}
                  >
                    {liftingId === member.id ? t.moderation.working : t.moderation.liftTimeout}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openForm(member.id, "timeout");
                  }}
                  disabled={isKicking || isUpdating}
                  aria-expanded={openKind === "timeout"}
                  className="btn btn-ghost btn-sm"
                  title={t.moderation.timeoutTitle}
                >
                  <Icon name="clock" size={14} /> {t.moderation.timeout}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openForm(member.id, "ban");
                  }}
                  disabled={isKicking || isUpdating}
                  aria-expanded={openKind === "ban"}
                  className="btn btn-ghost btn-sm btn-danger-quiet"
                  title={t.moderation.banTitle}
                >
                  <Icon name="ban" size={14} /> {t.moderation.ban}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openForm(member.id, "kick");
                  }}
                  disabled={isKicking || isUpdating}
                  aria-expanded={openKind === "kick"}
                  className="btn btn-ghost btn-sm btn-danger-quiet"
                  title={t.members.removeTitle}
                >
                  <Icon name="log-out" size={14} /> {isKicking && openKind === "kick" ? t.members.removing : t.members.remove}
                </button>
              </div>
            )}

            {/* Blocking and reporting, which everybody has */}
            {!openKind && (
              <SafetyChoices
                userId={member.user.id}
                name={member.user.name}
                serverId={serverId}
                mode={safety?.memberId === member.id ? safety.mode : "menu"}
                onMode={(mode) => setSafety({ memberId: member.id, mode })}
                onClose={() => {
                  setSafety(null);
                  setExpandedMemberId(null);
                  document.querySelector<HTMLElement>(`[data-safety-toggle="${CSS.escape(member.id)}"]`)?.focus();
                }}
              />
            )}

            {/* The form of the action that was chosen: a length (time-out), a reason, and the button that sends it */}
            {canKick && openKind && (
              <form
                className="member-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitForm(member);
                }}
              >
                {openKind === "timeout" && (
                  <div className="member-form-field">
                    <label htmlFor={`${formId}-length-${member.id}`}>{t.moderation.lengthLabel}</label>
                    <select
                      id={`${formId}-length-${member.id}`}
                      value={duration}
                      onChange={(e) => setDuration(Number(e.target.value))}
                    >
                      {TIMEOUT_PRESET_SECONDS.map((seconds) => (
                        <option key={seconds} value={seconds}>
                          {t.moderation.duration(seconds)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="member-form-field">
                  <label htmlFor={`${formId}-reason-${member.id}`}>
                    {openKind === "kick" ? t.moderation.reasonOptionalLabel : t.moderation.reasonLabel}
                  </label>
                  <input
                    id={`${formId}-reason-${member.id}`}
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={REASON_MAX}
                    placeholder={t.moderation.reasonPlaceholder}
                    autoComplete="off"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setForm(null);
                    }}
                  />
                </div>
                <div className="member-form-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>
                    {t.common.cancel}
                  </button>
                  <button type="submit" className="btn btn-sm btn-danger" disabled={isKicking}>
                    {isKicking ? t.moderation.working : confirmLabel}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="members-sidebar">
      <h2 className="section-label members-title">
        {t.members.title} <span className="count">{membersList.length}</span>
      </h2>

      {actionError && (
        <p className="inline-error" role="alert">
          {actionError}
        </p>
      )}

      {groups.map(
        ({ key, label, people }) =>
          people.length > 0 && (
            <div key={key} className="member-group">
              <p className="member-group-label">
                {label} <span className="count">{people.length}</span>
              </p>
              <div className="flex flex-col">{people.map(renderMember)}</div>
            </div>
          ),
      )}
    </div>
  );
}
