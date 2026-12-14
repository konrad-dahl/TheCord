"use client";

import { useId } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { hasReacted, type ReactionGroup } from "@/lib/reactions";

/** The names a chip's tooltip lists before it says how many more there are. */
const NAMES_SHOWN = 12;

interface ReactionChipsProps {
  reactions: readonly ReactionGroup[];
  viewerId: string;
  /** The viewer may add a reaction (the rule for posting). Taking back their own is always possible. */
  canReact: boolean;
  onToggle: (emoji: string) => void;
}

/**
 * One chip per emoji on a message: the emoji and how many used it. A chip the viewer used is marked (`aria-pressed`)
 * and a click toggles it. The people behind a chip are listed by name in a tooltip that shows on hover and on keyboard
 * focus; the same text is the button's description, so a screen reader reads it too. A chip the viewer may not add
 * (a guest in a server that is read only for guests) stays a chip, with the list, and does nothing when pressed.
 */
export default function ReactionChips({ reactions, viewerId, canReact, onToggle }: ReactionChipsProps) {
  const { t } = useI18n();
  const prefix = useId();
  if (reactions.length === 0) return null;

  return (
    <div className="message-reactions">
      {reactions.map((group, index) => {
        const mine = hasReacted(reactions, group.emoji, viewerId);
        const blocked = !mine && !canReact;
        const names = group.users.map((u) => (u.id === viewerId ? t.members.you : u.name));
        // The viewer is listed first, then the others in the order they reacted
        names.sort((a, b) => Number(b === t.members.you) - Number(a === t.members.you));
        const shown = names.slice(0, NAMES_SHOWN).join(", ");
        const more = names.length - NAMES_SHOWN;
        const tipId = `${prefix}-${index}`;
        return (
          <span key={group.emoji} className="reaction-chip-wrap">
            <button
              type="button"
              className={`reaction-chip${mine ? " is-mine" : ""}`}
              aria-pressed={mine}
              aria-disabled={blocked || undefined}
              aria-label={t.chat.reactionLabel(group.emoji, group.count)}
              aria-describedby={tipId}
              title={blocked ? t.chat.reactionNoPermission : undefined}
              onClick={() => {
                if (!blocked) onToggle(group.emoji);
              }}
            >
              <span className="reaction-emoji" aria-hidden="true">
                {group.emoji}
              </span>
              <span className="reaction-count" aria-hidden="true">
                {group.count}
              </span>
            </button>
            <span id={tipId} role="tooltip" className="reaction-tip">
              {shown}
              {more > 0 ? ` ${t.chat.reactionOthers(more)}` : ""}
            </span>
          </span>
        );
      })}
    </div>
  );
}
