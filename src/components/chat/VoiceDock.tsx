"use client";

import Link from "next/link";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel, RealtimeVoiceParticipant } from "@/lib/realtime/bus";
import type { VoiceState } from "@/lib/voice/state";
import { pathTo } from "@/site/routes";
import type { VoiceConnection } from "./useVoice";
import { useVoiceNotes } from "./useVoiceNotes";

interface VoiceDockProps {
  serverId: string;
  channel: RealtimeChannel;
  self: RealtimeVoiceParticipant | undefined;
  voice: VoiceState;
  members: PublicUser[];
  connection: VoiceConnection;
}

/**
 * What stays in the channel column while the person is in a voice channel and reads another: which room they are in, and
 * the same three buttons as the room's own (microphone, sound, leave), so they can mute without going back to it. The name
 * is a link to the room. Somebody who is connected without being on the list is named here too, since the room may not be on show.
 */
export default function VoiceDock({ serverId, channel, self, voice, members, connection }: VoiceDockProps) {
  const { lang, t } = useI18n();
  const connected = connection.status === "connected";
  const notes = useVoiceNotes(connection, voice, members);

  return (
    <>
      {notes.unlisted && (
        <p className="notice voice-note voice-dock-note" role="status">
          {notes.unlisted}
        </p>
      )}
      <div className="voice-dock" role="group" aria-label={t.voice.connectedTo(channel.name)}>
        <Link href={pathTo(lang, "channel", { id: serverId, channelId: channel.id })} prefetch={false} className="voice-dock-room" title={channel.name}>
          <span className="voice-dock-status" title={notes.held ?? undefined}>
            {connection.held ? t.voice.micHeld : connected ? t.voice.connected : t.voice.reconnecting}
          </span>
          <span className="voice-dock-name">
            <Icon name="volume" size={14} />
            <span className="voice-dock-label">{channel.name}</span>
          </span>
        </Link>
        {connected && connection.audioBlocked && (
          <button type="button" className="btn btn-ghost btn-icon voice-dock-sound" aria-label={t.voice.enableSound} title={t.voice.soundBlocked} onClick={connection.enableAudio}>
            <Icon name="volume" />
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label={self?.muted ? t.voice.unmute : t.voice.mute}
          title={self?.muted ? t.voice.unmute : t.voice.mute}
          disabled={!connected || !connection.canSpeak || Boolean(self?.serverMuted)}
          onClick={() => connection.setMuted(!self?.muted)}
        >
          <Icon name={self?.muted || self?.serverMuted || connection.held ? "mic-off" : "mic"} />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label={self?.deafened ? t.voice.undeafen : t.voice.deafen}
          title={self?.deafened ? t.voice.undeafen : t.voice.deafen}
          disabled={!connected}
          onClick={() => connection.setDeafened(!self?.deafened)}
        >
          <Icon name={self?.deafened ? "headphones-off" : "headphones"} />
        </button>
        <button type="button" className="btn btn-ghost btn-icon" aria-label={t.voice.leave} title={t.voice.leave} onClick={connection.leave}>
          <Icon name="log-out" />
        </button>
      </div>
    </>
  );
}
