"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeEvent, WireEvent } from "@/lib/realtime/bus";
import { STREAM_SUPERSEDED } from "@/lib/realtime/superseded";

/** How long the connection has to be gone before the list says so. A blink of a reconnect shows nothing. */
export const RECONNECTING_NOTE_AFTER_MS = 3_000;
/** How long the stream has to stay unreachable before the list falls back to fetching the page on a timer. */
export const POLL_FALLBACK_AFTER_MS = 30_000;
export const POLL_FALLBACK_INTERVAL_MS = 5_000;

// A new connection after the browser gave up on the old one, and a new try after a failed page fetch: 3 s, doubling, at most 30 s.
const RETRY_MIN_MS = 3_000;
const RETRY_MAX_MS = 30_000;

const EVENT_TYPES = [
  "message.created",
  "message.updated",
  "message.deleted",
  "message.pinned",
  "message.unpinned",
  "reaction.added",
  "reaction.removed",
  "channel.created",
  "channel.updated",
  "channel.deleted",
  "server.updated",
  "member.removed",
  "member.updated",
  "member.timedout",
  "channel.read",
  "presence.changed",
  "typing",
  "voice.joined",
  "voice.updated",
  "voice.left",
  "voice.speaking",
  "voice.moved",
] as const satisfies readonly RealtimeEvent["type"][];

interface Options<Page, Scope extends string = string> {
  serverId: string;
  /** The viewer's own user id: when their membership is removed the stream ends for good. */
  userId: string;
  /** Fetch the recent page. Rejects when the fetch fails. `scope` is what `reload` asked for (a channel switch needs less than a reconnect). */
  loadPage: (scope?: Scope) => Promise<Page>;
  /** Put a fetched page into the list. */
  onPage: (page: Page) => void;
  /** Apply one event from the stream to the list. */
  onEvent: (event: WireEvent) => void;
  /** This page load's tab id. It goes in the stream's address, so the server can tell which tab a connection belongs to. */
  tab?: string;
  /** The stream opened (or reopened). */
  onConnected?: () => void;
}

/**
 * Keeps a server's message list live through GET /api/servers/[id]/stream.
 *
 * The page is fetched on mount and again every time the stream (re)connects, so whatever happened while it was
 * down is in the list; the browser's EventSource reconnects by itself. Events that arrive while a page is being
 * fetched are held and applied after it, in order, so a page that was read just before an event cannot undo it.
 * Nothing is shown while connected. Once the stream has been gone for 3 s `reconnecting` turns true, and after
 * 30 s without a connection the page is fetched every 5 s until the stream is back.
 *
 * EventSource gives up on its own for good on an answer that is not an event stream (a 502 from the proxy while a
 * new version starts, an expired session). Then a new EventSource is made, with a growing wait.
 *
 * The server closes a person's oldest stream to a server when they open a sixth, after sending `stream.superseded`.
 * That tab makes no new stream by itself (it would only close another tab's, and the tabs would take turns): it
 * keeps the list it has and connects again when the tab is shown (visibilitychange) or the person acts (`reload`).
 *
 * The connection belongs to the server, so it stays open when the viewer moves to another channel of it; `reload`
 * fetches the page again for the channel now on show, through the same path as a reconnect.
 */
export function useMessageStream<Page, Scope extends string = string>(options: Options<Page, Scope>): { reconnecting: boolean; reload: (scope?: Scope) => void } {
  const { serverId } = options;
  const [reconnecting, setReconnecting] = useState(false);
  const reloadRef = useRef<(scope?: Scope) => void>(() => {});
  const reload = useCallback((scope?: Scope) => reloadRef.current(scope), []);

  // The handlers change on every render; the connection must not. It reads the latest ones from here.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    let disposed = false; // the effect was cleaned up
    let ended = false; // the viewer was removed from the server: no more connecting, no more fetching
    let superseded = false; // the server closed this stream for a newer one: no connecting until the tab is shown or the person acts
    let source: EventSource | null = null;
    let inOutage = false;
    let reconnectAttempts = 0;
    let loadFailures = 0;
    let latestLoad = 0;
    let loading = 0;
    let held: WireEvent[] = [];

    let noteTimer: ReturnType<typeof setTimeout> | undefined;
    let pollStartTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let loadRetryTimer: ReturnType<typeof setTimeout> | undefined;

    const backoff = (attempts: number) => Math.min(RETRY_MIN_MS * 2 ** attempts, RETRY_MAX_MS);

    const flushHeld = () => {
      const events = held;
      held = [];
      if (!disposed) for (const event of events) latest.current.onEvent(event);
    };

    const load = async (scope?: Scope) => {
      const id = ++latestLoad;
      loading++;
      try {
        const page = await (scope === undefined ? latest.current.loadPage() : latest.current.loadPage(scope));
        // Only the newest request counts: an older answer that arrives late is a staler picture.
        if (!disposed && id === latestLoad) {
          latest.current.onPage(page);
          loadFailures = 0;
        }
      } catch (error) {
        console.error("Failed to fetch messages:", error);
        // Retry while nothing else will: the stream stays open, so no reconnect is coming to fetch again.
        if (!disposed && !ended && id === latestLoad && !loadRetryTimer && !pollTimer) {
          loadRetryTimer = setTimeout(() => {
            loadRetryTimer = undefined;
            void load();
          }, backoff(loadFailures++));
        }
      } finally {
        loading--;
        if (loading === 0) flushHeld();
      }
    };

    const beginOutage = () => {
      if (inOutage) return;
      inOutage = true;
      noteTimer = setTimeout(() => setReconnecting(true), RECONNECTING_NOTE_AFTER_MS);
      pollStartTimer = setTimeout(() => {
        void load();
        pollTimer = setInterval(() => void load(), POLL_FALLBACK_INTERVAL_MS);
      }, POLL_FALLBACK_AFTER_MS);
    };

    const endOutage = () => {
      inOutage = false;
      reconnectAttempts = 0;
      clearTimeout(noteTimer);
      clearTimeout(pollStartTimer);
      clearInterval(pollTimer);
      pollTimer = undefined;
      setReconnecting(false);
    };

    const handleEvent = (event: WireEvent) => {
      if (loading > 0) held.push(event);
      else latest.current.onEvent(event);

      if (event.type === "member.removed" && event.userId === latest.current.userId) {
        // Removed from the server: the stream has nothing more for this person, and neither does a retry.
        ended = true;
        source?.close();
        clearTimeout(reconnectTimer);
        clearTimeout(loadRetryTimer);
        endOutage();
      }
    };

    const onSuperseded = () => {
      superseded = true;
      source?.close();
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      endOutage();
    };

    const connect = () => {
      superseded = false;
      const stream = new EventSource(`/api/servers/${serverId}/stream${latest.current.tab ? `?tab=${latest.current.tab}` : ""}`);
      source = stream;
      beginOutage();

      stream.onopen = () => {
        endOutage();
        void load();
        latest.current.onConnected?.();
      };

      for (const type of EVENT_TYPES) {
        stream.addEventListener(type, (message) => {
          try {
            handleEvent(JSON.parse((message as MessageEvent<string>).data) as WireEvent);
          } catch (error) {
            console.error("Unreadable stream event:", error);
          }
        });
      }

      stream.addEventListener(STREAM_SUPERSEDED, () => {
        if (source === stream) onSuperseded();
      });

      stream.onerror = () => {
        if (superseded || source !== stream) return;
        beginOutage();
        // A dropped connection is retried by the browser. A closed one will not be: make a new one.
        if (stream.readyState === EventSource.CLOSED) {
          stream.close();
          if (!disposed && !ended && !reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = undefined;
              connect();
            }, backoff(reconnectAttempts++));
          }
        }
      };
    };

    /** Open a stream again for a tab that was superseded, when it is shown or the person acts. */
    const resume = () => {
      if (!superseded || disposed || ended) return;
      connect();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") resume();
    };
    document.addEventListener("visibilitychange", onVisibility);

    connect();
    void load();
    reloadRef.current = (scope) => {
      // The person acted (a channel opened, a jump): a superseded tab connects again, then fetches the page.
      resume();
      void load(scope);
    };

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      reloadRef.current = () => {};
      source?.close();
      clearTimeout(noteTimer);
      clearTimeout(pollStartTimer);
      clearInterval(pollTimer);
      clearTimeout(reconnectTimer);
      clearTimeout(loadRetryTimer);
    };
  }, [serverId]);

  return { reconnecting, reload };
}
