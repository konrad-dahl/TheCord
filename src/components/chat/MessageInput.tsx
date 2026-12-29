"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MemberRole } from "@prisma/client";
import { useDebug } from "@/contexts/DebugContext";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { nameInitial } from "@/lib/graphemes";
import { filterMembers, mentionQueryAt, mentionsAsText, toTokens, type MentionPick } from "@/lib/mentions";
import type { PublicUser } from "@/lib/public-user";
import type { ReplyQuote } from "@/lib/reply";
import { typingLine } from "@/lib/realtime/typing";
import { formatBytes, MAX_FILES_PER_MESSAGE, splitName, type AttachmentWire } from "@/lib/attachments";
import { loadDraft, saveDraft } from "./draftStore";
import { useAttachments, type ComposerFile } from "./useAttachments";
import type { Upload } from "@/lib/upload-client";

interface MessageInputProps {
  userRole: MemberRole;
  isRestricted: boolean;
  /** Send the text with the files already uploaded for it (the ids go with the message). */
  onSendMessage: (content: string, attachments: AttachmentWire[]) => Promise<void>;
  /** Where a picked file is uploaded: the channel's or the conversation's attachments route. */
  attachmentsPath: string;
  /** No files can be attached (an encrypted conversation takes text only for now): the paperclip is not drawn. */
  noFiles?: boolean;
  /** An encrypted channel's way to upload a picked file (sealed on the device first); absent, the file is posted to `attachmentsPath` as it is. */
  upload?: (file: File, onProgress: (fraction: number) => void) => Upload;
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
  /** Where the draft of this box is kept (`draftScope`, per person and per channel or conversation): it is put back when that person comes back or reloads. */
  draftScope?: string;
  /** When set, the composer is replaced by this note: the person cannot send here now. */
  blockedNote?: string | null;
  /** The note reports a failure, so a screen reader announces it */
  blockedAlert?: boolean;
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
  attachmentsPath,
  noFiles = false,
  upload,
  members,
  typingNames = [],
  onTyping,
  replyingTo = null,
  onCancelReply,
  hint,
  blockedNote = null,
  blockedAlert = false,
  draftScope,
}: MessageInputProps) {
  const [content, setContent] = useState("");
  const [picks, setPicks] = useState<MentionPick[]>([]);
  const [typing, setTyping] = useState<Typing | null>(null);
  const [active, setActive] = useState(0);
  // The "@" the person closed the list at with Escape: the list stays shut until they start a new one
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const { isDebug } = useDebug();
  const { t, err } = useI18n();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const uploads = useAttachments(attachmentsPath, upload);
  const caretRef = useRef<number | null>(null);
  const listId = useId();

  const options = typing && typing.start !== dismissedAt ? filterMembers(members, typing.query) : [];
  const open = options.length > 0;
  const activeIndex = Math.min(active, Math.max(options.length - 1, 0));

  // The draft is read after mount (the server renders an empty box) and again when the box is pointed at another scope,
  // which happens when another person signs in while the chat stays open: the box then shows that person's draft or none
  useEffect(() => {
    if (!draftScope) return;
    const saved = loadDraft(draftScope);
    /* eslint-disable react-hooks/set-state-in-effect */
    setContent(saved);
    setPicks((previous) => (previous.length ? [] : previous));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [draftScope]);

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

    // A message is text, files or both; files still on their way hold it back until they are there
    if (!content.trim() && uploads.attachments.length === 0) return;
    if (uploads.busy) return;

    // In debug mode, allow submission even if user can't post (to test API rejection)
    if (!canPost && !isDebug) return;

    // Send message (optimistic - doesn't wait): the mentions go as tokens
    void onSendMessage(toTokens(content.trim(), picks), uploads.attachments);

    // Clear input immediately
    if (draftScope) saveDraft(draftScope, "");
    setContent("");
    setPicks([]);
    setTyping(null);
    uploads.clear();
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
        <p role={blockedAlert ? "alert" : undefined}>{blockedNote}</p>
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
            <span className="reply-bar-excerpt">{mentionsAsText(replyingTo.excerpt, new Map(members.map((m) => [m.id, m.name])), t.chat.deletedUser) || t.chat.attachmentFallback}</span>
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
      {uploads.items.length > 0 && (
        <ul className="composer-files" aria-label={t.chat.filesToSend}>
          {uploads.items.map((item) => (
            <ComposerFileChip key={item.key} item={item} onRemove={() => uploads.remove(item.key)} />
          ))}
        </ul>
      )}
      {uploads.notice && (
        <p className="composer-files-notice" role="status">
          {err(uploads.notice)}
        </p>
      )}
      <div className="message-input-row">
        {!noFiles && (
          <>
            <input
              ref={pickerRef}
              type="file"
              multiple
              className="composer-file-input"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                uploads.add([...(e.target.files ?? [])]);
                // The same file can be picked again after it was taken out
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon composer-attach"
              onClick={() => pickerRef.current?.click()}
              disabled={uploads.taken >= MAX_FILES_PER_MESSAGE}
              title={t.chat.attach}
              aria-label={t.chat.attach}
            >
              <Icon name="paperclip" size={20} />
            </button>
          </>
        )}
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
                    {nameInitial(member.name)}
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
              if (draftScope) saveDraft(draftScope, e.target.value);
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
          disabled={(!content.trim() && uploads.attachments.length === 0) || uploads.busy}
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

/**
 * One file waiting in the composer: a thumbnail for a picture or a file icon, the name (its end, with the extension,
 * always shown), the size or the state, a bar while it uploads, and a button that takes it out. The button is 44 px tall
 * on a phone through its padding, so it is a target a thumb finds; the chip itself stays slim.
 */
function ComposerFileChip({ item, onRemove }: { item: ComposerFile; onRemove: () => void }) {
  const { t, err } = useI18n();
  const [thumbFailed, setThumbFailed] = useState(false);
  const name = splitName(item.name);
  // The server decides what a file is: a picked file it did not find to be a picture shows the icon
  const showThumb = item.preview && !thumbFailed && (!item.attachment || /^image\/(png|jpeg|gif|webp)$/.test(item.attachment.type));
  const percent = Math.round(item.progress * 100);
  const state =
    item.status === "error"
      ? `${t.chat.uploadFailed}: ${err(item.error ?? "Failed to upload the file")}`
      : item.status === "uploading"
        ? t.chat.uploading(percent)
        : item.status === "queued"
          ? t.chat.uploadWaiting
          : formatBytes(item.size);

  return (
    <li className={`composer-file is-${item.status}`}>
      <span className="composer-file-thumb" aria-hidden="true">
        {showThumb ? (
          // A thumbnail of the picked file, from an object URL in this browser: nothing for Next's image loader to do
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.preview!} alt="" draggable={false} onError={() => setThumbFailed(true)} />
        ) : (
          <Icon name="file" size={20} />
        )}
      </span>
      <span className="composer-file-text">
        <span className="file-name" title={item.name}>
          <span className="file-name-start">{name.start}</span>
          {name.end && <span className="file-name-end">{name.end}</span>}
        </span>
        {/* A refusal is its own element, so it arrives as a new alert and is read out */}
        {item.status === "error" ? (
          <span key="refused" className="composer-file-state" role="alert">
            {state}
          </span>
        ) : (
          <span key="state" className="composer-file-state">
            {state}
          </span>
        )}
      </span>
      <button type="button" className="btn btn-ghost btn-icon composer-file-remove" onClick={onRemove} title={t.chat.removeFile(item.name)} aria-label={t.chat.removeFile(item.name)}>
        <Icon name="x" size={16} />
      </button>
      {item.status === "uploading" && (
        <span className="composer-file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t.chat.uploading(percent)}>
          <span style={{ transform: `scaleX(${item.progress})` }} />
        </span>
      )}
    </li>
  );
}
