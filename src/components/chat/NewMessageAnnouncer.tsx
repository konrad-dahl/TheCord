"use client";

import { useEffect, useRef, useState } from "react";
import type { ClientMessage } from "./ChatContainer";
import { useI18n } from "@/i18n/I18nProvider";
import { messageAuthor } from "@/lib/message-author";
import { toEditable } from "@/lib/mentions";
import { excerpt } from "@/lib/reply";
import { newMessages, type Heard } from "@/lib/new-messages";

/**
 * Reads out a message that arrives in the open list: who wrote it and how it begins, or how many came at once. The list itself
 * is no live region, so that opening a channel, reading older pages and editing say nothing.
 */
export default function NewMessageAnnouncer({
  messages,
  ready,
  me,
  blocked,
  names,
}: {
  messages: ClientMessage[];
  /** The list holds the open channel's own messages: not before its first page, nor while the last channel's are held. */
  ready: boolean;
  me: string;
  blocked: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
}) {
  const { t } = useI18n();
  const heard = useRef<Heard | null>(null);
  // `n` gives each announcement a node of its own, so the same words twice are read twice. `of` is the one message it quotes
  const [said, setSaid] = useState<{ n: number; text: string; of?: { id: string; content: string } } | null>(null);

  useEffect(() => {
    if (!ready) {
      heard.current = null;
      return;
    }
    const next = newMessages(heard.current, messages, me, blocked);
    heard.current = next.heard;
    const [first, ...others] = next.arrived;
    if (!first) return;
    const name = messageAuthor(first)?.name ?? t.chat.deletedUser;
    const words = excerpt(toEditable(first.content, names, t.chat.deletedUser).text);
    const text = others.length > 0 ? t.chat.announceCount(next.arrived.length) : words ? t.chat.announceMessage(name, words) : t.chat.announceFile(name);
    const of = others.length > 0 ? undefined : { id: first.id, content: first.content };
    setSaid((last) => ({ n: (last?.n ?? 0) + 1, text, of }));
  }, [messages, ready, me, blocked, names, t]);

  // Words that quote a message leave the page with it: deleted, rewritten, or its author blocked
  const quoted = said?.of && messages.find((m) => m.id === said.of?.id);
  const stands = !said?.of || (quoted?.content === said.of.content && !blocked.has(messageAuthor(quoted)?.id ?? ""));

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true" data-new-message-announcer>
      {said && stands && <span key={said.n}>{said.text}</span>}
    </div>
  );
}
