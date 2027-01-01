"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, Dispatch, SetStateAction, useState } from "react";
import type { MemberRole } from "@prisma/client";
import type { ClientMessage, SealedDirect } from "./ChatContainer";
import type { SealedChannels } from "./sealed";
import Icon from "@/components/Icon";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { compareMessages, withoutMessage, withOwnReaction } from "@/lib/realtime/merge";
import { toEditable, toTokens, type MentionPick } from "@/lib/mentions";
import { hasReacted } from "@/lib/reactions";
import { excerpt as excerptOf, type ReplyQuote } from "@/lib/reply";
import MessageRow, { type MessageRowApi } from "./MessageRow";
import NewMessageAnnouncer from "./NewMessageAnnouncer";
import EmojiPicker from "./EmojiPicker";
import { usePanels } from "./Panels";
import ImageViewer from "./ImageViewer";
import { shownError } from "./sealedAttachments";
import { isImageAttachment } from "@/lib/attachments";
import { messageAuthor } from "@/lib/message-author";
import { useBlocks } from "@/components/safety/BlocksProvider";
import { dayLabel, isNewDay } from "@/lib/day-label";
import { continuesRun } from "@/lib/message-groups";
import { messagePath } from "@/lib/message-link";

/** How long the message a quote was clicked for stays highlighted. */
const FLASH_MS = 1400;

/** The shape of a channel waiting for its first page: who speaks (a name bar) or goes on (text only), and how long each line runs. */
const SKELETON_ROWS = [
  { name: 14, lines: [78] },
  { grouped: true, name: 0, lines: [46] },
  { name: 20, lines: [88, 52] },
  { name: 11, lines: [34] },
  { grouped: true, name: 0, lines: [71] },
  { grouped: true, name: 0, lines: [58] },
  { name: 16, lines: [92, 84, 36] },
  { name: 13, lines: [61] },
  { name: 18, lines: [74, 28] },
  { grouped: true, name: 0, lines: [49] },
].map((row) => ({ grouped: false, ...row }));

/** How many sent messages come after the last one the person read (all of them when it is not in the list). One pass. */
function countAfter(messages: ClientMessage[], lastReadId: string | null): number {
  if (!lastReadId) return 0;
  const at = messages.findIndex((m) => m.id === lastReadId);
  let count = 0;
  for (let i = at + 1; i < messages.length; i++) if (messages[i].status === "SENT") count++;
  return count;
}

/**
 * An object whose methods always call the newest handlers of `latest`, and which is itself made once. The rows of the
 * list take it as a prop, so a render of the list does not change any row's props.
 */
function useStableApi<T extends object>(latest: T): T {
  const ref = useRef(latest);
  useEffect(() => {
    ref.current = latest;
  });
  const [stable] = useState(
    () =>
      new Proxy({} as T, {
        get: (_target, key) => (...args: unknown[]) => (ref.current as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[key](...args),
      }),
  );
  return stable;
}

interface MessageListProps {
  serverId: string;
  channelId: string;
  messages: ClientMessage[];
  setMessages: Dispatch<SetStateAction<ClientMessage[]>>;
  /** The first page of the channel has arrived (the workspace holds the stream and fetches it). */
  loaded: boolean;
  hasMoreMessages: boolean;
  setHasMoreMessages: Dispatch<SetStateAction<boolean>>;
  reconnecting: boolean;
  onRetry: (message: ClientMessage) => Promise<void>;
  lastReadMessageId: string | null;
  setLastReadMessageId: (id: string) => void;
  currentMember: {
    id: string;
    role: MemberRole;
    user: PublicUser;
  };
  /** The server's current members, user id to name: what a mention token reads as. */
  names: ReadonlyMap<string, string>;
  /** The list moved to or from its newest message; the workspace reads a channel as read while it is there. */
  onAtBottomChange: (atBottom: boolean) => void;
  /** The viewer may post, so they may reply and add reactions. Taking back their own reaction is always allowed. */
  canPost: boolean;
  /** Start a reply to this message: the composer takes over. */
  onReply: (quote: ReplyQuote) => void;
  /** The message the composer is replying to now, if any. Escape on a message cancels it. */
  replyingToId: string | null;
  onCancelReply: () => void;
  /**
   * The messages are those of the channel that was on show a moment ago, kept while the next channel's page is fetched: the list is
   * dimmed and does not answer to the pointer or the keyboard, and it is replaced the moment the real messages arrive.
   */
  stale?: boolean;
  /**
   * A message to scroll to and highlight once it is in the list (a search hit). A new `n` asks again for the same
   * message. A list that starts with an anchor opens at it and not at the newest message.
   */
  anchor?: { id: string; n: number } | null;
  /**
   * An end-to-end encrypted server's channel: older pages, reactions, edits and deletes go through the device (see sealed.ts). One
   * of `sealed` and `direct` is always set.
   */
  sealed?: SealedChannels;
  /** A direct conversation shown in place of a channel: the empty-state text and the device's functions. Only the author deletes. */
  direct?: {
    empty: { title: string; text: string };
    sealed: SealedDirect;
  };
}

export default function MessageList({
  serverId,
  channelId,
  messages,
  setMessages,
  loaded,
  hasMoreMessages,
  setHasMoreMessages,
  reconnecting,
  onRetry,
  lastReadMessageId,
  setLastReadMessageId,
  currentMember,
  names,
  onAtBottomChange,
  canPost,
  onReply,
  replyingToId,
  onCancelReply,
  anchor = null,
  stale = false,
  sealed,
  direct,
}: MessageListProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showNewMessagesPopup, setShowNewMessagesPopup] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  // Deleting a message asks first, inline under the message the way the servers list asks about a server
  const [confirmingMessageId, setConfirmingMessageId] = useState<string | null>(null);
  // Blocking: the message whose question is open under it, and the blocked people's messages the viewer opened
  const [safetyFor, setSafetyFor] = useState<string | null>(null);
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(new Set());
  const { blocked } = useBlocks();
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  // The members picked from the mentions of the message being edited, to write its tokens back on save
  const [editPicks, setEditPicks] = useState<MentionPick[]>([]);
  // The reaction picker: which message it is for, and the button it hangs from
  const [picker, setPicker] = useState<{ messageId: string; anchor: HTMLElement } | null>(null);
  // The picture on show in the viewer: the message it is on, the picture and the thumbnail that opened it
  const [viewer, setViewer] = useState<{ messageId: string; imageId: string; opener: HTMLElement } | null>(null);
  // The message that has the keyboard (arrows move between messages, R replies)
  const [rovingId, setRovingId] = useState<string | null>(null);
  // Jumping to the original of a reply: the id being looked for, whether pages are being loaded for it, the one highlighted
  const [jumpTarget, setJumpTarget] = useState<string | null>(anchor?.id ?? null);
  const [seenAnchor, setSeenAnchor] = useState(anchor?.n ?? null);
  if (anchor && anchor.n !== seenAnchor) {
    setSeenAnchor(anchor.n);
    setJumpTarget(anchor.id);
  }
  // The first jump of a list that opened at an anchor has nowhere to travel from: it lands without scrolling over the list
  const instantRef = useRef(anchor !== null);
  const [finding, setFinding] = useState(false);
  const [notFoundNote, setNotFoundNote] = useState(false);
  // Copy link: the message whose link was just copied, and the note for a refusal, shown on the message whose button was pressed
  // (the top of the list is usually scrolled out of sight)
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ messageId: string; text: string } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const jumpingRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const wasAtBottomRef = useRef(anchor === null);
  const { t, err, lang } = useI18n();
  const { askMenu } = usePanels();

  // Scrolls the message list itself. scrollIntoView would also scroll the page on a phone, past the server header.
  // The first time the list holds the channel's own messages it lands on the newest at once: a smooth scroll from the top
  // would run past a hundred messages in front of the reader. Later arrivals scroll the short way.
  const filledRef = useRef(false);
  const scrollToBottom = (instant = false) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: container.scrollHeight, behavior: reduced || instant ? "auto" : "smooth" });
  };

  /** One page of messages older than `beforeId`, put into the list. Resolves to the page, oldest first. */
  const fetchOlder = async (beforeId: string): Promise<ClientMessage[]> => {
    // The device holds what it has opened: the page is read from it, and nothing is fetched. A direct conversation is read whole
    const held = sealed ? await sealed.older(channelId, beforeId) : [];
    if (held.length < 50) setHasMoreMessages(false);
    if (held.length > 0) {
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        return [...held.filter((m) => !existingIds.has(m.id)).map((m) => ({ ...m, status: "SENT" as const })), ...prev].sort(compareMessages);
      });
    }
    return held;
  };

  const loadOlderMessages = async () => {
    if (loadingOlder || !hasMoreMessages) return;

    // Get oldest message ID
    const oldestMessage = messages.find((m) => m.status === "SENT");
    if (!oldestMessage) return;

    setLoadingOlder(true);

    try {
      await fetchOlder(oldestMessage.id);
    } catch (err) {
      console.error("Failed to load older messages:", err);
    } finally {
      setLoadingOlder(false);
    }
  };

  /**
   * Go to the message a reply quotes. When it is loaded the list scrolls to it; when it is older than the page the list
   * holds, older pages are fetched one after another until it turns up (or the channel runs out), and then the list
   * scrolls. The message is highlighted for a moment either way.
   */
  const jumpTo = async (id: string) => {
    if (messages.some((m) => m.id === id)) {
      setJumpTarget(id);
      return;
    }
    if (jumpingRef.current || loadingOlder) return;
    jumpingRef.current = true;
    // The list must not follow new messages to the bottom while it is being filled upward
    wasAtBottomRef.current = false;
    setFinding(true);
    try {
      let before = messages.find((m) => m.status === "SENT")?.id;
      while (before) {
        const page = await fetchOlder(before);
        if (page.some((m) => m.id === id)) {
          setJumpTarget(id);
          return;
        }
        if (page.length < 50) break;
        before = page[0].id;
      }
      setNotFoundNote(true);
      timersRef.current.push(setTimeout(() => setNotFoundNote(false), 3000));
    } catch (error) {
      console.error("Failed to find the original message:", error);
    } finally {
      jumpingRef.current = false;
      setFinding(false);
      wasAtBottomRef.current = isUserAtBottom();
    }
  };

  // Once the target is in the list and drawn, scroll to the middle of the list and highlight it
  useEffect(() => {
    if (!jumpTarget) return;
    const container = scrollContainerRef.current;
    const element = container?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(jumpTarget)}"]`);
    if (!container || !element) {
      // A page that arrived without the message (it was deleted meanwhile): there is nothing to wait for
      if (loaded && messages.length > 0 && !jumpingRef.current && !messages.some((m) => m.id === jumpTarget)) setJumpTarget(null);
      return;
    }
    const box = container.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const top = container.scrollTop + (at.top - box.top) - (container.clientHeight - at.height) / 2;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: Math.max(top, 0), behavior: reduced || instantRef.current ? "auto" : "smooth" });
    instantRef.current = false;
    setFlashId(jumpTarget);
    setJumpTarget(null);
    timersRef.current.push(setTimeout(() => setFlashId(null), FLASH_MS));
  }, [jumpTarget, messages, loaded]);

  useEffect(() => {
    const timers = timersRef;
    return () => timers.current.forEach(clearTimeout);
  }, []);

  /** Add or take back the viewer's reaction: the list changes at once, and goes back if it could not be sent. */
  const toggleReaction = async (message: ClientMessage, emoji: string) => {
    const viewer = currentMember.user;
    const mine = hasReacted(message.reactions ?? [], emoji, viewer.id);

    setMessages((prev) => withOwnReaction(prev, message.id, emoji, viewer, !mine));
    try {
      if (sealed) await sealed.react(channelId, message.id, emoji, !mine);
      else await direct?.sealed.react(message.id, emoji, !mine);
    } catch (error) {
      setMessages((prev) => withOwnReaction(prev, message.id, emoji, viewer, mine));
      alert(err(shownError(error) ?? "Failed to add reaction"));
    }
  };

  /** Say on a message why what was asked of it did not happen, for a few seconds. */
  const showRefusal = (messageId: string, text: string) => {
    const note = { messageId, text };
    setRefusal(note);
    // Its own note only: a later refusal keeps its full time
    timersRef.current.push(setTimeout(() => setRefusal((current) => (current === note ? null : current)), 4000));
  };

  /** Put the address of a message on the clipboard: it opens the channel at the message. */
  const copyLink = (message: ClientMessage) => {
    const url = `${window.location.origin}${messagePath(lang, serverId, channelId, message.id)}`;
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopiedId(message.id);
        timersRef.current.push(setTimeout(() => setCopiedId((id) => (id === message.id ? null : id)), 2000));
      })
      .catch(() => {
        showRefusal(message.id, t.pins.copyFailed);
      });
  };

  const startReply = (message: ClientMessage) => {
    onReply({
      id: message.id,
      excerpt: excerptOf(message.content),
      author: messageAuthor(message),
    });
  };

  /** Delete a message: one's own, or another person's as an owner or a moderator. */
  const handleDeleteMessage = async (messageId: string) => {
    setDeletingMessageId(messageId);
    try {
      if (sealed) await sealed.remove(channelId, messageId);
      else await direct?.sealed.remove(messageId);
      // Remove from the list on show (the replies to it keep their place and read "Original message deleted")
      setConfirmingMessageId(null);
      setMessages((prev) => withoutMessage(prev, messageId));
    } catch (error) {
      console.error("Failed to delete message:", error);
      alert(
        err(shownError(error) ?? "Failed to delete message")
      );
    } finally {
      setDeletingMessageId(null);
    }
  };

  const handleEditMessage = async (messageId: string) => {
    if (!editContent.trim()) {
      setEditingMessageId(null);
      return;
    }

    try {
      const text = toTokens(editContent, editPicks);
      const saved = sealed ? await sealed.edit(channelId, messageId, text) : await direct?.sealed.edit(messageId, text);
      if (!saved) return;
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, content: saved.content, editedAt: saved.editedAt } : m)));
      setEditingMessageId(null);
      setEditContent("");
    } catch (error) {
      console.error("Failed to edit message:", error);
      alert(err(shownError(error) ?? "Failed to edit message"));
    }
  };

  const startEdit = (message: ClientMessage) => {
    const editable = toEditable(message.content, names, t.chat.deletedUser);
    setEditingMessageId(message.id);
    setEditContent(editable.text);
    setEditPicks(editable.picks);
  };

  const cancelEdit = () => {
    setEditingMessageId(null);
    setEditContent("");
  };

  // Check if user is at bottom
  const isUserAtBottom = () => {
    const container = scrollContainerRef.current;
    if (!container) return true;
    return (
      container.scrollHeight - container.scrollTop - container.clientHeight < 50
    );
  };

  // Track scroll position and mark messages as read
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const atBottom = isUserAtBottom();
      if (atBottom !== wasAtBottomRef.current) onAtBottomChange(atBottom);
      wasAtBottomRef.current = atBottom;

      if (atBottom) {
        setShowNewMessagesPopup(false);
        // Mark latest message as read
        const latestMessage = messages[messages.length - 1];
        if (latestMessage && latestMessage.status === "SENT") {
          setLastReadMessageId(latestMessage.id);
        }
      }
    };

    container.addEventListener("scroll", handleScroll);
    return () => container.removeEventListener("scroll", handleScroll);
  }, [messages, setLastReadMessageId, onAtBottomChange]);

  // Scroll to bottom when messages update (only if user WAS at bottom). A layout effect, so the list is never painted at the top first.
  useLayoutEffect(() => {
    // While the list is filled upward to reach the original of a reply, it stays where it is
    if (jumpingRef.current || jumpTarget) return;
    // Messages held in place while the channel's page is on the way are no list to land on; they show their newest end
    if (stale) {
      scrollToBottom(true);
      return;
    }
    if (wasAtBottomRef.current || messages.length === 1) {
      const first = !filledRef.current && messages.length > 0;
      if (messages.length > 0) filledRef.current = true;
      scrollToBottom(first);
      // Mark as read
      const latestMessage = messages[messages.length - 1];
      if (latestMessage && latestMessage.status === "SENT") {
        setLastReadMessageId(latestMessage.id);
      }
    } else {
      // User is scrolled up, check for new messages
      const unreadCount = countAfter(messages, lastReadMessageId);

      if (unreadCount > 0) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setShowNewMessagesPopup(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, stale]);

  // Detect scroll to top for pagination
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      if (container.scrollTop < 100 && !loadingOlder && hasMoreMessages) {
        void loadOlderMessages();
      }
    };

    container.addEventListener("scroll", handleScroll);
    return () => container.removeEventListener("scroll", handleScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingOlder, hasMoreMessages, messages]);

  // Somebody else's message that comes while the list is on show slides in, so the eye finds it; what was there already stands still
  const [openedAt] = useState(() => new Date().toISOString());

  // The one tab stop of the list: the message that has the keyboard, else the newest
  const stopId = rovingId && messages.some((m) => m.id === rovingId) ? rovingId : (messages[messages.length - 1]?.id ?? null);

  const api = useStableApi<MessageRowApi>({
    container: () => scrollContainerRef.current,
    setRoving: (id) => setRovingId((prev) => (prev === id ? prev : id)),
    cancelReply: onCancelReply,
    startReply,
    startEdit,
    setEditContent,
    saveEdit: (id) => void handleEditMessage(id),
    cancelEdit,
    togglePicker: (id, anchor) => setPicker((open) => (open?.messageId === id ? null : { messageId: id, anchor })),
    toggleSafety: (id) => setSafetyFor((open) => (open === id ? null : id)),
    closeSafety: () => setSafetyFor(null),
    copyLink,
    askDelete: setConfirmingMessageId,
    cancelConfirm: () => setConfirmingMessageId(null),
    deleteMessage: handleDeleteMessage,
    setRevealed: (id, shown) =>
      setRevealedIds((prev) => {
        const next = new Set(prev);
        if (shown) next.add(id);
        else next.delete(id);
        return next;
      }),
    jumpTo,
    retry: onRetry,
    openImage: (messageId, imageId, opener) => setViewer({ messageId, imageId, opener }),
    react: toggleReaction,
  });

  // Shown only after the live connection has been gone for a few seconds. It floats over the list, so it moves nothing.
  const reconnectingNote = reconnecting ? (
    <div className="connection-note" role="status">
      {t.chat.reconnecting}
    </div>
  ) : null;

  // The first child of every state below, so that it is in the page before there is anything to say
  const announcer = (
    <NewMessageAnnouncer messages={messages} ready={loaded && !stale} me={currentMember.user.id} blocked={blocked} names={names} />
  );

  // Show loading state during initial fetch
  if (!loaded && messages.length === 0) {
    return (
      <div className="relative h-full">
        {announcer}
        {reconnectingNote}
        {/* Rows the size of real messages, so the page does not move when they arrive */}
        <div className="message-list-container message-skeleton" role="status" aria-busy="true">
          <span className="sr-only">{t.chat.loading}</span>
          {SKELETON_ROWS.map((row, i) => (
            <div key={i} className={`skeleton-row${row.grouped ? " is-grouped" : ""}`} aria-hidden="true">
              {!row.grouped && <span className="skeleton-avatar" />}
              <div className="skeleton-body">
                {!row.grouped && <span className="skeleton-line skeleton-name" style={{ width: `${row.name}%` }} />}
                {row.lines.map((width, n) => (
                  <span key={n} className="skeleton-line" style={{ width: `${width}%` }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Show empty state only after initial load completes
  if (messages.length === 0) {
    // An owner nobody has joined yet has nobody to write to: the way to the invite link comes first
    const alone = !direct && currentMember.role === "OWNER" && names.size === 1;
    return (
      <div className="relative h-full">
        {announcer}
        {reconnectingNote}
        <div className="chat-state">
          <span className="state-icon">
            <Icon name="message" size={28} />
          </span>
          <h3 className="state-title">{direct ? direct.empty.title : alone ? t.chat.aloneTitle : t.chat.emptyTitle}</h3>
          <p className="state-text">
            {direct ? direct.empty.text : alone ? t.chat.aloneText : t.chat.emptyText}
          </p>
          {alone && (
            <button type="button" className="btn" onClick={askMenu}>
              <Icon name="link" />
              {t.chat.aloneInvite}
            </button>
          )}
          {!direct && (
            <p className="message-list-start">
              <Icon name="lock" size={14} />
              <span>{t.sealedChannels.note}</span>
            </p>
          )}
        </div>
      </div>
    );
  }

  const unreadCount = countAfter(messages, lastReadMessageId);

  // The pictures of the message the viewer is on (none once that message is gone, which closes the viewer)
  const viewerImages = viewer ? (messages.find((m) => m.id === viewer.messageId)?.attachments ?? []).filter(isImageAttachment) : [];

  const handleScrollToBottom = () => {
    scrollToBottom();
    setShowNewMessagesPopup(false);
    const latestMessage = messages[messages.length - 1];
    if (latestMessage && latestMessage.status === "SENT") {
      setLastReadMessageId(latestMessage.id);
    }
  };

  return (
    <div className="relative h-full">
      {announcer}
      {reconnectingNote}
      <div
        ref={scrollContainerRef}
        className={`message-list-container${stale ? " is-stale" : ""}`}
        aria-busy={stale || undefined}
        inert={stale}
      >
      {/* Top indicator */}
      {/* A direct conversation has the same note above its list, beside the safety number */}
      {!direct && !hasMoreMessages && messages.length > 0 && (
        <p className="message-list-start">
          <Icon name="lock" size={14} />
          <span>{t.sealedChannels.note}</span>
        </p>
      )}
      {finding ? (
        <div className="message-list-note" role="status">
          {t.chat.findingOriginal}
        </div>
      ) : (
        loadingOlder && (
          <div className="message-list-note">
            {t.chat.loadingOlder}
          </div>
        )
      )}
      {notFoundNote && (
        <div className="message-list-note" role="status">
          {t.chat.originalNotFound}
        </div>
      )}

      {messages.map((message, index) => {
        const id = message.id;
        const isEditing = editingMessageId === id;
        const authorId = messageAuthor(message)?.id ?? null;
        const newDay = isNewDay(messages[index - 1]?.sentAt, message.sentAt);
        const grouped = !newDay && continuesRun(messages[index - 1], message, { blockedIds: blocked });
        return (
          <Fragment key={id}>
            {newDay && <p className="message-day">{dayLabel(message.sentAt, new Date(), t.dateLocale, t.chat.days)}</p>}
            <MessageRow
              message={message}
              api={api}
              currentMember={currentMember}
              names={names}
              isTabStop={stopId === id}
              arrived={message.sentAt > openedAt && authorId !== currentMember.user.id}
              grouped={grouped && authorId !== null}
              isEditing={isEditing}
              editContent={isEditing ? editContent : ""}
              flash={flashId === id}
              isDeleting={deletingMessageId === id}
              confirming={confirmingMessageId === id}
              pickerOpen={picker?.messageId === id}
              safety={safetyFor === id}
              copied={copiedId === id}
              refusal={refusal?.messageId === id ? refusal.text : null}
              revealed={revealedIds.has(id)}
              replying={replyingToId !== null}
              canPost={canPost}
              isDirect={Boolean(direct)}
            />
          </Fragment>
        );
      })}
        <div ref={messagesEndRef} />
      </div>

      {viewer && viewerImages.length > 0 && (
        <ImageViewer images={viewerImages} startId={viewer.imageId} opener={viewer.opener} onClose={() => setViewer(null)} />
      )}

      {picker && (
        <EmojiPicker
          anchor={picker.anchor}
          onPick={(emoji) => {
            const target = messages.find((m) => m.id === picker.messageId);
            const anchor = picker.anchor;
            setPicker(null);
            anchor.focus();
            if (target) void toggleReaction(target, emoji);
          }}
          onClose={(restoreFocus) => {
            const anchor = picker.anchor;
            setPicker(null);
            if (restoreFocus) anchor.focus();
          }}
        />
      )}

      {/* New messages popup */}
      {showNewMessagesPopup && unreadCount > 0 && (
        <button
          onClick={handleScrollToBottom}
          className="new-messages-popup"
        >
          {t.chat.newMessages(unreadCount)} <Icon name="arrow-down" />
        </button>
      )}
    </div>
  );
}
