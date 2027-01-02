"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeVoiceParticipant, WireEvent } from "@/lib/realtime/bus";
import { loadCapture, saveCapture, type CaptureChoice } from "@/lib/voice/capture";
import { micOpen, type VoiceHeard } from "@/lib/voice/state";
import { KeyFollower } from "@/lib/voice/key-follower";
import type { VoiceDrop, VoiceEncryption, VoiceTransport, VoiceTransportFactory } from "@/lib/voice/transport";
import type { VoiceHold, VoiceKeySource, VoiceRefusal } from "@/lib/voice/types";

/** What a person is told when they are not in the room they asked for. */
export type VoiceProblem =
  | { kind: "unavailable" }
  | { kind: "noMedia" }
  | { kind: "timedOut"; until: string; reason: string }
  | { kind: "failed"; message: string }
  | { kind: "connect" }
  | { kind: "replaced" }
  | { kind: "lost" }
  | { kind: "microphone" }
  /** Calls are end-to-end encrypted: this page has no keys for any, this device cannot join, or this browser cannot make one. */
  | { kind: "notEncrypted" }
  | { kind: VoiceRefusal }
  | { kind: "cannotEncrypt" }
  /** The sound of the call could not be protected, so the call was ended. */
  | { kind: "unprotected" };

export type VoiceStatus = "idle" | "joining" | "connected" | "reconnecting";

export interface VoiceConnection {
  /** The room the person is in or is joining; null when they are in none. */
  channelId: string | null;
  status: VoiceStatus;
  /** Whether the room lets them speak: false for a guest of a restricted server. A moderator's mute is not in it; it is in the person's own entry (serverMuted). */
  canSpeak: boolean;
  problem: VoiceProblem | null;
  /** This device is in a call whose sound it encrypts itself, with keys the server does not have. No word of the server's is in it. */
  encrypted: boolean;
  /** Why the microphone is closed though the person has it open. It opens by itself when the reason is gone. */
  held: VoiceHold | null;
  /** While it is held for a device nothing vouches for: the people the server says such a device is of. */
  unvouched: string[];
  /** A revoked device, or one of a deleted account, is still in the server's group until an owner's or a moderator's device takes it out. */
  lingering: boolean;
  /** The people connected to the room, by the media server's word, this one left out: the list may lack one. */
  present: string[];
  /** The browser will not play the others' sound until the person taps (enableAudio is that tap's answer). */
  audioBlocked: boolean;
  /** The microphone and its processing, as this device has them for every call. */
  sound: CaptureChoice;
  /** The name of the microphone that is open now; null when none is. */
  microphone: string | null;
  setSound: (choice: CaptureChoice) => void;
  join: (channelId: string) => void;
  leave: () => void;
  /** Start the sound after the browser asked for a tap; call it from the tap. */
  enableAudio: () => void;
  setMuted: (muted: boolean) => void;
  setDeafened: (deafened: boolean) => void;
  /** Feed it the stream's voice events about this person, so a move, a removal or a deleted room is followed. */
  onServerEvent: (event: WireEvent) => void;
}

interface Options {
  serverId: string;
  userId: string;
  /** The person's own entry in the voice picture, or undefined when they are in no room. */
  self: RealtimeVoiceParticipant | undefined;
  /** The factory for the media connection; null when the build has none. */
  createTransport: VoiceTransportFactory | null;
  /** Put an event into the workspace's picture of voice (the answer of a request is applied at once, the stream's copy is the same), or what this device hears. */
  dispatch: (event: WireEvent | VoiceHeard) => void;
  /** The keys of the server's calls. Null, and there is no call: none is made without them, whatever the server says of this page. */
  encryption: VoiceKeySource | null;
}

const NOBODY: string[] = [];
const FREE = { hold: null, people: NOBODY };
/** The refusals and failures that a try after a drop makes nothing final of: the next one may go through. */
const PASSING: ReadonlySet<VoiceProblem["kind"]> = new Set(["failed", "connect", "noKey", "notInGroup"]);

/** After a connection drops for good, a new try after this long, doubling to the cap, for this many tries. */
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 20_000;
const RETRY_LIMIT = 5;

/** How long the stream has to say why the media server took the person out, before the call is given up as lost. */
const REASON_WAIT_MS = 5_000;

/**
 * How long a call may have been gone before it no longer comes back by itself. A laptop that slept for an hour would open its
 * microphone when the lid is lifted; the person presses join instead. A hidden tab's timers may run only once a minute, so the
 * limit stays well above that.
 */
const AWAY_LIMIT_MS = 120_000;
const ALIVE_EVERY_MS = 5_000;
/** After a gap in the page's own time, how long the connection has to show that it was gone. One that stays up never was. */
const DOUBT_MS = 60_000;

/** Why a join comes back by itself: its connection dropped, it was taken out and nobody has said why, or a moderator moved the person. */
type Again = "dropped" | "removed" | "moved";

const roomPath = (serverId: string, channelId: string) => `/api/servers/${serverId}/channels/${channelId}/voice`;

/**
 * The person's one voice connection in this server's workspace. It lives above the channel the person is looking at, so
 * they can read another channel while they talk. The server holds the truth about who is in a room (the stream carries
 * it); this holds the media connection and keeps it in step: joining asks the server for a token and connects with it,
 * and the microphone follows the person's own choices and the moderators' (open only when nothing has closed it).
 *
 * Leaving is told to the server on purpose, and also when the page goes away (the browser's pagehide), when it cannot
 * wait for the answer. A connection that drops for good is joined again with a new token, a few times, so a person
 * who was removed in the meantime is refused by the server and not let back in by an old token.
 *
 * Every call is end-to-end encrypted. Nothing is asked of the server before this device is in the server's group and holds the
 * call's key; the connection is made with that key and a KeyFollower keeps it on the right one, closing the microphone while it
 * cannot. Who is speaking is what this device hears: it goes into the picture here and to nobody else.
 */
export function useVoice({ serverId, userId, self, createTransport, dispatch, encryption }: Options): VoiceConnection {
  const [channelId, setChannelId] = useState<string | null>(null);
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [canSpeak, setCanSpeak] = useState(false);
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [encrypted, setEncrypted] = useState(false);
  const [{ hold, people }, setHeld] = useState<{ hold: VoiceHold | null; people: string[] }>(FREE);
  // How many times a hold has ended: one that came and went between two draws closed the microphone too, and it is opened again
  const [releases, setReleases] = useState(0);
  const [lingering, setLingering] = useState(false);
  const [present, setPresent] = useState<string[]>(NOBODY);
  const [sound, setSoundShown] = useState(loadCapture);
  const [microphone, setMicrophoneName] = useState<string | null>(null);

  const transport = useRef<VoiceTransport | null>(null);
  // Each join (and each leave) starts a new attempt; an answer that arrives for an older one is dropped
  const attempt = useRef(0);
  const room = useRef<string | null>(null);
  // From a join's start until the server has answered it
  const asking = useRef(false);
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; tries: number; run: ((hurried?: boolean) => void) | null }>({ timer: null, tries: 0, run: null });
  // The join this is, from the press of the button through drops and moves: the person's place is this one's only while the server has
  // it under this id. `since` is when the server gave it, and the choices are the person's, for a place that has to be made again
  const seat = useRef<{ id: string; since?: string; muted: boolean; deafened: boolean }>({ id: "", muted: false, deafened: false });
  useEffect(() => {
    if (self) Object.assign(seat.current, { muted: self.muted, deafened: self.deafened });
  }, [self]);
  // When this device last knew its call to be alive. A computer that sleeps runs nothing, so the time of the drop is not it: the
  // drop is heard of first when it wakes
  const alive = useRef(0);
  const doubt = useRef<number | null>(null);
  const latest = useRef({ dispatch, createTransport, serverId, encryption });
  useEffect(() => {
    latest.current = { dispatch, createTransport, serverId, encryption };
  });
  // What keeps the call's key right, and the people this device hears speaking, with the room they are in
  const follower = useRef<KeyFollower | null>(null);
  const heard = useRef(new Map<string, string>());
  // The newest choice, for a connection that is made after it
  const capture = useRef(sound);

  const stopRetry = useCallback(() => {
    if (retry.current.timer) clearTimeout(retry.current.timer);
    retry.current = { timer: null, tries: 0, run: null };
  }, []);

  /** The call is over for this device: it follows no key, holds nothing and hears nobody. */
  const endCall = useCallback(() => {
    follower.current?.stop();
    follower.current = null;
    setEncrypted(false);
    setHeld(FREE);
    setLingering(false);
    setPresent(NOBODY);
    setMicrophoneName(null);
    for (const [who, channel] of heard.current) latest.current.dispatch({ type: "voice.heard", channelId: channel, userId: who, speaking: false });
    heard.current.clear();
  }, []);

  const dropTransport = useCallback(async () => {
    const current = transport.current;
    transport.current = null;
    endCall();
    if (current) await current.disconnect().catch(() => {});
  }, [endCall]);

  const patch = useCallback(async (channel: string, body: Record<string, boolean>) => {
    const res = await fetch(roomPath(latest.current.serverId, channel), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
    });
    return res.ok ? ((await res.json()) as { participant: RealtimeVoiceParticipant }).participant : null;
  }, []);

  // join and retryLater call each other (a try after a drop is a join): the ref is how the earlier one reaches the later
  const joinRef = useRef<(target: string, tries?: number, again?: Again) => Promise<void>>(async () => {});

  /** Gives this device's place back. A page that goes away cannot wait for the answer, which keepalive lets it. */
  const giveBack = useCallback((channel: string, keepalive = false) => {
    void fetch(`${roomPath(latest.current.serverId, channel)}?seat=${seat.current.id}`, { method: "DELETE", credentials: "include", keepalive }).catch(() => {});
  }, []);

  const tellLeft = useCallback(
    (channel: string) => {
      giveBack(channel);
      latest.current.dispatch({ type: "voice.left", channelId: channel, userId });
    },
    [giveBack, userId],
  );

  const giveUp = useCallback(
    (target: string) => {
      attempt.current += 1;
      room.current = null;
      asking.current = false;
      stopRetry();
      void dropTransport();
      setChannelId(null);
      setStatus("idle");
      setCanSpeak(false);
      setAudioBlocked(false);
      setProblem({ kind: "lost" });
      tellLeft(target);
    },
    [dropTransport, stopRetry, tellLeft],
  );

  /** Ends the call when it has been gone for too long to come back by itself, and says whether it did. */
  const goneTooLong = useCallback(
    (target: string) => {
      if (Date.now() - alive.current <= AWAY_LIMIT_MS) return false;
      giveUp(target);
      return true;
    },
    [giveUp],
  );

  const retryLater = useCallback(
    (target: string, tries: number, again: Again = "dropped") => {
      if (tries >= RETRY_LIMIT) return giveUp(target);
      setStatus("reconnecting");
      // A try again after a connection that failed: the wait grows with every try, and a leave cancels it
      const wait = Math.min(RETRY_MIN_MS * 2 ** tries, RETRY_MAX_MS);
      if (retry.current.timer) clearTimeout(retry.current.timer);
      // A try that is made early, because the person is back, is not one of the few
      const run = (hurried = false) => {
        const next = hurried ? Math.max(tries, 1) : tries + 1;
        retry.current = { timer: null, tries: next, run: null };
        if (room.current === target) void joinRef.current(target, next, again);
      };
      retry.current = { tries: tries + 1, timer: setTimeout(run, wait), run };
    },
    [giveUp],
  );

  const join = useCallback(
    async (target: string, tries = 0, again: Again = "dropped") => {
      doubt.current = null;
      if (tries === 0) alive.current = Date.now();
      else if (goneTooLong(target)) return;
      const make = latest.current.createTransport;
      const mine = ++attempt.current;
      room.current = target;
      asking.current = true;
      // Not asked for by the server or a timer: the person pressed join, and this is a new one
      if (tries === 0) seat.current = { id: crypto.randomUUID(), muted: false, deafened: false };
      setChannelId(target);
      setProblem(null);
      if (!make) {
        room.current = null;
        setChannelId(null);
        setStatus("idle");
        setProblem({ kind: "noMedia" });
        return;
      }

      setStatus(tries > 0 && again === "dropped" ? "reconnecting" : "joining");
      await dropTransport();

      const fail = (next: VoiceProblem, final = false) => {
        if (attempt.current !== mine) return;
        endCall();
        // A try after a drop that fails for a reason of the network is tried again, a few times
        if (tries > 0 && !final && PASSING.has(next.kind)) {
          retryLater(target, tries, again);
          return;
        }
        room.current = null;
        setChannelId(null);
        setStatus("idle");
        setCanSpeak(false);
        setAudioBlocked(false);
        setProblem(next);
      };

      // The key before anything is asked of the server, so nobody is in a room they cannot hear or be heard in
      const source = latest.current.encryption;
      if (!source) return fail({ kind: "notEncrypted" });
      const entry = await source.enter();
      if (attempt.current !== mine) return;
      if ("refused" in entry) return fail({ kind: entry.refused });
      const held = (why: VoiceHold | null, whose: string[]) => {
        setHeld({ hold: why, people: whose });
        if (!why) setReleases((n) => n + 1);
      };
      const keys = new KeyFollower(source, target, held, setLingering);
      follower.current = keys;
      let encryption: VoiceEncryption;
      try {
        encryption = { self: entry.self, key: await keys.start() };
      } catch (error) {
        // The person is told that there is no key; what stood in the way is for whoever reads the log
        console.error("Failed to get the key for the call:", error);
        return fail({ kind: "noKey" });
      }
      if (attempt.current !== mine) return;

      let answer: { url: string; token: string; canSpeak: boolean; canSpeakIfUnmuted?: boolean; participant: RealtimeVoiceParticipant };
      try {
        const res = await fetch(roomPath(latest.current.serverId, target), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceId: encryption.self.deviceId, voiceE2ee: 1, seat: seat.current.id, ...(tries > 0 ? { again: { why: again, since: seat.current.since, muted: seat.current.muted, deafened: seat.current.deafened } } : {}) }),
        });
        if (attempt.current !== mine) return;
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          if (res.status === 503) return fail({ kind: "unavailable" });
          if (res.status === 403 && data.error === "timed_out") return fail({ kind: "timedOut", until: data.until, reason: data.reason });
          if (res.status === 409 && data.code === "device_not_in_group") return fail({ kind: "notInGroup" });
          // What happened while this device was away: the person is in the call from another one, was moved, or is in none
          if (res.status === 409 && data.code === "elsewhere") return fail({ kind: "replaced" });
          if (res.status === 409 && data.code === "ended") return fail({ kind: "lost" });
          if (tries > 0 && res.status === 409 && data.code === "moved" && typeof data.channelId === "string") {
            return tries < RETRY_LIMIT ? void joinRef.current(data.channelId, tries + 1, "moved") : fail({ kind: "lost" });
          }
          // Kicked, banned, or the room closed to them while nothing reached this device: another try would hear the same
          const final = res.status === 403 || res.status === 404;
          return fail({ kind: "failed", message: typeof data.error === "string" ? data.error : "Failed to join the voice channel" }, final);
        }
        answer = await res.json();
      } catch {
        return fail({ kind: "failed", message: "Failed to join the voice channel" });
      }
      // The computer may have slept while the server answered
      if (attempt.current !== mine || goneTooLong(target)) return;
      asking.current = false;
      seat.current.since = answer.participant.joinedAt;

      latest.current.dispatch({ type: "voice.joined", participant: answer.participant });
      const next = latest.current.createTransport!({
        onHeard: (who, speaking) => {
          if (transport.current !== next) return;
          if (speaking) heard.current.set(who, target);
          else heard.current.delete(who);
          latest.current.dispatch({ type: "voice.heard", channelId: target, userId: who, speaking });
        },
        onPresent: (userIds) => {
          if (transport.current === next) setPresent(userIds);
        },
        onKeyNeeded: () => {
          if (transport.current === next) follower.current?.needed();
        },
        onMicrophone: (label) => {
          if (transport.current === next) setMicrophoneName(label);
        },
        onAudioBlocked: (blocked) => {
          if (transport.current === next) setAudioBlocked(blocked);
        },
        onReconnected: () => {
          if (transport.current === next) goneTooLong(target);
        },
        onDisconnected: (reason: VoiceDrop) => {
          if (transport.current !== next) return;
          transport.current = null;
          endCall();
          setAudioBlocked(false);
          if ((reason === "removed" || reason === "dropped") && goneTooLong(target)) return;
          if (reason === "replaced") {
            // Another window took the place. Its join already moved the row; this one only lets go.
            room.current = null;
            setChannelId(null);
            setStatus("idle");
            setProblem({ kind: "replaced" });
          } else if (reason === "unprotected") {
            room.current = null;
            setChannelId(null);
            setStatus("idle");
            setProblem({ kind: "unprotected" });
            tellLeft(target);
          } else if (reason === "removed") {
            // The server took the person out of this room: it says why (a move, a kick, a closed room) on the stream
            setStatus("joining");
            // It was said while the stream was down, and is not said again: the server is asked, which lets nobody back who was taken out
            setTimeout(() => {
              if (attempt.current === mine && room.current === target) void joinRef.current(target, 1, "removed");
            }, REASON_WAIT_MS);
          } else {
            retryLater(target, retry.current.tries);
          }
        },
      });
      transport.current = next;
      void next.setCapture(capture.current);

      try {
        const connecting = next.connect(answer.url, answer.token, encryption);
        // From here the keys go to the connection, also while it is being made
        follower.current?.attach(next);
        await connecting;
      } catch (error) {
        if (attempt.current !== mine) return;
        transport.current = null;
        await next.disconnect().catch(() => {});
        const why = (error as Error)?.name;
        const kind = why === "EncryptionUnsupportedError" ? "cannotEncrypt" : why === "UnprotectedCallError" ? "unprotected" : "connect";
        // A person who is tried again for keeps their place: the word that they left would come back on the stream and end the tries
        if (tries === 0 || !PASSING.has(kind)) tellLeft(target);
        return fail({ kind });
      }
      if (attempt.current !== mine) {
        await next.disconnect().catch(() => {});
        return;
      }
      if (goneTooLong(target)) return;
      alive.current = Date.now();
      stopRetry();
      // A moderator's mute is the participant's own flag, which a later event lifts: only the server's other rule is held here
      setCanSpeak(answer.canSpeakIfUnmuted ?? answer.canSpeak);
      setEncrypted(true);
      setStatus("connected");
    },
    [dropTransport, endCall, goneTooLong, retryLater, stopRetry, tellLeft],
  );

  useEffect(() => {
    if (status !== "connected" && status !== "joining") return;
    const timer = setInterval(() => {
      // A first join may wait long for its key; a return may not
      if (status === "joining" && seat.current.since) return;
      const now = Date.now();
      // The page stood still: the computer slept, or a phone in a pocket stopped its timers while the sound went on. The connection
      // knows which, and until it has said so the old time stands
      if (now - alive.current > AWAY_LIMIT_MS) {
        doubt.current ??= now;
        if (now - doubt.current < DOUBT_MS) return;
      }
      doubt.current = null;
      alive.current = now;
    }, ALIVE_EVERY_MS);
    return () => clearInterval(timer);
  }, [status]);

  useEffect(() => {
    joinRef.current = join;
  });

  const leave = useCallback(() => {
    const target = room.current;
    attempt.current += 1;
    room.current = null;
    stopRetry();
    setChannelId(null);
    setStatus("idle");
    setCanSpeak(false);
    setProblem(null);
    setAudioBlocked(false);
    void dropTransport();
    if (!target) return;
    latest.current.dispatch({ type: "voice.left", channelId: target, userId });
    giveBack(target, true);
  }, [dropTransport, giveBack, stopRetry, userId]);

  const enableAudio = useCallback(() => {
    void transport.current?.startAudio?.().catch(() => {});
  }, []);

  const setSound = useCallback((choice: CaptureChoice) => {
    capture.current = choice;
    setSoundShown(choice);
    saveCapture(choice);
    const current = transport.current;
    current
      ?.setCapture(choice)
      .then(() => setProblem((prev) => (prev?.kind === "microphone" ? null : prev)))
      .catch(() => {
        if (transport.current === current && capture.current === choice) setProblem({ kind: "microphone" });
      });
  }, []);

  const setMuted = useCallback(
    (muted: boolean) => {
      const target = room.current;
      if (!target) return;
      void patch(target, { muted })
        .then((participant) => participant && latest.current.dispatch({ type: "voice.updated", participant }))
        .catch(() => {});
    },
    [patch],
  );

  const setDeafened = useCallback(
    (deafened: boolean) => {
      const target = room.current;
      if (!target) return;
      void patch(target, { deafened })
        .then((participant) => participant && latest.current.dispatch({ type: "voice.updated", participant }))
        .catch(() => {});
    },
    [patch],
  );

  const onServerEvent = useCallback(
    (event: WireEvent) => {
      const target = room.current;
      if (!target) return;
      if (event.type === "voice.moved" && event.userId === userId) {
        void joinRef.current(event.channelId, 1, "moved");
      } else if (event.type === "voice.left" && event.userId === userId && event.channelId === target) {
        // Told while a join is being asked for, it is the end of the person's last connection (a crash, a lost network), which the media
        // server notices late. Somebody taken out in that moment has no place in the room, and the media server removes them.
        if (asking.current) return;
        // The server took the person out (kicked, timed out, the connection was reported ended): let go of the media too
        attempt.current += 1;
        room.current = null;
        stopRetry();
        setChannelId(null);
        setStatus("idle");
        setCanSpeak(false);
        setAudioBlocked(false);
        // To a computer that slept this is often the first word of its lost call, before the connection itself reports the drop
        if (Date.now() - alive.current > AWAY_LIMIT_MS) setProblem({ kind: "lost" });
        void dropTransport();
      } else if (event.type === "channel.deleted" && event.channel.id === target) {
        attempt.current += 1;
        room.current = null;
        stopRetry();
        setChannelId(null);
        setStatus("idle");
        setCanSpeak(false);
        setAudioBlocked(false);
        void dropTransport();
      }
    },
    [dropTransport, stopRetry, userId],
  );

  // The microphone is open only when the room lets the person speak and nothing has closed it; the sound is off while deafened
  const mayOpen = status === "connected" && canSpeak && Boolean(self) && micOpen(self!);
  const wantMic = mayOpen && !hold;
  const wantDeaf = status === "connected" && Boolean(self?.deafened);
  useEffect(() => {
    const current = transport.current;
    if (!current || status !== "connected") return;
    current.setDeafened(wantDeaf);
    current
      .setMicrophone(wantMic)
      .then(() => setProblem((prev) => (prev?.kind === "microphone" ? null : prev)))
      .catch(() => {
        // The browser refused the microphone (no permission, none attached): the person is in the room as a listener,
        // and is told so, since the room shows their microphone as open
        if (wantMic && transport.current === current) setProblem({ kind: "microphone" });
      });
  }, [wantMic, wantDeaf, status, releases]);

  // A page that goes away leaves the room: the browser lets a request with keepalive finish after the page is gone
  useEffect(() => {
    const onPageHide = () => {
      const target = room.current;
      if (target) giveBack(target, true);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      // The workspace is gone (another server, another page): leave the room and let go of the media
      onPageHide();
      attempt.current += 1;
      room.current = null;
      stopRetry();
      void dropTransport();
    };
  }, [dropTransport, giveBack, stopRetry]);

  // A phone that comes out of a pocket or finds its network again does not wait out a timer that stood still meanwhile
  useEffect(() => {
    const now = () => {
      const { timer, run } = retry.current;
      if (!timer || !run || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      run(true);
    };
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    return () => {
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
  }, []);

  return {
    channelId,
    status,
    canSpeak,
    problem,
    encrypted: encrypted && status === "connected",
    held: mayOpen ? hold : null,
    unvouched: mayOpen ? people : NOBODY,
    lingering,
    present,
    audioBlocked,
    sound,
    microphone,
    setSound,
    join: (target) => void join(target),
    leave,
    enableAudio,
    setMuted,
    setDeafened,
    onServerEvent,
  };
}
