"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { PHONE_QUERY, nearestPanel, type PanelName, type PanelOffsets } from "@/lib/panels";

interface PanelsValue {
  /** The panel the row is showing. It is always "chat" on a screen wider than a phone's. */
  view: PanelName;
  /** The screen is a phone's: the panels sit in a row. On a wider screen they are columns and nothing here applies. */
  phone: boolean;
  /** Slide to a panel. Does nothing on a wider screen. */
  show: (name: PanelName) => void;
}

const idle: PanelsValue = { view: "chat", phone: false, show: () => {} };

const PanelsContext = createContext<PanelsValue>(idle);

/** The panels of the server page the component is in; the idle answer (the chat, no row) outside one. */
export function usePanels(): PanelsValue {
  return useContext(PanelsContext);
}

const subscribePhone = (notify: () => void) => {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const onPhone = () => window.matchMedia(PHONE_QUERY).matches;
// The server cannot tell the screen: the first render is the wide layout and the phone's takes over at once
const onServer = () => false;

/** Where each panel is in place: the drawer at the start, the member list at the far end, the chat where its left edge is. */
function offsetsOf(track: HTMLElement): PanelOffsets {
  const chat = track.querySelector<HTMLElement>(":scope > [data-panel='chat']");
  return { drawer: 0, chat: chat?.offsetLeft ?? 0, members: Math.max(track.scrollWidth - track.clientWidth, 0) };
}

/**
 * The row of panels. On a phone it is a native scroll container that snaps to a panel, so a swipe, a fling and a
 * catch mid-way are the browser's own; a tap on a button calls `show`. Which panel is showing is read from the
 * scroll position, so a swipe and a tap end in the same state. Wider screens get the page's columns.
 */
export function PanelTrack({ className, children }: { className?: string; children: ReactNode }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [scrolledTo, setScrolledTo] = useState<PanelName>("chat");
  const phone = useSyncExternalStore(subscribePhone, onPhone, onServer);
  const view = phone ? scrolledTo : "chat";

  // The row starts on the chat, not on the drawer that comes first in it. Until this has run (the server's page, before
  // it is hydrated) the phone's row is hidden, so the drawer is never seen for a moment. The attribute is set on the
  // element itself, and React leaves it alone.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollLeft = offsetsOf(track).chat;
    track.dataset.ready = "";
  }, [phone]);

  const show = useCallback(
    (name: PanelName) => {
      const track = trackRef.current;
      if (!track || !phone) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      track.scrollTo({ left: offsetsOf(track)[name], behavior: reduceMotion ? "auto" : "smooth" });
    },
    [phone],
  );

  const onScroll = () => {
    const track = trackRef.current;
    if (track) setScrolledTo(nearestPanel(track.scrollLeft, offsetsOf(track)));
  };

  // Escape is the way back to the chat for a keyboard. It is heard on the document, since the focus is on the page
  // itself when the panel it was in has slid out of reach. A field or a menu that used the key has claimed it already.
  const away = phone && view !== "chat";
  useEffect(() => {
    if (!away) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) show("chat");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [away, show]);

  const value = useMemo(() => ({ view, phone, show }), [view, phone, show]);

  return (
    <PanelsContext.Provider value={value}>
      <div ref={trackRef} className={className} data-view={view} onScroll={onScroll}>
        {children}
      </div>
    </PanelsContext.Provider>
  );
}

/**
 * One panel of the row. A panel that is out of view is inert, so the keyboard and a screen reader stay in the panel
 * on show, unless `keepInteractive` says the panel holds something that fills the screen (the search results). Over the
 * chat sits a button that brings it back: the strip of chat left beside an open drawer is its tap target.
 */
export function Panel({ name, keepInteractive = false, children }: { name: PanelName; keepInteractive?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const { view, phone, show } = usePanels();
  const active = !phone || view === name;
  const interactive = active || keepInteractive;

  // A panel that slides into reach takes the focus, so the keyboard and a screen reader carry on in it and not on the
  // page behind (the button that was pressed is out of reach by now). Without a scroll, the swipe is still going.
  const bodyRef = useRef<HTMLDivElement>(null);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) bodyRef.current?.focus({ preventScroll: true });
    wasActive.current = active;
  }, [active]);

  return (
    <div className={`panel panel-${name}`} data-panel={name}>
      <div ref={bodyRef} className="panel-body" tabIndex={-1} inert={!interactive}>
        {children}
      </div>
      {name === "chat" && (
        <button
          type="button"
          className={`panel-scrim${interactive ? "" : " is-shown"}`}
          tabIndex={-1}
          aria-hidden={interactive}
          aria-label={t.panels.backToChat}
          onClick={() => show("chat")}
        />
      )}
    </div>
  );
}
