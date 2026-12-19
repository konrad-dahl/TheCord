"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { mentionsAsText } from "@/lib/mentions";
import { messageAuthor } from "@/lib/message-author";
import type { PublicMessage } from "@/lib/public-user";

/** The server's page size for a channel's messages read with `before`. */
const PAGE = 50;

type Legacy = Pick<PublicMessage, "id" | "content" | "member" | "author"> & { sentAt: string };

/**
 * The plaintext messages a channel held before encryption was switched on, in a list of its own: labelled legacy and not encrypted,
 * read-only (no composer, no edit, no delete, no reply, no reaction) and kept apart from the encrypted messages. It reads the
 * channel's own messages route, which still holds them until the cut-over deletes them, and draws nothing when there are none.
 */
export default function LegacyChannelMessages({ serverId, channelId, names }: { serverId: string; channelId: string; names: ReadonlyMap<string, string> }) {
  const { t } = useI18n();
  const id = useId();
  const [messages, setMessages] = useState<Legacy[]>([]);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const latest = useRef(0);

  const load = useCallback(
    async (before?: string) => {
      const request = ++latest.current;
      try {
        const res = await fetch(`/api/servers/${serverId}/channels/${channelId}/messages?limit=${PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`, { credentials: "include" });
        if (!res.ok || request !== latest.current) return;
        const page = ((await res.json()).messages ?? []) as Legacy[];
        setMessages((prev) => (before ? [...page, ...prev] : page));
        setMore(page.length >= PAGE);
      } catch {
        // The list stays as it was; opening the channel again reads it again.
      } finally {
        if (request === latest.current) setLoaded(true);
      }
    },
    [serverId, channelId],
  );

  useEffect(() => {
    // The first page is fetched from an external system and its state set after the await, never during the effect itself
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const request = latest;
    return () => {
      request.current++;
    };
  }, [load]);

  if (loaded && messages.length === 0) return null;

  return (
    <details className="direct-legacy" data-legacy-list>
      <summary className="direct-legacy-summary">
        <span id={id}>{t.sealedChannels.legacyTitle}</span>
        {loaded && <span className="direct-legacy-count">{t.sealedChannels.legacyShow(messages.length)}</span>}
      </summary>
      <p className="direct-legacy-note">{t.sealedChannels.legacyNote}</p>
      {more && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load(messages[0]?.id)}>
          {t.sealedChannels.legacyOlder}
        </button>
      )}
      <ul className="direct-legacy-list" aria-labelledby={id}>
        {messages.map((message) => (
          <li key={message.id} className="direct-legacy-item">
            <span className="direct-legacy-author">{messageAuthor(message as never)?.name ?? t.chat.deletedUser}</span>{" "}
            <time className="direct-legacy-time" dateTime={message.sentAt}>
              {new Date(message.sentAt).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </time>
            {/* Plain text only: the stored text was never trusted as markup, and here it is not formatted at all */}
            <p className="direct-legacy-text">{mentionsAsText(message.content, names, t.chat.deletedUser) || t.chat.attachmentFallback}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
