"use client";

import Link from "next/link";
import Avatar from "@/components/Avatar";
import { useBlocks } from "@/components/safety/BlocksProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { ConversationSummary } from "@/lib/direct";
import { mentionsAsText } from "@/lib/mentions";
import { ago } from "@/lib/relative-time";
import { pathTo } from "@/site/routes";

/**
 * The conversations, the one with the newest message first: the other person's name, the start of the last message,
 * when it was sent and a dot when there is something unread. `now` comes from the page, so the times read the same
 * on the server and in the browser.
 */
export default function ConversationList({
  conversations,
  activeId,
  viewer,
  now,
}: {
  conversations: ConversationSummary[];
  activeId: string | null;
  viewer: { id: string; name: string };
  now: Date;
}) {
  const { lang, t } = useI18n();
  const { blocked } = useBlocks();

  return (
    <nav className="direct-nav" aria-label={t.direct.listLabel}>
      <div className="channel-nav-head">
        <h2 className="channel-nav-title">{t.direct.listLabel}</h2>
      </div>

      {conversations.length === 0 ? (
        <div className="direct-empty">
          <p className="direct-empty-title">{t.direct.emptyTitle}</p>
          <p className="direct-empty-text">{t.direct.emptyText}</p>
        </div>
      ) : (
        <ul className="direct-list">
          {conversations.map((conversation) => {
            const name = conversation.other?.name ?? t.chat.deletedUser;
            const names = new Map<string, string>([[viewer.id, viewer.name]]);
            if (conversation.other) names.set(conversation.other.id, conversation.other.name);
            // A message of files alone has no text to show: the row says it is an attachment, and what a person the viewer
            // has blocked wrote is not shown here either
            const hidden = conversation.last?.authorId != null && blocked.has(conversation.last.authorId);
            const text = hidden
              ? t.safety.blockedMessage
              : conversation.last
                ? mentionsAsText(conversation.last.excerpt, names, t.chat.deletedUser) || t.chat.attachmentFallback
                : "";
            const mine = conversation.last?.authorId === viewer.id;
            const isActive = conversation.id === activeId;
            const isUnread = conversation.unread > 0 && !isActive;

            return (
              <li key={conversation.id}>
                <Link
                  href={pathTo(lang, "conversation", { id: conversation.id })}
                  className={`direct-row${isActive ? " is-active" : ""}${isUnread ? " is-unread" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  data-conversation-link
                >
                  <Avatar className="avatar avatar-sm bg-tertiary direct-avatar" name={name} pictureId={conversation.other?.avatarId ?? null} />
                  <span className="direct-row-body">
                    <span className="direct-row-top">
                      <span className="direct-row-name">{name}</span>
                      {conversation.last && (
                        <time className="direct-row-time" dateTime={conversation.last.sentAt}>
                          {ago(new Date(conversation.last.sentAt), now, t.dateLocale)}
                        </time>
                      )}
                    </span>
                    <span className="direct-row-text">{mine ? t.direct.youLast(text) : text}</span>
                    {/* While end-to-end encryption is on, a conversation that still holds plaintext messages says so until the cutover removes them */}
                    {conversation.legacy && <span className="direct-row-legacy">{t.direct.legacy}</span>}
                  </span>
                  {isUnread && <span className="unread-dot" role="img" aria-label={t.direct.unread} title={t.direct.unread} />}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
