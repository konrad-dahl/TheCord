"use client";

import { useState } from "react";
import type { MemberRole } from "@prisma/client";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { outranks } from "@/lib/moderation";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import { participantsIn, type VoiceState } from "@/lib/voice/state";
import type { VoiceConnection, VoiceProblem } from "./useVoice";
import SoundSettings from "./SoundSettings";
import { useVoiceNotes } from "./useVoiceNotes";
import VoiceMember from "./VoiceMember";

interface VoicePanelProps {
  serverId: string;
  channel: RealtimeChannel;
  /** Every channel of the server: the other voice ones are where a moderator can move someone to. */
  channels: RealtimeChannel[];
  voice: VoiceState;
  members: PublicUser[];
  currentUserId: string;
  currentRole: MemberRole;
  connection: VoiceConnection;
}

/** Whether a device that is not a member's may still have the keys to the call: a note then says so, and the room does not say the opposite. */
const othersMayHaveKeys = ({ lingering, held }: VoiceConnection) => lingering || held === "owed_removal" || held === "uncertified_device" || held === "unknown_person";

/** The sentence for a problem the connection ran into. */
export function useProblemText() {
  const { t, err } = useI18n();
  return (problem: VoiceProblem): string => {
    switch (problem.kind) {
      case "unavailable":
        return t.voice.unavailable;
      case "noMedia":
        return t.voice.noMedia;
      case "timedOut":
        return t.voice.timedOut(
          new Date(problem.until).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
          problem.reason,
        );
      case "failed":
        return err(problem.message);
      case "connect":
        return t.voice.connect;
      case "replaced":
        return t.voice.replaced;
      case "lost":
        return t.voice.lost;
      case "microphone":
        return t.voice.microphone;
      case "notEncrypted":
        return t.voice.notEncrypted;
      case "needsDevice":
        return t.voice.needsDevice;
      case "notInGroup":
        return t.voice.notInGroup;
      case "noKey":
        return t.voice.noKey;
      case "cannotEncrypt":
        return t.voice.cannotEncrypt;
      case "unprotected":
        return t.voice.unprotected;
    }
  };
}

/**
 * A voice channel in the place of the messages: who is in it and who is speaking, the buttons to join and leave, and for
 * the person in the room their microphone and their sound. An owner sees mute and move on every moderator and guest, a
 * moderator on every guest (the ladder of a kick: the server refuses the rest, so a button never offers what it will
 * not do). The panel is the chat area's own, so on a phone it is the panel in the middle of the row, like the messages.
 */
export default function VoicePanel({ serverId, channel, channels, voice, members, currentUserId, currentRole, connection }: VoicePanelProps) {
  const { t, err } = useI18n();
  const problemText = useProblemText();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const people = participantsIn(voice, channel.id);
  const userOf = (id: string) => members.find((m) => m.id === id);
  const self = voice.participants[currentUserId];
  const here = connection.channelId === channel.id;
  const joined = here && connection.status === "connected";
  const joining = here && (connection.status === "joining" || connection.status === "reconnecting");
  const notes = useVoiceNotes(connection, voice, members);
  // No call is made in a private channel, so nobody can be moved into one
  const otherRooms = channels.filter((c) => c.kind === "VOICE" && c.id !== channel.id && !c.isPrivate);

  const moderate = async (memberId: string, userId: string, body: { muted?: boolean; moveTo?: string }) => {
    setActionError(null);
    setBusyId(userId);
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${memberId}/voice`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setActionError(typeof data.error === "string" ? err(data.error) : t.voice.actionFailed);
      }
    } catch {
      setActionError(t.voice.actionFailed);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="voice-panel" aria-label={t.channels.voiceChannel(channel.name)}>
      <div className="voice-body">
        <h3 className="voice-roster-title">
          {t.voice.roster(channel.name)} <span className="count">{people.length}</span>
          <span className="sr-only"> ({t.voice.count(people.length)})</span>
        </h3>

        {actionError && (
          <p className="inline-error" role="alert">
            {actionError}
          </p>
        )}

        {people.length === 0 ? (
          <p className="voice-empty">{t.voice.empty}</p>
        ) : (
          <ul className="voice-room">
            {people.map((person) => {
              const user = userOf(person.userId);
              const name = user?.name ?? t.chat.deletedUser;
              const canAct = person.userId !== currentUserId && outranks(currentRole, person.role);
              return (
                <VoiceMember key={person.userId} person={person} user={user} speaking={Boolean(voice.speaking[person.userId])} isSelf={person.userId === currentUserId}>
                  {canAct && (
                    <span className="voice-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon voice-action"
                        aria-label={person.serverMuted ? t.voice.unmuteMember(name) : t.voice.muteMember(name)}
                        title={person.serverMuted ? t.voice.unmuteMember(name) : t.voice.muteMember(name)}
                        disabled={busyId === person.userId}
                        onClick={() => moderate(person.memberId, person.userId, { muted: !person.serverMuted })}
                      >
                        <Icon name={person.serverMuted ? "mic-off" : "mic"} />
                      </button>
                      {otherRooms.length > 0 && (
                        <select
                          className="voice-move"
                          aria-label={t.voice.moveMember(name)}
                          value=""
                          disabled={busyId === person.userId}
                          onChange={(event) => event.target.value && moderate(person.memberId, person.userId, { moveTo: event.target.value })}
                        >
                          <option value="">{t.voice.moveTo}</option>
                          {otherRooms.map((room) => (
                            <option key={room.id} value={room.id}>
                              {room.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </span>
                  )}
                </VoiceMember>
              );
            })}
          </ul>
        )}
      </div>

      <div className="voice-footer">
        {connection.problem && (
          <p className="notice voice-note" role="alert">
            {problemText(connection.problem)}
          </p>
        )}
        {joined && !connection.canSpeak && (
          <p className="voice-note" role="status">
            {self?.serverMuted ? t.voice.moderatorMuted : t.voice.listener}
          </p>
        )}
        {joined && connection.canSpeak && self?.serverMuted && (
          <p className="voice-note" role="status">
            {t.voice.moderatorMuted}
          </p>
        )}

        {/* This device's own word: it is encrypting this call, and nothing the server says shows or hides it */}
        {joined && connection.encrypted && (
          <p className="voice-note voice-secured">
            <Icon name="lock" size={14} />
            <span>{othersMayHaveKeys(connection) ? t.voice.encryptedOnly : t.voice.encrypted}</span>
          </p>
        )}
        {here && notes.unlisted && (
          <p className="notice voice-note" role="alert">
            {notes.unlisted}
          </p>
        )}
        {joined && connection.lingering && (
          <p className="voice-note" role="status">
            {t.voice.lingering}
          </p>
        )}
        {here && notes.held && (
          <p className="voice-note" role="status">
            {notes.held}
          </p>
        )}

        {here ? (
          <div className="voice-controls" role="group" aria-label={t.voice.connectedTo(channel.name)}>
            <button
              type="button"
              className={`btn btn-secondary voice-toggle${self?.muted || self?.serverMuted || connection.held ? " is-off" : ""}`}
              disabled={!joined || !connection.canSpeak || Boolean(self?.serverMuted)}
              onClick={() => connection.setMuted(!self?.muted)}
            >
              <Icon name={self?.muted || self?.serverMuted || connection.held ? "mic-off" : "mic"} />
              <span>{self?.muted ? t.voice.unmute : t.voice.mute}</span>
            </button>
            <button
              type="button"
              className={`btn btn-secondary voice-toggle${self?.deafened ? " is-off" : ""}`}
              disabled={!joined}
              onClick={() => connection.setDeafened(!self?.deafened)}
            >
              <Icon name={self?.deafened ? "headphones-off" : "headphones"} />
              <span>{self?.deafened ? t.voice.undeafen : t.voice.deafen}</span>
            </button>
            <button type="button" className="btn btn-ghost btn-danger-quiet voice-leave" onClick={connection.leave}>
              <Icon name="log-out" />
              <span>{t.voice.leave}</span>
            </button>
          </div>
        ) : (
          <button type="button" className="btn voice-join" disabled={joining} onClick={() => connection.join(channel.id)}>
            <Icon name="volume" />
            <span>{joining ? t.voice.joining : t.voice.join}</span>
          </button>
        )}
        {joined && connection.audioBlocked && (
          <p className="voice-note voice-sound-note" role="status">
            <span>{t.voice.soundBlocked}</span>
            <button type="button" className="btn btn-secondary" onClick={connection.enableAudio}>
              <Icon name="volume" />
              <span>{t.voice.enableSound}</span>
            </button>
          </p>
        )}
        {joining && connection.status === "reconnecting" && (
          <p className="voice-note" role="status">
            {t.voice.reconnecting}
          </p>
        )}
        <SoundSettings choice={connection.sound} inUse={connection.microphone} onChange={connection.setSound} />
      </div>
    </section>
  );
}
