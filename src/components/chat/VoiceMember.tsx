"use client";

import type { ReactNode } from "react";
import Avatar from "@/components/Avatar";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import type { RealtimeVoiceParticipant } from "@/lib/realtime/bus";
import type { PublicUser } from "@/lib/public-user";
import { tintOf } from "@/lib/tint";

interface VoiceMemberProps {
  person: RealtimeVoiceParticipant;
  /** The person as the member list has them; undefined for someone who is gone from it. */
  user: PublicUser | undefined;
  speaking: boolean;
  isSelf: boolean;
  /** The small row under a channel in the channel list; the room's own row is larger and carries the moderator's actions. */
  compact?: boolean;
  /** What follows the name and the marks: the moderator's buttons in the room. */
  children?: ReactNode;
}

/**
 * One person in a voice channel: their picture with a ring while they speak, their name, and a mark for each thing that
 * keeps them from being heard (they muted themselves, they turned the sound off, a moderator muted them). Every mark is
 * an icon with the same words written for a screen reader, and the ring has its own written "speaking", so nothing rests on
 * colour alone. The name is a text node, cut with an ellipsis (the whole name is its title) so a long one never pushes the
 * marks or the buttons out of the row.
 */
export default function VoiceMember({ person, user, speaking, isSelf, compact = false, children }: VoiceMemberProps) {
  const { t } = useI18n();
  const name = user?.name ?? t.chat.deletedUser;

  return (
    <li className={`voice-member${user ? ` ${tintOf(user.id)}` : ""}${compact ? " is-compact" : ""}${speaking ? " is-speaking" : ""}`}>
      <span className="voice-avatar">
        <Avatar name={name} tintId={user?.id ?? null} pictureId={user?.avatarId ?? null} className={`avatar ${compact ? "avatar-xs" : "avatar-md"}`} />
      </span>
      <span className="voice-member-name" title={name}>
        {name}
        {isSelf && <span className="voice-you"> ({t.voice.you})</span>}
      </span>
      <span className="voice-marks">
        {speaking && <span className="sr-only">{t.voice.speaking}</span>}
        {person.serverMuted ? (
          <span className="voice-mark is-moderator" title={t.voice.mutedByModerator}>
            <Icon name="mic-off" size={14} />
            <span className="sr-only">{t.voice.mutedByModerator}</span>
          </span>
        ) : (
          person.muted && (
            <span className="voice-mark" title={t.voice.muted}>
              <Icon name="mic-off" size={14} />
              <span className="sr-only">{t.voice.muted}</span>
            </span>
          )
        )}
        {person.deafened && (
          <span className="voice-mark" title={t.voice.deafened}>
            <Icon name="headphones-off" size={14} />
            <span className="sr-only">{t.voice.deafened}</span>
          </span>
        )}
      </span>
      {children}
    </li>
  );
}
