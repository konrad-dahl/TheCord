"use client";

import { memo, useCallback, useState, type ReactNode } from "react";
import { MemberRole } from "@prisma/client";
import type { ClientMessage } from "./ChatContainer";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { isEmojiOnly } from "@/lib/emoji-only";
import { mentionsAsText } from "@/lib/mentions";
import { tintOf } from "@/lib/tint";
import { mentionsUser } from "@/lib/realtime/unread";
import MessageText from "./MessageText";
import ReactionChips from "./ReactionChips";
import MessageAttachments from "./MessageAttachments";
import { outranks } from "@/lib/moderation";
import { messageAuthor } from "@/lib/message-author";
import { isStorageWords } from "@/lib/storage-words";
import { useBlocks } from "@/components/safety/BlocksProvider";
import BlockPrompt from "@/components/safety/BlockPrompt";

/**
 * What a row asks of the list it sits in. The object is made once and never changes: each method calls the list's newest
 * handler, so a row that did not change since the last render is not drawn again (the list holds hundreds of them, and a
 * hover or a keystroke in the composer must not redraw each one).
 */
export interface MessageRowApi {
  container: () => HTMLElement | null;
  setRoving: (id: string) => void;
  cancelReply: () => void;
  startReply: (message: ClientMessage) => void;
  startEdit: (message: ClientMessage) => void;
  setEditContent: (text: string) => void;
  saveEdit: (id: string) => void;
  cancelEdit: () => void;
  togglePicker: (id: string, anchor: HTMLElement) => void;
  toggleSafety: (id: string) => void;
  closeSafety: () => void;
  copyLink: (message: ClientMessage) => void;
  askDelete: (id: string) => void;
  cancelConfirm: () => void;
  deleteMessage: (id: string) => Promise<void>;
  setRevealed: (id: string, shown: boolean) => void;
  jumpTo: (id: string) => Promise<void>;
  retry: (message: ClientMessage) => Promise<void>;
  openImage: (messageId: string, imageId: string, opener: HTMLElement) => void;
  react: (message: ClientMessage, emoji: string) => Promise<void>;
}

export interface MessageRowProps {
  message: ClientMessage;
  api: MessageRowApi;
  currentMember: { id: string; role: MemberRole; user: PublicUser };
  names: ReadonlyMap<string, string>;
  /** The row has the list's one tab stop (the arrow keys move it). */
  isTabStop: boolean;
  /** It came from somebody else while the list was on show. */
  arrived: boolean;
  /** A message in a run by the same person: no avatar and no name, the time shows in the gutter on hover. */
  grouped: boolean;
  isEditing: boolean;
  /** The text in the edit box; only the row being edited gets it. */
  editContent: string;
  flash: boolean;
  isDeleting: boolean;
  confirming: boolean;
  pickerOpen: boolean;
  /** The question whether to block the author is open under the message. */
  safety: boolean;
  copied: boolean;
  /** Why the link could not be copied from this message just now, else null. */
  refusal: string | null;
  revealed: boolean;
  /** The composer is answering a message: Escape on a row cancels it. */
  replying: boolean;
  canPost: boolean;
  /** The row is in a direct conversation: no link to copy and no moderation. */
  isDirect: boolean;
}

/** One message of the list. Pure in its props, so the list redraws only the rows whose own state changed. */
function MessageRowView({
  message,
  api,
  currentMember,
  names,
  isTabStop,
  arrived,
  grouped,
  isEditing,
  editContent,
  flash,
  isDeleting,
  confirming,
  pickerOpen,
  safety,
  copied,
  refusal,
  revealed,
  replying,
  canPost,
  isDirect,
}: MessageRowProps): ReactNode {
  const { t, err } = useI18n();
  const { blocked, unblock } = useBlocks();
  // The pointer and the keyboard focus belong to the row itself: moving over a message redraws that message alone
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);

  // On a phone the toolbar stands over the message (theme.scss), and under it when the list has no room above: the top of the
  // list cuts it off
  const placeToolbar = useCallback(
    (toolbar: HTMLElement | null) => {
      const list = api.container();
      if (!toolbar || !list) return;
      // Measured from above every time: this can run again on a toolbar that has already moved
      toolbar.classList.remove("is-below");
      toolbar.classList.toggle("is-below", toolbar.getBoundingClientRect().top < list.getBoundingClientRect().top);
    },
    [api],
  );

  // The note of a refusal opens under the toolbar; on the newest messages the list ends there, so it opens above
  const placeRefusal = useCallback(
    (note: HTMLElement | null) => {
      const list = api.container();
      if (!note || !list) return;
      // Measured from below every time: this can run again on a note that has already moved
      note.classList.remove("is-above");
      note.classList.toggle("is-above", note.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom);
    },
    [api],
  );

  const author = message.member;
  const person = messageAuthor(message);

  // Delete permission logic (matches RBAC matrix: the ladder of canKickMember)
  const isOwnMessage = !!person && person.id === currentMember.user.id;
  const isOwner = currentMember.role === MemberRole.OWNER;
  const isModerator = currentMember.role === MemberRole.MODERATOR;

  const canDelete = !author
    ? isOwnMessage || isOwner || isModerator // A message whose author has left: an owner or a moderator removes it
    : isOwnMessage || // Anyone can delete own messages
      outranks(currentMember.role, author.role as MemberRole); // Owner: moderators' and guests'; Moderator: guests'

  // A message of a person the viewer has blocked is a notice with a button, until the viewer opens it
  const authorId = person ? person.id : null;
  const authorName = person?.name ?? "";
  const isBlockedAuthor = !isOwnMessage && authorId !== null && blocked.has(authorId);
  const hidden = isBlockedAuthor && !revealed;
  const canSafety = !isOwnMessage && authorId !== null && message.status === "SENT";

  const mentionsViewer = !isOwnMessage && !isBlockedAuthor && mentionsUser(message.content, currentMember.user.id);
  const isSent = message.status === "SENT";
  const clock = new Date(message.sentAt).toLocaleTimeString(t.dateLocale, { hour: "2-digit", minute: "2-digit", hour12: false });

  const showActions = isSent && !isEditing && !hidden && (hovered || focusWithin || pickerOpen || safety || refusal !== null);
  // The buttons are tab stops only while the message has the focus or the pointer
  const buttonTab = showActions ? 0 : -1;
  const quote = message.replyTo;
  // What a blocked person wrote is not quoted either
  const quoteBlocked = quote?.author ? blocked.has(quote.author.id) : false;
  const quoteAuthor = quote ? (quoteBlocked ? t.safety.blockedMessage : (quote.author?.name ?? t.chat.deletedUser)) : "";
  const quoteText = quote && !quoteBlocked ? mentionsAsText(quote.excerpt, names, t.chat.deletedUser) || t.chat.attachmentFallback : "";


  return (
        <div
          data-message-id={message.id}
          tabIndex={isTabStop ? 0 : -1}
          aria-keyshortcuts={isSent && canPost ? "r" : undefined}
          className={`message-item${person ? ` ${tintOf(person.id)}` : ""}${grouped ? " is-grouped" : ""}${arrived ? " has-arrived" : ""} ${isOwnMessage ? "message-own" : "message-other"}${isEditing ? " message-editing" : ""}${mentionsViewer ? " message-mentions-you" : ""}${flash ? " is-flash" : ""}`}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => {
            setFocusWithin(true);
            api.setRoving(message.id);
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
          }}
          onKeyDown={(e) => {
            // Keys the message itself answers to; typing in its edit box or pressing a button inside it is left alone
            if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && replying) {
              e.preventDefault();
              api.cancelReply();
            } else if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey && isSent && canPost) {
              e.preventDefault();
              api.startReply(message);
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              const items = [...(api.container()?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [])];
              const next = items[items.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)];
              if (next) {
                e.preventDefault();
                next.focus();
              }
            }
          }}
        >
          {hidden ? (
            <div className="message-content message-blocked">
              <Icon name="ban" size={14} />
              <span className="message-blocked-text">{t.safety.blockedMessageFrom(authorName)}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm message-blocked-show"
                onClick={() => api.setRevealed(message.id, true)}
              >
                {t.safety.showBlocked}
              </button>
            </div>
          ) : (
          <>
          {grouped ? (
            <span className="message-gutter" aria-hidden="true">
              {clock}
            </span>
          ) : (
            <Avatar
              className="avatar avatar-sm message-avatar"
              tintId={person?.id ?? null}
              name={person ? person.name : "?"}
              pictureId={person ? person.avatarId : null}
            />
          )}
          <div className="message-content">
            <div className={`message-header${grouped ? " message-header-quiet" : ""}`}>
              <span className="message-author">
                {person ? person.name : t.chat.deletedUser}
              </span>
              {isOwnMessage && <span className="message-you">{t.chat.you}</span>}
              {isBlockedAuthor && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm message-blocked-hide"
                  onClick={() => api.setRevealed(message.id, false)}
                >
                  {t.safety.hideBlocked}
                </button>
              )}
              <span className="message-timestamp">
                {clock}
              </span>
              {message.editedAt && (
                <time
                  className="message-edited"
                  dateTime={message.editedAt}
                  title={t.chat.editedAt(
                    new Date(message.editedAt).toLocaleString(t.dateLocale, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    }),
                  )}
                >
                  {t.chat.edited}
                </time>
              )}
              {/* Status indicator */}
              {message.status === "PENDING" && (
                <span
                  className="message-status"
                  title={t.chat.sending}
                >
                  <Icon name="clock" size={14} />
                </span>
              )}
              {message.status === "SENT" && (
                <span
                  className="message-status message-status-sent"
                  title={t.chat.sent}
                >
                  <Icon name="check" size={14} />
                </span>
              )}
              {message.status === "FAILED" && (
                <>
                  {/* The button shows only "Retry"; what went wrong is said to a screen reader as it happens */}
                  <span className="sr-only" role="alert">
                    {message.error ? `${t.chat.sendFailed}: ${err(message.error)}` : t.chat.sendFailed}
                  </span>
                  <button
                    onClick={() => api.retry(message)}
                    className="btn btn-ghost btn-danger-quiet message-retry"
                    title={message.error ? err(message.error) : t.chat.sendFailed}
                  >
                    <Icon name="x" size={12} /> {t.chat.retry}
                  </button>
                </>
              )}
            </div>
            {isEditing ? (
              <div className="message-edit-form">
                <textarea
                  value={editContent}
                  onChange={(e) => api.setEditContent(e.target.value)}
                  className="message-edit-textarea"
                  aria-label={t.chat.edit}
                  maxLength={2000}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      api.saveEdit(message.id);
                    }
                    if (e.key === "Escape") {
                      api.cancelEdit();
                    }
                  }}
                />
                <div className="message-edit-actions">
                  <button
                    onClick={() => api.saveEdit(message.id)}
                    className="btn btn-sm"
                    disabled={!editContent.trim()}
                  >
                    {t.chat.save}
                  </button>
                  <button
                    onClick={api.cancelEdit}
                    className="btn btn-sm btn-secondary"
                  >
                    {t.chat.cancel}
                  </button>
                </div>
              </div>
            ) : (
              (message.content || quote || message.replyToDeleted) && (
                <div className={`message-bubble${!quote && !message.replyToDeleted && isEmojiOnly(message.content) ? " is-emoji" : ""}`}>
                  {quote ? (
                    <button
                      type="button"
                      className="message-quote"
                      onClick={() => void api.jumpTo(quote.id)}
                      aria-label={t.chat.replyQuoteLabel(quoteAuthor, quoteText)}
                    >
                      <Icon name="reply" size={12} />
                      <span className="message-quote-author">{quoteAuthor}</span>
                      <span className="message-quote-text">{quoteText}</span>
                    </button>
                  ) : (
                    message.replyToDeleted && (
                      <p className="message-quote message-quote-gone">
                        <Icon name="reply" size={12} />
                        <span>{isDirect ? t.direct.originalGone : t.chat.originalDeleted}</span>
                      </p>
                    )
                  )}
                  {message.content && (
                    <div className="message-text">
                      <MessageText
                        content={message.content}
                        names={names}
                        deletedLabel={t.chat.deletedUser}
                        viewerId={currentMember.user.id}
                      />
                    </div>
                  )}
                </div>
              )
            )}
            {message.status === "FAILED" && isStorageWords(message.error) && (
              // Trying again at once is of no use, so this reason is in sight and not only behind the button
              <p className="message-waiting">
                <Icon name="x" size={14} />
                <span>{err(message.error!)}</span>
              </p>
            )}
            {message.status === "WAITING" && (
              <p className="message-waiting" role="status">
                <Icon name="clock" size={14} />
                <span>{t.sealedChannels.waitingToSend}</span>
              </p>
            )}
            {confirming && (
              <div
                className="message-confirm"
                role="alert"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    api.cancelConfirm();
                  }
                }}
              >
                <p>{t.chat.confirmDelete}</p>
                <div className="message-confirm-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => api.cancelConfirm()}
                    disabled={isDeleting}
                    autoFocus
                  >
                    {t.chat.keep}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void api.deleteMessage(message.id)}
                    disabled={isDeleting}
                  >
                    {t.chat.delete}
                  </button>
                </div>
              </div>
            )}
            {safety && authorId !== null && <BlockPrompt userId={authorId} name={authorName} onDone={() => api.closeSafety()} />}
            {!isEditing && message.attachments && message.attachments.length > 0 && (
              <MessageAttachments
                attachments={message.attachments}
                onOpenImage={(imageId, opener) => api.openImage(message.id, imageId, opener)}
              />
            )}
            {isSent && (
              <ReactionChips
                reactions={message.reactions ?? []}
                viewerId={currentMember.user.id}
                canReact={canPost}
                onToggle={(emoji) => void api.react(message, emoji)}
              />
            )}
            {/* Reply, react, edit and delete stand beside the message (under or over it on a phone) */}
            {showActions && (
              <div ref={placeToolbar} className="message-actions">
                {canPost && (
                  <>
                    <button
                      type="button"
                      tabIndex={buttonTab}
                      onClick={(e) => {
                        e.stopPropagation();
                        const anchor = e.currentTarget;
                        api.togglePicker(message.id, anchor);
                      }}
                      className="btn btn-ghost btn-icon"
                      title={t.chat.react}
                      aria-label={t.chat.react}
                      aria-haspopup="dialog"
                      aria-expanded={pickerOpen}
                    >
                      <Icon name="smile" />
                    </button>
                    <button
                      type="button"
                      tabIndex={buttonTab}
                      onClick={(e) => {
                        e.stopPropagation();
                        api.startReply(message);
                      }}
                      className="btn btn-ghost btn-icon"
                      title={t.chat.reply}
                      aria-label={t.chat.reply}
                    >
                      <Icon name="reply" />
                    </button>
                  </>
                )}
                {isOwnMessage && (
                  <button
                    type="button"
                    tabIndex={buttonTab}
                    onClick={(e) => {
                      e.stopPropagation();
                      api.startEdit(message);
                    }}
                    className="btn btn-ghost btn-icon"
                    title={t.chat.edit}
                    aria-label={t.chat.edit}
                  >
                    <Icon name="pencil" />
                  </button>
                )}
                {canSafety && (
                  <>
                    <button
                      type="button"
                      tabIndex={buttonTab}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isBlockedAuthor) {
                          void unblock(authorId);
                        } else {
                          api.toggleSafety(message.id);
                        }
                      }}
                      className="btn btn-ghost btn-icon"
                      title={isBlockedAuthor ? t.safety.unblock : t.safety.blockTitle(authorName)}
                      aria-label={isBlockedAuthor ? t.safety.unblock : t.safety.blockTitle(authorName)}
                      aria-expanded={safety}
                    >
                      <Icon name="ban" />
                    </button>
                  </>
                )}
                {!isDirect && (
                  <button
                    type="button"
                    tabIndex={buttonTab}
                    onClick={(e) => {
                      e.stopPropagation();
                      api.copyLink(message);
                    }}
                    className="btn btn-ghost btn-icon"
                    title={copied ? t.pins.linkCopied : t.pins.copyLink}
                    aria-label={copied ? t.pins.linkCopied : t.pins.copyLink}
                  >
                    <Icon name={copied ? "check" : "link"} />
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    tabIndex={buttonTab}
                    onClick={(e) => {
                      e.stopPropagation();
                      api.askDelete(message.id);
                    }}
                    disabled={isDeleting}
                    className="btn btn-ghost btn-icon btn-danger-quiet message-action-delete"
                    title={t.chat.delete}
                    aria-label={t.chat.delete}
                  >
                    <Icon name="trash" />
                  </button>
                )}
                {/* Hung from the buttons, so it is where the press was, however long the message is */}
                {refusal && (
                  <p key={refusal} ref={placeRefusal} className="message-refusal" role="alert">
                    {refusal}
                  </p>
                )}
              </div>
            )}
          </div>
          </>
          )}
        </div>

  );
}

const MessageRow = memo(MessageRowView);
export default MessageRow;
