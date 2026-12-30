"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DirectEvent } from "@/lib/realtime/direct";

/** What a listener gets: the stream's events, and `connected` each time the stream opens (so it can fetch what it missed). */
export type DirectSignal = DirectEvent | { type: "connected" };

interface DirectContextValue {
  /** The provider is mounted: the person is signed in and has accepted the terms. */
  enabled: boolean;
  /** Unread direct messages in all conversations, for the header. */
  unreadTotal: number;
  /** The stream has been gone for a few seconds. */
  reconnecting: boolean;
  /** Listen to the stream. Returns the function that stops the listening. */
  subscribe: (listener: (signal: DirectSignal) => void) => () => void;
  /** The conversation on screen and at its newest message, or null: a message that arrives in it is not counted as unread. */
  setSeeing: (conversationId: string | null) => void;
  /** Ask the server for the unread total again (after a read, or a message that was deleted). */
  refresh: () => void;
}

const idle: DirectContextValue = {
  enabled: false,
  unreadTotal: 0,
  reconnecting: false,
  subscribe: () => () => {},
  setSeeing: () => {},
  refresh: () => {},
};

const DirectContext = createContext<DirectContextValue>(idle);

export function useDirect(): DirectContextValue {
  return useContext(DirectContext);
}

/** How long the connection has to be gone before the pages say so. A blink of a reconnect shows nothing. */
const RECONNECTING_NOTE_AFTER_MS = 3_000;
// A new connection after the browser gave up on the old one: 3 s, doubling, at most 30 s.
const RETRY_MIN_MS = 3_000;
const RETRY_MAX_MS = 30_000;

// The e2ee.* events are sent only while the server's encryption switch is on (they carry nothing readable: ids, numbers and, for a
// stored message, its ciphertext);
// the pages that mount the device's client listen for them here, and with the switch off none ever arrives.
const EVENT_TYPES = [
  "dm.created",
  "dm.updated",
  "dm.deleted",
  "dm.read",
  "mention.created",
  "notifications.changed",
  "e2ee.message",
  "e2ee.keys.changed",
  "e2ee.enrolment.requested",
  "e2ee.enrolment.approved",
  // A server's group: a device asked to join it (an owner's or a moderator's device admits it), a member was approved to join the
  // server, and someone's devices are owed a removal. Content-free too: a group or a server id.
  "e2ee.join.requested",
  "e2ee.join.approved",
  "e2ee.join.admitted",
  "e2ee.removal",
  // A commit moved a group to its next epoch: a call takes its key from it
  "e2ee.epoch",
  "e2ee.group.restarted",
] as const satisfies readonly DirectEvent["type"][];

/**
 * The person's one live connection to GET /api/me/stream, shared by the header (the unread total), the messages
 * pages (the list and the open conversation) and the browser notifications (direct messages and mentions). Everything
 * is driven by the stream's events: a message, a read or a delete asks the server for the unread total, and each
 * (re)connect asks again, so what happened while the connection was down is counted. Mounted only for a person who
 * has accepted the terms, so the stream is never opened to be refused.
 */
export default function DirectProvider({ initialUnread, children }: { initialUnread: number; children: ReactNode }) {
  const [unreadTotal, setUnreadTotal] = useState(initialUnread);
  const [reconnecting, setReconnecting] = useState(false);
  const listeners = useRef(new Set<(signal: DirectSignal) => void>());
  const seeing = useRef<string | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let noteTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let latest = 0;

    const refresh = async () => {
      const id = ++latest;
      try {
        const res = await fetch("/api/conversations/unread", { credentials: "include" });
        if (!res.ok || disposed || id !== latest) return;
        const data = await res.json();
        if (typeof data.total === "number") setUnreadTotal(data.total);
      } catch {
        // The next event or reconnect asks again.
      }
    };
    refreshRef.current = () => void refresh();

    const emit = (signal: DirectSignal) => {
      for (const listener of [...listeners.current]) listener(signal);
    };

    const beginOutage = () => {
      if (noteTimer === undefined) noteTimer = setTimeout(() => setReconnecting(true), RECONNECTING_NOTE_AFTER_MS);
    };
    const endOutage = () => {
      clearTimeout(noteTimer);
      noteTimer = undefined;
      setReconnecting(false);
    };

    const handle = (event: DirectEvent) => {
      if (event.type === "dm.created") {
        // A message in the conversation on screen is read as it arrives; anywhere else the server says what is unread now
        if (seeing.current !== event.message.conversationId) void refresh();
      } else if (event.type === "dm.read" || event.type === "dm.deleted") {
        // A read or a delete can change the count, and only the server knows by how much
        void refresh();
      }
      emit(event);
    };

    const connect = () => {
      const stream = new EventSource("/api/me/stream");
      source = stream;
      beginOutage();

      stream.onopen = () => {
        attempts = 0;
        endOutage();
        void refresh();
        emit({ type: "connected" });
      };

      for (const type of EVENT_TYPES) {
        stream.addEventListener(type, (message) => {
          try {
            handle(JSON.parse((message as MessageEvent<string>).data) as DirectEvent);
          } catch (error) {
            console.error("Unreadable stream event:", error);
          }
        });
      }

      stream.onerror = () => {
        beginOutage();
        // A dropped connection is retried by the browser. A closed one will not be: make a new one.
        if (stream.readyState === EventSource.CLOSED) {
          stream.close();
          if (!disposed && !reconnectTimer) {
            reconnectTimer = setTimeout(
              () => {
                reconnectTimer = undefined;
                connect();
              },
              Math.min(RETRY_MIN_MS * 2 ** attempts++, RETRY_MAX_MS),
            );
          }
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      refreshRef.current = () => {};
      source?.close();
      clearTimeout(reconnectTimer);
      clearTimeout(noteTimer);
    };
  }, []);

  const subscribe = useCallback((listener: (signal: DirectSignal) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const setSeeing = useCallback((conversationId: string | null) => {
    seeing.current = conversationId;
  }, []);
  const refresh = useCallback(() => refreshRef.current(), []);

  const value = useMemo<DirectContextValue>(
    () => ({ enabled: true, unreadTotal, reconnecting, subscribe, setSeeing, refresh }),
    [unreadTotal, reconnecting, subscribe, setSeeing, refresh],
  );

  return <DirectContext.Provider value={value}>{children}</DirectContext.Provider>;
}
