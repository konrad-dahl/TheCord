"use client";

import type { MemberRole } from "@prisma/client";
import { useI18n } from "@/i18n/I18nProvider";
import { PRIVATE_CHANNELS_UNAVAILABLE } from "@/lib/private-channel-block";
import type { PublicUser } from "@/lib/public-user";

interface ChannelAccessFieldsProps {
  /** Keeps the ids of two forms on one page apart. */
  idPrefix: string;
  /** The channel's name, when it has one already, so the switch is named for a screen reader. */
  channelName?: string;
  isPrivate: boolean;
  onPrivateChange: (next: boolean) => void;
  /** The user ids of the guests who are picked. */
  picked: readonly string[];
  onPickedChange: (next: string[]) => void;
  /** The server's members, and each one's role by user id: only guests are offered, the owner and the moderators read every channel. */
  members: PublicUser[];
  roles: Record<string, MemberRole>;
  /** The channel is the last public one of the server: it cannot be made private. A channel that is private already can always be opened up. */
  lockedPublic?: boolean;
  /** No channel can be made private here (an encrypted server, for now): the switch is off and says why. */
  unavailable?: boolean;
  disabled?: boolean;
}

/**
 * The private switch of a channel and, when it is on, the list of guests to pick from. Shared by the form that adds a
 * channel and the one that changes who reads it. The owner and the moderators are not on the list: they see every channel.
 */
export default function ChannelAccessFields({
  idPrefix,
  channelName,
  isPrivate,
  onPrivateChange,
  picked,
  onPickedChange,
  members,
  roles,
  lockedPublic = false,
  unavailable = false,
  disabled = false,
}: ChannelAccessFieldsProps) {
  const { t, err } = useI18n();
  const guests = members.filter((member) => (roles[member.id] ?? "GUEST") === "GUEST");
  const chosen = new Set(picked);
  // Only a guest on the list counts: a person who became a moderator since is read anyway, and one who left is gone
  const count = guests.filter((guest) => chosen.has(guest.id)).length;
  const hintId = `${idPrefix}-private-hint`;
  const blocked = (lockedPublic || unavailable) && !isPrivate;

  const toggle = (id: string, on: boolean) => onPickedChange(on ? [...picked, id] : picked.filter((p) => p !== id));

  return (
    <div className="channel-access">
      <label className="switch-field channel-access-switch">
        <span>{t.channels.privateSwitch}</span>
        <button
          type="button"
          role="switch"
          aria-checked={isPrivate}
          aria-label={channelName ? t.channels.privateSwitchIn(channelName) : t.channels.privateSwitch}
          aria-describedby={hintId}
          className={`switch ${isPrivate ? "active" : ""}`}
          onClick={() => onPrivateChange(!isPrivate)}
          disabled={disabled || blocked}
        >
          <span className="switch-knob" />
        </button>
      </label>
      <p className="channel-hint" id={hintId}>
        {!blocked ? t.channels.privateHint : unavailable ? err(PRIVATE_CHANNELS_UNAVAILABLE) : t.channels.lastPublic}
      </p>

      {isPrivate && (
        <fieldset className="channel-people" disabled={disabled}>
          <legend className="channel-people-legend">{t.channels.accessPicker}</legend>
          <p className="channel-hint">{t.channels.accessLead}</p>
          {guests.length === 0 ? (
            <p className="channel-hint">{t.channels.accessNobody}</p>
          ) : (
            <ul className="channel-people-list">
              {guests.map((guest) => (
                <li key={guest.id}>
                  <label className="channel-person">
                    <input type="checkbox" checked={chosen.has(guest.id)} onChange={(event) => toggle(guest.id, event.target.checked)} />
                    <span className="channel-person-name">{guest.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="channel-hint channel-people-count" aria-live="polite">
            {t.channels.accessPicked(count)}
          </p>
        </fieldset>
      )}
    </div>
  );
}
