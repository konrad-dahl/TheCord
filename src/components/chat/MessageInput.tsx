"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MemberRole } from "@prisma/client";
import { useDebug } from "@/contexts/DebugContext";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { filterMembers, mentionQueryAt, mentionsAsText, toTokens, type MentionPick } from "@/lib/mentions";
import type { PublicUser } from "@/lib/public-user";
import type { ReplyQuote } from "@/lib/reply";
import { typingLine } from "@/lib/realtime/typing";

interface MessageInputProps {
  userRole: MemberRole;
  isRestricted: boolean;
  onSendMessage: (content: string) => Promise<void>;
  /** The server's members, offered when the person types @. */
  members: PublicUser[];
  /** The names of the people typing in this channel, the viewer left out: shown as a line under the box. */
  typingNames?: string[];
  /** Called when the text changes to something that is not empty; the owner decides how often it tells the server. */
  onTyping?: () => void;
  /** The message this one will answer. A bar above the box names it; Escape or its button cancels the reply. */
  replyingTo?: ReplyQuote | null;
  onCancelReply?: () => void;
  /** Replaces the line under the box that explains the keys (a direct conversation has no @ list). */
  hint?: string;
  /** When set, the composer is replaced by this note: the person cannot send here now. */
  blockedNote?: string | null;
}

/** The "@" the caret is in the middle of, and where it starts. */
interface Typing {
  query: string;
  start: number;
}

/**
 * The composer. Typing @ opens a list of the server's members that narrows as the person types; the arrow keys move in
 * it, Enter or Tab picks, Escape closes it. The box shows "@Name" and the message is sent with the member's token
 * (`<@userId>`), because the id is the truth and names are not unique. A typed "@Name" that was never picked stays text.
 */
export default function MessageInput({
  userRole,
  isRestricted,
  onSendMessage,
  members,
  typingNames = [],
  onTyping,
  replyingTo = null,
  onCancelReply,
  hint,
  blockedNote = null,
}: MessageInputProps) {
  const [content, setContent] = useState("");
  const [picks, setPicks] = useState<MentionPick[]>([]);
  const [typing, setTyping] = useState<Typing | null>(null);
  const [active, setActive] = useState(0);
  // The "@" the person closed the list at with Escape: the list stays shut until they start a new one
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const { isDebug } = useDebug();
  const { t } = useI18n();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<number | null>(null);
  const listId = useId();

  const options = typing && typing.start !== dismissedAt ? filterMembers(members, typing.query) : [];
  const open = options.length > 0;
  const activeIndex = Math.min(active, Math.max(options.length - 1, 0));

  // Starting a reply puts the cursor in the box, ready to type the answer
  const replyId = replyingTo?.id;
  useEffect(() => {
    if (replyId) fieldRef.current?.focus();
  }, [replyId]);

  // After a pick the caret goes behind the inserted name
  useEffect(() => {
    if (caretRef.current === null) return;
    fieldRef.current?.setSelectionRange(caretRef.current, caretRef.current);
    caretRef.current = null;
  }, [content]);

  // Check if user can post
  const canPost = !isRestricted || userRole !== MemberRole.GUEST;

  // In debug mode, always show input even if user can't post
  const shouldShowInput = canPost || isDebug;

  /** Look at where the caret is: inside an "@..." opens or narrows the list, anywhere else closes it. */
  const sync = (text: string, caret: number) => {
    const found = mentionQueryAt(text, caret);
    setTyping((previous) => {
      if (found?.query !== previous?.query || found?.start !== previous?.start) setActive(0);
      return found;
    });
    if (!found || found.start !== dismissedAt) setDismissedAt(null);
  };

  const pick = (member: PublicUser) => {
    if (!typing) return;
    const field = fieldRef.current;
    const caret = field?.selectionStart ?? content.length;
    const inserted = `@${member.name} `;
    const next = content.slice(0, typing.start) + inserted + content.slice(caret);
    caretRef.current = typing.start + inserted.length;
    setContent(next);
    setPicks((previous) => [...previous, { userId: member.id, name: member.name }]);
    setTyping(null);
    setDismissedAt(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!content.trim()) return;

    // In debug mode, allow submission even if user can't post (to test API rejection)
    if (!canPost && !isDebug) return;

    // Send message (optimistic - doesn't wait): the mentions go as tokens
    void onSendMessage(toTokens(content.trim(), picks));

    // Clear input immediately
    setContent("");
    setPicks([]);
    setTyping(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + options.length) % options.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        pick(options[activeIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedAt(typing?.start ?? null);
        return;
      }
    }

    // Escape with no list open drops the reply
    if (e.key === "Escape" && replyingTo) {
      e.preventDefault();
      onCancelReply?.();
      return;
    }

    // Send on Enter (without Shift)
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const formEvent = e as unknown as React.FormEvent;
      void handleSubmit(formEvent);
    }
  };

  if (blockedNote) {
    return (
      <div className="notice">
        <Icon name="lock" />
        <p>{blockedNote}</p>
      </div>
    );
  }

  if (!shouldShowInput) {
    return (
      <div className="notice">
        <Icon name="lock" />
        <p>{t.chat.restrictedNotice}</p>
      </div>
    );
  }

  const optionId = (index: number) => `${listId}-${index}`;

  return (
    <>
      {!canPost && isDebug && (
        <div className="notice notice-debug">
          <Icon name="warning" />
          <p>{t.chat.debugGuestNotice}</p>
        </div>
      )}
    <form onSubmit={handleSubmit} className="message-input-form">
      {replyingTo && (
        <div className="reply-bar" role="status">
          <Icon name="reply" size={14} />
          <span className="reply-bar-text">
            <span className="reply-bar-author">
              {t.chat.replyingTo(replyingTo.author?.name ?? t.chat.deletedUser)}
            </span>
            <span className="reply-bar-excerpt">{mentionsAsText(replyingTo.excerpt, new Map(members.map((m) => [m.id, m.name])), t.chat.deletedUser)}</span>
          </span>
          <span className="reply-bar-hint" aria-hidden="true">
            {t.chat.cancelReplyHint}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => {
              onCancelReply?.();
              fieldRef.current?.focus();
            }}
            title={t.chat.cancelReply}
            aria-label={t.chat.cancelReply}
          >
            <Icon name="x" />
          </button>
        </div>
      )}
      <div className="message-input-row">
        <div className="message-input-box">
          {open && (
            <ul id={listId} className="mention-menu" role="listbox" aria-label={t.chat.mentionListLabel}>
              {options.map((member, index) => (
                <li
                  key={member.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`mention-option${index === activeIndex ? " is-active" : ""}`}
                  // The mouse press keeps the focus in the box; the pick happens on the press, before a blur could close the list
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(member);
                  }}
                  onMouseMove={() => setActive(index)}
                >
                  <span className="mention-option-initial" aria-hidden="true">
                    {member.name[0]?.toUpperCase()}
                  </span>
                  <span className="mention-option-name">{member.name}</span>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={fieldRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              sync(e.target.value, e.target.selectionStart);
              if (e.target.value.trim()) onTyping?.();
            }}
            onKeyDown={handleKeyDown}
            onKeyUp={(e) => {
              // Moving the caret with the keys (not the list's own keys) can enter or leave an "@..."
              if (open && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return;
              sync(e.currentTarget.value, e.currentTarget.selectionStart);
            }}
            onClick={(e) => sync(e.currentTarget.value, e.currentTarget.selectionStart)}
            onBlur={() => setTyping(null)}
            placeholder={t.chat.placeholder}
            aria-label={t.chat.messageLabel}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open ? optionId(activeIndex) : undefined}
            maxLength={2000}
            className="message-input-field"
          />
          <span className="sr-only" role="status" aria-live="polite">
            {open ? t.chat.mentionAnnounce(options.length) : ""}
          </span>
        </div>
        <button
          type="submit"
          className="btn message-send"
          disabled={!content.trim()}
        >
          <Icon name="send" /> {t.chat.send}
        </button>
      </div>
      <TypingLine names={typingNames} />
      <p className="message-input-hint">{hint ?? t.chat.hint}</p>
    </form>
    </>
  );
}

/**
 * "Anna is typing…", "Anna and Bo are typing…" or "Several people are typing…" under the box. The line always holds
 * its height, so a name coming and going moves nothing; a new form fades in quickly, and a screen reader hears it
 * politely.
 */
function TypingLine({ names }: { names: string[] }) {
  const { t } = useI18n();
  const line = typingLine(names);
  const text =
    line.kind === "one"
      ? t.chat.typingOne(line.names[0])
      : line.kind === "two"
        ? t.chat.typingTwo(line.names[0], line.names[1])
        : line.kind === "several"
          ? t.chat.typingSeveral
          : "";

  return (
    <p className="typing-line" role="status" aria-live="polite">
      {text && (
        <span key={line.kind} className="typing-line-text">
          {text}
        </span>
      )}
    </p>
  );
}
