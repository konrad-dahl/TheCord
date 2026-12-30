"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import { participantsIn, type VoiceState } from "@/lib/voice/state";
import type { VoiceConnection } from "./useVoice";

/** A person comes and goes on the list and in the room at slightly different moments; this long apart is no such moment. */
const UNLISTED_AFTER_MS = 3_000;

/** The people who are connected to the call and have not been on its list for a while. */
function useUnlisted(connected: string[], listed: ReadonlySet<string>): string[] {
  const now = connected.filter((id) => !listed.has(id)).join(" ");
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(now), now ? UNLISTED_AFTER_MS : 0);
    return () => clearTimeout(timer);
  }, [now]);
  const stayed = new Set(settled.split(" "));
  return now ? now.split(" ").filter((id) => stayed.has(id)) : [];
}

/**
 * What a person in a call has to know about it wherever they are reading, in the room and in the dock: who is connected without
 * being on the list, and why their microphone is closed. Null while there is nothing to say.
 */
export function useVoiceNotes(connection: VoiceConnection, voice: VoiceState, members: PublicUser[]): { unlisted: string | null; held: string | null } {
  const { t } = useI18n();
  const listed = new Set(connection.channelId ? participantsIn(voice, connection.channelId).map((person) => person.userId) : []);
  const unlisted = useUnlisted(connection.present, listed);
  const names = (ids: string[]) => ids.map((id) => members.find((m) => m.id === id)?.name ?? t.voice.unknownPerson).join(", ");
  const { held, unvouched } = connection;
  return {
    unlisted: unlisted.length > 0 ? t.voice.unlisted(names(unlisted)) : null,
    held: held === "uncertified_device" && unvouched.length > 0 ? t.voice.unvouched(names(unvouched)) : held && t.voice.held[held],
  };
}
