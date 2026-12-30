"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, Dispatch, SetStateAction, useState } from "react";
import type { MemberRole } from "@prisma/client";
import type { ClientMessage, SealedDirect } from "./ChatContainer";
import type { SealedChannels } from "./sealed";
import { useDebug } from "@/contexts/DebugContext";
import Icon from "@/components/Icon";
import { ReadableRefusedError } from "@/lib/encrypted-only";
import type { PublicUser } from "@/lib/public-user";
import { useI18n } from "@/i18n/I18nProvider";
import { applyRealtimeEvent, compareMessages, withoutMessage } from "@/lib/realtime/merge";
import { toEditable, toTokens, type MentionPick } from "@/lib/mentions";
import { hasReacted } from "@/lib/reactions";
import { excerpt as excerptOf, type ReplyQuote } from "@/lib/reply";
import MessageRow, { type MessageRowApi } from "./MessageRow";
import NewMessageAnnouncer from "./NewMessageAnnouncer";
import EmojiPicker from "./EmojiPicker";
import ImageViewer from "./ImageViewer";
import { isImageAttachment } from "@/lib/attachments";
import { messageAuthor } from "@/lib/message-author";
import { findFirstUnread } from "@/lib/first-unread";
import { useBlocks } from "@/components/safety/BlocksProvider";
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
  /** The viewer is an owner or a moderator: a message gets Pin and Unpin (a channel's messages only; a conversation has no pins). */
  canPin?: boolean;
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
   * How far the person had read this channel when it was opened (their read marker, from the server). The first message
   * after it by someone else gets the New divider. Absent or null: no divider.
   */
  readAt?: string | null;
  /**
   * A direct conversation shown in place of a channel: the messages route to read, edit and delete through (the
   * channel's own is built from serverId and channelId when it is not given), how a fetched message becomes a list
   * message, and the empty-state text. A direct list has no replies and no reactions, and only the author deletes.
   */
  /** An end-to-end encrypted server's channel: older pages, reactions, edits and deletes go through the device (see sealed.ts). */
  sealed?: SealedChannels;
  direct?: {
    messagesPath: string;
    toClient: (raw: never) => ClientMessage;
    empty: { title: string; text: string };
    /** An encrypted conversation: edit and delete go through the device and nothing is fetched. */
    sealed?: SealedDirect;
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
  readAt = null,
  canPin = false,
  stale = false,
  sealed,
  direct,
}: MessageListProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showNewMessagesPopup, setShowNewMessagesPopup] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  // Removing someone else's message asks for a reason first: the message it is for, and what has been typed
  const [removingMessageId, setRemovingMessageId] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  // Deleting one's own message asks first, inline under the message the way the servers list asks about a server
  const [confirmingMessageId, setConfirmingMessageId] = useState<string | null>(null);
  // Blocking and reporting: the message whose question is open under it, and the blocked people's messages the viewer opened
  const [safetyFor, setSafetyFor] = useState<{ messageId: string; mode: "block" | "report" } | null>(null);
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
  // Pin and Copy link: the message a pin is being sent for, the one whose link was just copied, and the note for a refusal
  // of either, shown on the message whose button was pressed (the top of the list is usually scrolled out of sight)
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ messageId: string; text: string } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const jumpingRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const wasAtBottomRef = useRef(anchor === null);
  // Where the unread messages began when the channel opened. Taken once, so a message that arrives while the person reads
  // does not move it; looked at again only while older pages could still hold the real first unread message.
  const [unreadStart, setUnreadStart] = useState<{ id: string | null; known: boolean } | null>(null);
  const [dividerPlace, setDividerPlace] = useState<"below" | "visible" | "above">("visible");
  // Set once the person has had the divider in view. A divider above the view that they have not seen is unread, to be
  // jumped to; one they have been past is read. The list scrolling itself to the newest message passes the divider on the
  // way and counts for nothing, so only a scroll the person made (touchedRef) or the landing at the divider sets it.
  const [dividerSeen, setDividerSeen] = useState(false);
  const touchedRef = useRef(false);
  const [dividerScroll, setDividerScroll] = useState(0);
  const landedRef = useRef(false);
  if (readAt && !anchor && loaded && messages.length > 0 && (unreadStart === null || !unreadStart.known)) {
    const found = findFirstUnread(messages, readAt, currentMember.user.id, hasMoreMessages);
    if (!unreadStart || unreadStart.id !== found.id || unreadStart.known !== found.known) setUnreadStart(found);
  }
  const { isDebug, logAction } = useDebug();
  const { t, err, lang } = useI18n();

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

  const dividerElement = () => scrollContainerRef.current?.querySelector<HTMLElement>("[data-unread-divider]") ?? null;

  /** Where the divider is in relation to the visible part of the list. */
  const measureDivider = () => {
    const container = scrollContainerRef.current;
    const element = dividerElement();
    if (!container || !element) return;
    const box = container.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const place = at.bottom < box.top ? "above" : at.top > box.bottom ? "below" : "visible";
    if (place === "visible" && touchedRef.current) setDividerSeen(true);
    setDividerPlace(place);
  };

  const messagesPath = direct?.messagesPath ?? `/api/servers/${serverId}/channels/${channelId}/messages`;

  /** One page of messages older than `beforeId`, put into the list. Resolves to the page, oldest first. */
  const fetchOlder = async (beforeId: string): Promise<ClientMessage[]> => {
    if (sealed) {
      // The device holds what it has opened: the page is read from it, and nothing is fetched
      const held = await sealed.older(channelId, beforeId);
      if (held.length < 50) setHasMoreMessages(false);
      if (held.length > 0) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          return [...held.filter((m) => !existingIds.has(m.id)).map((m) => ({ ...m, status: "SENT" as const })), ...prev].sort(compareMessages);
        });
      }
      return held;
    }
    const res = await fetch(`${messagesPath}?before=${beforeId}&limit=50`, {
      credentials: "include",
    });

    if (!res.ok) throw new Error("Failed to load older messages");

    const data = await res.json();
    const olderMessages: ClientMessage[] = direct ? (data.messages || []).map(direct.toClient) : data.messages || [];

    // If we got less than requested, no more messages exist
    if (olderMessages.length < 50) {
      setHasMoreMessages(false);
    }

    if (olderMessages.length > 0) {
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.clientId));
        const newMessages = olderMessages
          .filter((m) => !existingIds.has(m.clientId))
          .map((m) => ({ ...m, status: "SENT" as const }));

        return [...newMessages, ...prev].sort(compareMessages);
      });
    }
    return olderMessages;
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

  /** Add or take back the viewer's reaction: the list changes at once, and goes back if the server refuses. */
  const toggleReaction = async (message: ClientMessage, emoji: string) => {
    const viewer = currentMember.user;
    const mine = hasReacted(message.reactions ?? [], emoji, viewer.id);
    const event = (type: "reaction.added" | "reaction.removed") =>
      ({ type, messageId: message.id, channelId, emoji, user: viewer }) as const;
    const path = `${messagesPath}/${message.id}/reactions`;

    setMessages((prev) => applyRealtimeEvent(prev, event(mine ? "reaction.removed" : "reaction.added")));
    try {
      if (sealed) {
        await sealed.react(channelId, message.id, emoji, !mine);
        return;
      }
      if (process.env.THECORD_ENCRYPTED_ONLY === "1") throw new ReadableRefusedError();
      const res = mine
        ? await fetch(`${path}/${encodeURIComponent(emoji)}`, { method: "DELETE", credentials: "include" })
        : await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ emoji }),
          });
      const data = await res.json().catch(() => ({}));
      if (isDebug) {
        logAction(mine ? "DELETE" : "POST", path, res.status, res.ok ? t.chat.react : err(data.error || "Failed to add reaction"));
      }
      if (!res.ok) throw new Error(data.error || (mine ? "Failed to remove reaction" : "Failed to add reaction"));
    } catch (error) {
      setMessages((prev) => applyRealtimeEvent(prev, event(mine ? "reaction.added" : "reaction.removed")));
      alert(err(error instanceof Error ? error.message : "Failed to add reaction"));
    }
  };

  /** Say on a message why what was asked of it did not happen, for a few seconds. */
  const showRefusal = (messageId: string, text: string) => {
    const note = { messageId, text };
    setRefusal(note);
    // Its own note only: a later refusal keeps its full time
    timersRef.current.push(setTimeout(() => setRefusal((current) => (current === note ? null : current)), 4000));
  };

  /** Pin a message to the channel or take its pin off. The stream carries the change to everyone; the answer puts it in this list at once. */
  const handlePin = async (message: ClientMessage) => {
    const pin = !message.pinnedAt;
    const path = `${messagesPath}/${encodeURIComponent(message.id)}/pin`;
    setPinningId(message.id);
    setRefusal(null);
    try {
      const res = await fetch(path, { method: pin ? "PUT" : "DELETE", credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (isDebug) logAction(pin ? "PUT" : "DELETE", path, res.status, res.ok ? (pin ? t.pins.pinned : t.pins.unpinned) : err(data.error || "Failed to pin"));
      if (!res.ok) {
        showRefusal(message.id, data.error === "pin_limit" ? t.pins.limitReached(typeof data.limit === "number" ? data.limit : 50) : err(data.error || "Failed to pin"));
        return;
      }
      if (data.message) setMessages((prev) => applyRealtimeEvent(prev, { type: pin ? "message.pinned" : "message.unpinned", message: data.message }));
    } catch (error) {
      console.error("Failed to pin the message:", error);
      showRefusal(message.id, err("Failed to pin"));
    } finally {
      setPinningId(null);
    }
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

  /** Delete a message. A moderator's removal of another person's message carries the reason the moderation log keeps. */
  const handleDeleteMessage = async (messageId: string, reason?: string) => {
    setDeletingMessageId(messageId);
    try {
      if (sealed) {
        await sealed.remove(channelId, messageId);
        setRemovingMessageId(null);
        setConfirmingMessageId(null);
        setMessages((prev) => withoutMessage(prev, messageId));
        return;
      }
      if (direct?.sealed) {
        await direct.sealed.remove(messageId);
        setRemovingMessageId(null);
        setConfirmingMessageId(null);
        setMessages((prev) => withoutMessage(prev, messageId));
        return;
      }
      const res = await fetch(`${messagesPath}/${messageId}`, {
        method: "DELETE",
        credentials: "include",
        ...(reason !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) }),
      });

      const data = await res.json();

      if (!res.ok) {
        // Log debug action for failed delete
        if (isDebug) {
          logAction("DELETE", `${messagesPath}/${messageId}`, res.status, err(data.error || "Failed to delete message"));
        }
        throw new Error(data.error || "Failed to delete message");
      }

      // Log debug action for successful delete
      if (isDebug) {
        logAction("DELETE", `${messagesPath}/${messageId}`, res.status, t.chat.messageDeleted);
      }

      // Remove from local state (the replies to it keep their place and read "Original message deleted")
      setRemovingMessageId(null);
      setConfirmingMessageId(null);
      setMessages((prev) => withoutMessage(prev, messageId));
    } catch (error) {
      console.error("Failed to delete message:", error);
      alert(
        err(error instanceof Error ? error.message : "Failed to delete message")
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
      if (sealed) {
        const saved = await sealed.edit(channelId, messageId, toTokens(editContent, editPicks));
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, content: saved.content, editedAt: saved.editedAt } : m)));
        setEditingMessageId(null);
        setEditContent("");
        return;
      }
      if (direct?.sealed) {
        const saved = await direct.sealed.edit(messageId, toTokens(editContent, editPicks));
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, content: saved.content, editedAt: saved.editedAt } : m)));
        setEditingMessageId(null);
        setEditContent("");
        return;
      }
      if (process.env.THECORD_ENCRYPTED_ONLY === "1") throw new ReadableRefusedError();
      const res = await fetch(`${messagesPath}/${messageId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ content: toTokens(editContent, editPicks) }),
      });

      const data = await res.json();

      if (!res.ok) {
        // Log debug action for failed edit
        if (isDebug) {
          logAction("PATCH", `${messagesPath}/${messageId}`, res.status, err(data.error || "Failed to edit message"));
        }
        throw new Error(data.error || "Failed to edit message");
      }

      // Log debug action for successful edit
      if (isDebug) {
        logAction("PATCH", `${messagesPath}/${messageId}`, res.status, t.chat.messageEdited);
      }

      // Update local state
      const savedContent: string = data.message?.content ?? toTokens(editContent, editPicks);
      const savedEditedAt: string = data.message?.editedAt ?? new Date().toISOString();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, content: savedContent, editedAt: savedEditedAt } : m
        )
      );
      setEditingMessageId(null);
      setEditContent("");
    } catch (error) {
      console.error("Failed to edit message:", error);
      alert(err(error instanceof Error ? error.message : "Failed to edit message"));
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

  // The person reading on past the divider is what clears it and the button; the scroll tells where it is
  const dividerId = unreadStart?.known ? unreadStart.id : null;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !dividerId) return;
    const touched = () => {
      touchedRef.current = true;
    };
    const kinds = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const kind of kinds) container.addEventListener(kind, touched, { passive: true });
    container.addEventListener("scroll", measureDivider, { passive: true });
    measureDivider();
    return () => {
      for (const kind of kinds) container.removeEventListener(kind, touched);
      container.removeEventListener("scroll", measureDivider);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dividerId, loaded]);

  // After a jump: scroll to the divider once it is in the list
  useEffect(() => {
    if (dividerScroll === 0) return;
    const container = scrollContainerRef.current;
    const element = dividerElement();
    if (!container || !element) return;
    const top = container.scrollTop + (element.getBoundingClientRect().top - container.getBoundingClientRect().top) - 12;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({ top: Math.max(top, 0), behavior: reduced ? "auto" : "smooth" });
  }, [dividerScroll]);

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

    // The first time the channel has its messages and its read marker: when the unread messages fit in one screen the
    // list opens at the divider, and otherwise at the newest message, with the button to jump
    if (!landedRef.current && readAt && !anchor && loaded && messages.length > 1) {
      landedRef.current = true;
      const container = scrollContainerRef.current;
      const element = dividerElement();
      if (container && element) {
        const box = container.getBoundingClientRect();
        const top = container.scrollTop + (element.getBoundingClientRect().top - box.top);
        if (container.scrollHeight - top <= container.clientHeight) {
          container.scrollTo({ top: Math.max(top - 12, 0), behavior: "auto" });
          wasAtBottomRef.current = isUserAtBottom();
          setDividerSeen(true);
          return;
        }
      }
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
    toggleSafety: (id, mode) => setSafetyFor((open) => (open?.messageId === id && open.mode === mode ? null : { messageId: id, mode })),
    closeSafety: () => setSafetyFor(null),
    copyLink,
    pin: handlePin,
    askDelete: (id, needsReason) => {
      if (needsReason) {
        setConfirmingMessageId(null);
        setRemoveReason("");
        setRemovingMessageId(id);
      } else {
        setRemovingMessageId(null);
        setConfirmingMessageId(id);
      }
    },
    setRemoveReason,
    cancelRemove: () => setRemovingMessageId(null),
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
    return (
      <div className="relative h-full">
        {announcer}
        {reconnectingNote}
        <div className="chat-state">
          <span className="state-icon">
            <Icon name="message" size={22} />
          </span>
          <h3 className="state-title">{direct ? direct.empty.title : t.chat.emptyTitle}</h3>
          <p className="state-text">
            {direct ? direct.empty.text : t.chat.emptyText}
          </p>
        </div>
      </div>
    );
  }

  const unreadCount = countAfter(messages, lastReadMessageId);

  // The pictures of the message the viewer is on (none once that message is gone, which closes the viewer)
  const viewerImages = viewer ? (messages.find((m) => m.id === viewer.messageId)?.attachments ?? []).filter(isImageAttachment) : [];

  // The button is offered while the first unread message is out of sight; reading on past it, or reaching it, ends it
  const showJump = unreadStart?.id != null && !dividerSeen && (!unreadStart.known || dividerPlace === "above");
  const jumpToFirstUnread = async () => {
    touchedRef.current = true;
    if (unreadStart?.known) {
      setDividerScroll((n) => n + 1);
      return;
    }
    if (jumpingRef.current || loadingOlder) return;
    jumpingRef.current = true;
    // The list must not follow new messages to the bottom while it is being filled upward
    wasAtBottomRef.current = false;
    setFinding(true);
    try {
      let all = messages;
      let before = messages.find((m) => m.status === "SENT")?.id;
      while (before) {
        const page = await fetchOlder(before);
        all = [...page, ...all];
        if (findFirstUnread(all, readAt, currentMember.user.id, page.length >= 50).known) break;
        if (page.length < 50) break;
        before = page[0].id;
      }
      setDividerPlace("above");
      setDividerScroll((n) => n + 1);
    } catch (error) {
      console.error("Failed to find the first unread message:", error);
    } finally {
      jumpingRef.current = false;
      setFinding(false);
      wasAtBottomRef.current = isUserAtBottom();
    }
  };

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
      {!hasMoreMessages && messages.length > 0 && (
        <div className="message-list-note">
          {t.chat.topReached}
        </div>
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
        const removing = removingMessageId === id;
        const authorId = messageAuthor(message)?.id ?? null;
        const grouped = continuesRun(messages[index - 1], message, { blockedIds: blocked, dividerBefore: dividerId === id });
        return (
          <Fragment key={id}>
            {dividerId === id && (
              <div
                data-unread-divider
                role="separator"
                aria-label={t.chat.newDivider}
                className={`unread-divider${dividerPlace === "above" && dividerSeen ? " is-read" : ""}`}
              >
                <span aria-hidden="true">{t.chat.newDivider}</span>
              </div>
            )}
            <MessageRow
              message={message}
              api={api}
              currentMember={currentMember}
              names={names}
              isTabStop={stopId === id}
              grouped={grouped && authorId !== null}
              isEditing={isEditing}
              editContent={isEditing ? editContent : ""}
              flash={flashId === id}
              isDeleting={deletingMessageId === id}
              confirming={confirmingMessageId === id}
              removing={removing}
              removeReason={removing ? removeReason : ""}
              pickerOpen={picker?.messageId === id}
              safety={safetyFor?.messageId === id ? safetyFor.mode : null}
              copied={copiedId === id}
              pinning={pinningId === id}
              refusal={refusal?.messageId === id ? refusal.text : null}
              revealed={revealedIds.has(id)}
              replying={replyingToId !== null}
              canPost={canPost}
              canPin={canPin}
              isDebug={isDebug}
              sealed={sealed}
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

      {showJump && (
        <button
          type="button"
          onClick={() => void jumpToFirstUnread()}
          className={`jump-unread${reconnecting ? " is-below-note" : ""}`}
        >
          <span className="jump-unread-icon" aria-hidden="true">
            <Icon name="arrow-down" size={16} />
          </span>
          {t.chat.jumpToFirstUnread}
        </button>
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
