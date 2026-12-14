"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MemberRole } from "@prisma/client";
import { useDebug } from "@/contexts/DebugContext";
import Icon from "@/components/Icon";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { onlineFirst, stateOf } from "@/lib/realtime/presence-state";
import { usePresence } from "./PresenceContext";
import { pathTo } from "@/site/routes";

interface Member {
  id: string;
  role: MemberRole;
  user: PublicUser;
}

interface MembersListProps {
  members: Member[];
  currentUserId: string;
  currentUserRole: MemberRole;
  serverId: string;
}

export default function MembersList({
  members,
  currentUserId,
  currentUserRole,
  serverId,
}: MembersListProps) {
  const [membersList, setMembersList] = useState<Member[]>(members);
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null);
  const [kickingMemberId, setKickingMemberId] = useState<string | null>(null);
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [confirmKickId, setConfirmKickId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { isDebug, logAction } = useDebug();
  const { lang, t, err } = useI18n();
  const presence = usePresence();
  const router = useRouter();
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);

  const isOwner = currentUserRole === MemberRole.OWNER;
  const isModerator = currentUserRole === MemberRole.MODERATOR;

  const handleRoleChange = async (memberId: string, newRole: MemberRole) => {
    setUpdatingMemberId(memberId);
    setActionError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ role: newRole }),
      });

      const data = await res.json();

      if (!res.ok) {
        // Log debug action for failed role change
        if (isDebug) {
          logAction("PATCH", `/api/servers/${serverId}/members/${memberId}`, res.status, err(data.error || "Failed to update role"));
        }
        throw new Error(data.error || "Failed to update role");
      }

      // Log debug action for successful role change
      if (isDebug) {
        logAction("PATCH", `/api/servers/${serverId}/members/${memberId}`, res.status, t.members.roleUpdated(t.common.roles[newRole] ?? newRole));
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
      if (isDebug) logAction("POST", "/api/conversations", res.status, res.ok ? t.direct.message : err(data.error || "Failed to open conversation"));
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

  const handleKickMember = async (member: Member) => {
    setConfirmKickId(null);
    setActionError(null);
    setKickingMemberId(member.id);
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${member.id}`, {
        method: "DELETE",
        credentials: "include",
      });

      const data = await res.json();

      if (!res.ok) {
        // Log debug action for failed kick
        if (isDebug) {
          logAction("DELETE", `/api/servers/${serverId}/members/${member.id}`, res.status, err(data.error || "Failed to kick member"));
        }
        throw new Error(data.error || "Failed to kick member");
      }

      // Log debug action for successful kick
      if (isDebug) {
        logAction("DELETE", `/api/servers/${serverId}/members/${member.id}`, res.status, t.members.kicked);
      }

      // Remove from local state
      setMembersList((prev) => prev.filter((m) => m.id !== member.id));
    } catch (error) {
      console.error("Failed to kick member:", error);
      setActionError(err(error instanceof Error ? error.message : "Failed to kick member"));
    } finally {
      setKickingMemberId(null);
    }
  };

  // Group members by role (use local state)
  // Within each role the ones who are online come first
  const inRole = (role: MemberRole) =>
    onlineFirst(
      membersList.filter((m) => m.role === role),
      (m) => m.user.id,
      presence,
    );
  const owners = inRole(MemberRole.OWNER);
  const moderators = inRole(MemberRole.MODERATOR);
  const guests = inRole(MemberRole.GUEST);

  const renderMember = (member: Member) => {
    const isCurrentUser = member.user.id === currentUserId;
    const isExpanded = expandedMemberId === member.id;
    const roleColor =
      member.role === MemberRole.OWNER
        ? "var(--color-accent)"
        : member.role === MemberRole.MODERATOR
        ? "var(--color-signal)"
        : "var(--color-text-secondary)";

    const canManageRole =
      isOwner && member.role !== MemberRole.OWNER && !isCurrentUser;
    const isUpdating = updatingMemberId === member.id;

    // Kick permissions: Owner can kick anyone (except self), Mod can kick guests
    const canKick =
      !isCurrentUser &&
      member.role !== MemberRole.OWNER &&
      (isOwner || (isModerator && member.role === MemberRole.GUEST));
    const isKicking = kickingMemberId === member.id;
    const presenceState = stateOf(presence, member.user.id);
    const presenceLabel = t.members.presence[presenceState];

    // In debug mode, show ALL actions (even on owners, except managing self)
    const showManageRole = canManageRole || (isDebug && !isCurrentUser);
    const showKick = canKick || (isDebug && !isCurrentUser);
    const hasActions = showManageRole || showKick;

    const toggleExpand = () => {
      if (!hasActions) return;
      setExpandedMemberId(isExpanded ? null : member.id);
    };

    return (
      <div
        key={member.id}
        className={`member-item ${isCurrentUser ? "is-current-user" : ""}`}
      >
        {/* Main Row: Avatar + Email + Chevron */}
        <div
          className={`member-row ${hasActions ? "clickable" : ""}`}
          onClick={hasActions ? toggleExpand : undefined}
        >
          <div className="member-avatar-wrap">
            <div
              className="avatar avatar-sm bg-tertiary member-avatar"
              style={{ borderColor: roleColor }}
            >
              {member.user.name[0].toUpperCase()}
            </div>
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
              style={{ color: roleColor }}
            >
              {member.user.name}
            </p>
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

          {/* Chevron (only if has actions) */}
          {hasActions && (
            <div className={`member-chevron ${isExpanded ? "expanded" : ""}`}>
              <Icon name="chevron-down" />
            </div>
          )}
        </div>

        {/* Expandable Actions Row */}
        {hasActions && isExpanded && (
          <div className="member-actions">
            {/* Role Management (Owner only, or debug mode) */}
            {showManageRole && (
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
                      title={isDebug && !canManageRole ? t.members.blocked : t.members.changeRole}
                    >
                      {isDebug && <option value="OWNER">{t.common.roles.OWNER}</option>}
                      <option value="MODERATOR">{t.common.roles.MODERATOR}</option>
                      <option value="GUEST">{t.common.roles.GUEST}</option>
                    </select>
                  </>
                )}
              </div>
            )}

            {/* Kick Button (Owner/Moderator, or debug mode) */}
            {showKick && (
              confirmKickId === member.id ? (
                <span className="member-confirm">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmKickId(null);
                    }}
                    className="btn btn-ghost btn-sm"
                  >
                    {t.members.keep}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleKickMember(member);
                    }}
                    disabled={isKicking}
                    className="btn btn-sm btn-danger"
                  >
                    {t.members.removeName(member.user.name)}
                  </button>
                </span>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmKickId(member.id);
                  }}
                  disabled={isKicking || isUpdating}
                  className="btn btn-ghost btn-sm btn-danger-quiet"
                  title={isDebug && !canKick ? t.members.blocked : t.members.removeTitle}
                >
                  {isKicking ? t.members.removing : t.members.remove}
                </button>
              )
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

      {/* Owners */}
      {owners.length > 0 && (
        <div className="member-group">
          <p className="member-group-label">
            {t.common.rolesPlural.OWNER} <span className="count">{owners.length}</span>
          </p>
          <div className="flex flex-col gap-xs">
            {owners.map(renderMember)}
          </div>
        </div>
      )}

      {/* Moderators */}
      {moderators.length > 0 && (
        <div className="member-group">
          <p className="member-group-label">
            {t.common.rolesPlural.MODERATOR} <span className="count">{moderators.length}</span>
          </p>
          <div className="flex flex-col gap-xs">
            {moderators.map(renderMember)}
          </div>
        </div>
      )}

      {/* Guests */}
      {guests.length > 0 && (
        <div className="member-group">
          <p className="member-group-label">
            {t.common.rolesPlural.GUEST} <span className="count">{guests.length}</span>
          </p>
          <div className="flex flex-col gap-xs">
            {guests.map(renderMember)}
          </div>
        </div>
      )}
    </div>
  );
}
