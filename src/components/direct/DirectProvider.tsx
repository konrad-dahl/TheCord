"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DirectEvent } from "@/lib/realtime/direct";
import { langOf, pathTo } from "@/site/routes";

/** What a listener gets: the stream's events, and `connected` each time the stream opens (so it can fetch what it missed). */
export type DirectSignal = DirectEvent | { type: "connected" };

interface DirectContextValue {
  /** The provider is mounted: the person is signed in and has accepted the terms. */
  enabled: boolean;
  /** The stream has been gone for a few seconds. */
  reconnecting: boolean;
  /** Listen to the stream. Returns the function that stops the listening. */
  subscribe: (listener: (signal: DirectSignal) => void) => () => void;
}

const idle: DirectContextValue = {
  enabled: false,
  reconnecting: false,
  subscribe: () => () => {},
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
  "notifications.changed",
  "join.waiting",
  "e2ee.message",
  "e2ee.keys.changed",
  "e2ee.enrolment.requested",
  "e2ee.enrolment.approved",
  "e2ee.device.ready",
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
 * The stream gives no reason when it is refused, so a page that is refused asks once: somebody whose account was suspended while
 * the page was open is taken to the start page, which says why, and does not sit before a page that tries to reconnect.
 */
async function leaveIfSuspended(): Promise<void> {
  const answer = await fetch("/api/chat/me", { cache: "no-store" });
  if (answer.status !== 403 || (await answer.json()).error !== "account_suspended") return;
  window.location.assign(pathTo(langOf(window.location.pathname), "home"));
}

/**
 * The person's one live connection to GET /api/me/stream, shared by every page that listens: the messages pages, a server's page
 * and the parts that follow a changed setting or a removal. Each (re)connect is told to the listeners, so they read what happened
 * while it was down. Mounted only for a person who has accepted the terms, so the stream is never opened to be refused.
 */
export default function DirectProvider({ children }: { children: ReactNode }) {
  const [reconnecting, setReconnecting] = useState(false);
  const listeners = useRef(new Set<(signal: DirectSignal) => void>());

  useEffect(() => {
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let noteTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;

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

    const connect = () => {
      const stream = new EventSource("/api/me/stream");
      source = stream;
      beginOutage();

      stream.onopen = () => {
        attempts = 0;
        endOutage();
        emit({ type: "connected" });
      };

      for (const type of EVENT_TYPES) {
        stream.addEventListener(type, (message) => {
          try {
            emit(JSON.parse((message as MessageEvent<string>).data) as DirectEvent);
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
          if (!disposed && attempts === 0) void leaveIfSuspended().catch(() => {});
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

  const value = useMemo<DirectContextValue>(
    () => ({ enabled: true, reconnecting, subscribe }),
    [reconnecting, subscribe],
  );

  return <DirectContext.Provider value={value}>{children}</DirectContext.Provider>;
}
