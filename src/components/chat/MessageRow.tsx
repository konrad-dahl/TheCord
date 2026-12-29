"use client";

import { memo, useCallback, useState, type ReactNode } from "react";
import { MemberRole } from "@prisma/client";
import type { ClientMessage } from "./ChatContainer";
import type { SealedChannels } from "./sealed";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { mentionsAsText } from "@/lib/mentions";
import { mentionsUser } from "@/lib/realtime/unread";
import MessageText from "./MessageText";
import ReactionChips from "./ReactionChips";
import MessageAttachments from "./MessageAttachments";
import { outranks, REASON_MAX } from "@/lib/moderation";
import { messageAuthor } from "@/lib/message-author";
import { useBlocks } from "@/components/safety/BlocksProvider";
import BlockPrompt from "@/components/safety/BlockPrompt";
import ReportForm from "@/components/safety/ReportForm";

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
  toggleSafety: (id: string, mode: "block" | "report") => void;
  closeSafety: () => void;
  copyLink: (message: ClientMessage) => void;
  pin: (message: ClientMessage) => Promise<void>;
  askDelete: (id: string, needsReason: boolean) => void;
  setRemoveReason: (text: string) => void;
  cancelRemove: () => void;
  cancelConfirm: () => void;
  deleteMessage: (id: string, reason?: string) => Promise<void>;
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
  /** A message in a run by the same person: no avatar and no name, the time shows in the gutter on hover. */
  grouped: boolean;
  isEditing: boolean;
  /** The text in the edit box; only the row being edited gets it. */
  editContent: string;
  flash: boolean;
  isDeleting: boolean;
  confirming: boolean;
  removing: boolean;
  removeReason: string;
  pickerOpen: boolean;
  safety: "block" | "report" | null;
  copied: boolean;
  pinning: boolean;
  /** Why a pin or a copied link was just refused on this message, else null. */
  refusal: string | null;
  revealed: boolean;
  /** The composer is answering a message: Escape on a row cancels it. */
  replying: boolean;
  canPost: boolean;
  canPin: boolean;
  isDebug: boolean;
  sealed?: SealedChannels;
  /** The row is in a direct conversation: no replies, reactions, pins or moderation. */
  isDirect: boolean;
}

/** One message of the list. Pure in its props, so the list redraws only the rows whose own state changed. */
function MessageRowView({
  message,
  api,
  currentMember,
  names,
  isTabStop,
  grouped,
  isEditing,
  editContent,
  flash,
  isDeleting,
  confirming,
  removing,
  removeReason,
  pickerOpen,
  safety,
  copied,
  pinning,
  refusal,
  revealed,
  replying,
  canPost,
  canPin,
  isDebug,
  sealed,
  isDirect,
}: MessageRowProps): ReactNode {
  const { t, err } = useI18n();
  const { blocked, unblock } = useBlocks();
  // The pointer and the keyboard focus belong to the row itself: moving over a message redraws that message alone
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);

  // On a phone the toolbar stands over the row (theme.scss), and under it when the list has no room above: the top of the
  // list cuts it off, and the button to the first unread message lies over the list's first rows
  const placeToolbar = useCallback(
    (toolbar: HTMLElement | null) => {
      const list = api.container();
      if (!toolbar || !list) return;
      // Measured from above every time: this can run again on a toolbar that has already moved
      toolbar.classList.remove("is-below");
      const jump = list.parentElement?.querySelector(".jump-unread");
      const ceiling = Math.max(list.getBoundingClientRect().top, jump?.getBoundingClientRect().bottom ?? 0);
      toolbar.classList.toggle("is-below", toolbar.getBoundingClientRect().top < ceiling);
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

  const roleColor = !author
    ? "var(--color-text-tertiary)"
    : author.role === "OWNER"
    ? "var(--color-accent)"
    : author.role === "MODERATOR"
    ? "var(--color-signal)"
    : "var(--color-text-secondary)";

  // Delete permission logic (matches RBAC matrix: the ladder of canKickMember)
  const isOwnMessage = !!person && person.id === currentMember.user.id;
  const isOwner = currentMember.role === MemberRole.OWNER;
  const isModerator = currentMember.role === MemberRole.MODERATOR;

  const canDelete = !author
    ? isOwnMessage || isOwner || isModerator // A message whose author has left: an owner or a moderator removes it
    : isOwnMessage || // Anyone can delete own messages
      outranks(currentMember.role, author.role as MemberRole); // Owner: moderators' and guests'; Moderator: guests'
  // Someone else's message goes with a reason, for the moderation log (a direct conversation has no moderation)
  // (an encrypted channel's removal is a signed message to the group, which has no log to give a reason to)
  const needsReason = !isDirect && !sealed && !isOwnMessage;

  // In debug mode, show delete button on all messages (a direct conversation has no roles to try)
  const showDeleteButton = canDelete || (isDebug && !isDirect);

  // A message of a person the viewer has blocked is a notice with a button, until the viewer opens it
  const authorId = person ? person.id : null;
  const authorName = person?.name ?? "";
  const isBlockedAuthor = !isOwnMessage && authorId !== null && blocked.has(authorId);
  const hidden = isBlockedAuthor && !revealed;
  const canSafety = !isOwnMessage && authorId !== null && message.status === "SENT";

  const mentionsViewer = !isOwnMessage && !isBlockedAuthor && mentionsUser(message.content, currentMember.user.id);
  const isSent = message.status === "SENT";
  const clock = new Date(message.sentAt).toLocaleTimeString(t.dateLocale, { hour: "2-digit", minute: "2-digit", hour12: false });

  // Replying and reacting are posting, so the same rule applies; debug mode shows them to try the refusal
  const mayPost = !isDirect && (canPost || isDebug);
  const showActions = isSent && !isEditing && !hidden && (hovered || focusWithin || pickerOpen || safety !== null || refusal !== null);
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
          aria-keyshortcuts={isSent && mayPost ? "r" : undefined}
          className={`message-item${grouped ? " is-grouped" : ""} ${isOwnMessage ? "message-own" : "message-other"}${isEditing ? " message-editing" : ""}${mentionsViewer ? " message-mentions-you" : ""}${flash ? " is-flash" : ""}`}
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
            } else if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey && isSent && mayPost) {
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
          {/* Reply, react, edit and delete float at the top of the message */}
          {showActions && (
            <div ref={placeToolbar} className="message-actions">
              {mayPost && (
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
                  {/* A report names a message the server holds; an encrypted channel's messages are ciphertext to it, so there is nothing to name */}
                  {!sealed && (
                  <button
                    type="button"
                    tabIndex={buttonTab}
                    onClick={(e) => {
                      e.stopPropagation();
                      api.toggleSafety(message.id, "report");
                    }}
                    className="btn btn-ghost btn-icon"
                    title={t.safety.reportMessageTitle}
                    aria-label={t.safety.reportMessageTitle}
                    aria-expanded={safety === "report"}
                  >
                    <Icon name="flag" />
                  </button>
                  )}
                  <button
                    type="button"
                    tabIndex={buttonTab}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isBlockedAuthor) {
                        void unblock(authorId);
                      } else {
                        api.toggleSafety(message.id, "block");
                      }
                    }}
                    className="btn btn-ghost btn-icon"
                    title={isBlockedAuthor ? t.safety.unblock : t.safety.blockTitle(authorName)}
                    aria-label={isBlockedAuthor ? t.safety.unblock : t.safety.blockTitle(authorName)}
                    aria-expanded={safety === "block"}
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
              {!isDirect && !sealed && (canPin || isDebug) && (
                <button
                  type="button"
                  tabIndex={buttonTab}
                  onClick={(e) => {
                    e.stopPropagation();
                    void api.pin(message);
                  }}
                  disabled={pinning}
                  className={`btn btn-ghost btn-icon${message.pinnedAt ? " is-active" : ""}`}
                  title={message.pinnedAt ? t.pins.unpin : t.pins.pin}
                  aria-label={message.pinnedAt ? t.pins.unpin : t.pins.pin}
                  aria-pressed={Boolean(message.pinnedAt)}
                >
                  <Icon name="pin" />
                </button>
              )}
              {showDeleteButton && (
                <button
                  type="button"
                  tabIndex={buttonTab}
                  onClick={(e) => {
                    e.stopPropagation();
                    api.askDelete(message.id, needsReason);
                  }}
                  disabled={isDeleting}
                  className="btn btn-ghost btn-icon btn-danger-quiet message-action-delete"
                  title={isDebug && !canDelete ? t.members.blocked : t.chat.delete}
                  aria-label={t.chat.delete}
                >
                  <Icon name="x" />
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
              className="avatar avatar-sm bg-tertiary message-avatar"
              style={{ borderColor: roleColor }}
              name={person ? person.name : "?"}
              pictureId={person ? person.avatarId : null}
            />
          )}
          <div className="message-content">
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
                  <span>{t.chat.originalDeleted}</span>
                </p>
              )
            )}
            <div className={`message-header${grouped ? " message-header-quiet" : ""}`}>
              <span className="message-author" style={{ color: roleColor }}>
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
              {message.pinnedAt && (
                <span className="message-pinned" title={t.pins.pinnedMark}>
                  <Icon name="pin" size={12} />
                  <span className="sr-only">{t.pins.pinnedMark}</span>
                </span>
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
              message.content && (
                <div className="message-text">
                  <MessageText
                    content={message.content}
                    names={names}
                    deletedLabel={t.chat.deletedUser}
                    viewerId={currentMember.user.id}
                  />
                </div>
              )
            )}
            {message.status === "WAITING" && (
              <p className="message-waiting" role="status">
                <Icon name="clock" size={14} />
                <span>{t.sealedChannels.waitingToSend}</span>
              </p>
            )}
            {removing && (
              <form
                className="message-remove-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (removeReason.trim()) void api.deleteMessage(message.id, removeReason.trim());
                }}
              >
                <label htmlFor={`remove-reason-${message.id}`}>{t.moderation.removeMessageLabel}</label>
                <input
                  id={`remove-reason-${message.id}`}
                  type="text"
                  value={removeReason}
                  onChange={(e) => api.setRemoveReason(e.target.value)}
                  maxLength={REASON_MAX}
                  placeholder={t.moderation.removeMessagePlaceholder}
                  autoComplete="off"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Escape") api.cancelRemove();
                  }}
                />
                <div className="message-remove-actions">
                  <button type="submit" className="btn btn-sm btn-danger" disabled={isDeleting || !removeReason.trim()}>
                    {t.moderation.removeMessageConfirm}
                  </button>
                  <button type="button" className="btn btn-sm btn-secondary" onClick={() => api.cancelRemove()}>
                    {t.chat.cancel}
                  </button>
                </div>
              </form>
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
            {safety !== null && authorId !== null && (
              safety === "block" ? (
                <BlockPrompt userId={authorId} name={authorName} onDone={() => api.closeSafety()} />
              ) : (
                <ReportForm
                  target={isDirect ? { kind: "directMessage", messageId: message.id } : { kind: "message", messageId: message.id }}
                  title={t.safety.reportMessageTitle}
                  onDone={() => api.closeSafety()}
                />
              )
            )}
            {!isEditing && message.attachments && message.attachments.length > 0 && (
              <MessageAttachments
                attachments={message.attachments}
                onOpenImage={(imageId, opener) => api.openImage(message.id, imageId, opener)}
              />
            )}
            {isSent && !isDirect && (
              <ReactionChips
                reactions={message.reactions ?? []}
                viewerId={currentMember.user.id}
                canReact={mayPost}
                onToggle={(emoji) => void api.react(message, emoji)}
              />
            )}
          </div>
          </>
          )}
        </div>

  );
}

const MessageRow = memo(MessageRowView);
export default MessageRow;
