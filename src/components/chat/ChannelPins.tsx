"use client";

import { useEffect, useId, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { mentionsAsText } from "@/lib/mentions";
import { excerpt } from "@/lib/reply";
import { messageAuthor } from "@/lib/message-author";
import type { ClientMessage } from "./ChatContainer";
import type { RealtimeMessage } from "@/lib/realtime/bus";

interface ChannelPinsProps {
  serverId: string;
  channelId: string;
  /** The channel's pinned messages, the most recently pinned first. */
  pins: ClientMessage[];
  /** The server's members, user id to name: what a mention token in a pin reads as. */
  names: ReadonlyMap<string, string>;
  /** The viewer is an owner or a moderator: each pin has an Unpin button. */
  canManage: boolean;
  /** Open the channel at this message: the list scrolls to it and marks it. */
  onOpen: (messageId: string) => void;
  /** A pin was taken off: the message as the server now holds it. */
  onUnpinned: (message: RealtimeMessage) => void;
}

/**
 * The pins button in the channel bar and the list it opens. The list is a panel under the bar: it closes on Escape (the
 * focus goes back to the button), on a press outside it and when a pin is opened. The pins arrive and leave through the
 * workspace, which keeps them current from the stream, so the panel only draws what it is given.
 */
export default function ChannelPins({ serverId, channelId, pins, names, canManage, onOpen, onUnpinned }: ChannelPinsProps) {
  const { t, err } = useI18n();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // On the document, not the panel: after an Unpin the pressed button is gone and the focus with it
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const unpin = async (message: ClientMessage) => {
    setBusyId(message.id);
    setFailed(null);
    try {
      const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/messages/${encodeURIComponent(message.id)}/pin`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to pin");
      if (data.message) onUnpinned(data.message);
    } catch (error) {
      setFailed(err(error instanceof Error ? error.message : "Failed to pin"));
    } finally {
      setBusyId(null);
    }
  };

  const when = (iso: string) =>
    new Date(iso).toLocaleString(t.dateLocale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

  return (
    <div className="pins-wrap" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`btn btn-ghost pins-button${open ? " is-open" : ""}`}
        aria-label={t.pins.barButton(pins.length)}
        title={t.pins.barButton(pins.length)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="pin" size={18} />
        {pins.length > 0 && (
          <span className="pins-count" aria-hidden="true">
            {pins.length}
          </span>
        )}
      </button>

      {open && (
        <div className="pins-panel" id={panelId} role="region" aria-label={t.pins.title}>
          <div className="pins-panel-head">
            <h3 className="pins-panel-title">{t.pins.title}</h3>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={t.pins.close}
              title={t.pins.close}
              onClick={() => {
                setOpen(false);
                buttonRef.current?.focus();
              }}
            >
              <Icon name="x" />
            </button>
          </div>
          {failed && (
            <p className="pins-note" role="alert">
              {failed}
            </p>
          )}
          {pins.length === 0 ? (
            <p className="pins-empty">{canManage ? t.pins.emptyManage : t.pins.empty}</p>
          ) : (
            <ul className="pins-list">
              {pins.map((message) => {
                const author = messageAuthor(message);
                const text = mentionsAsText(excerpt(message.content, 160), names, t.chat.deletedUser) || t.pins.attachmentFallback;
                return (
                  <li key={message.id} className="pins-item">
                    <button
                      type="button"
                      className="pins-open"
                      title={t.pins.jump}
                      onClick={() => {
                        setOpen(false);
                        onOpen(message.id);
                      }}
                    >
                      <span className="pins-meta">
                        <span className="pins-author">{author ? author.name : t.chat.deletedUser}</span>
                        <time dateTime={message.sentAt}>{when(message.sentAt)}</time>
                      </span>
                      <span className="pins-text">{text}</span>
                    </button>
                    {canManage && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-danger-quiet pins-unpin"
                        aria-label={t.pins.unpin}
                        title={t.pins.unpin}
                        disabled={busyId === message.id}
                        onClick={() => void unpin(message)}
                      >
                        <Icon name="x" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
