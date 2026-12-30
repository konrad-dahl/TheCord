"use client";

import { useState, useRef, useCallback, useMemo, type Dispatch, type SetStateAction } from "react";
import { MemberRole } from "@prisma/client";
import MessageList from "./MessageList";
import { ReadableRefusedError } from "@/lib/encrypted-only";
import { draftScope as draftScopeOf } from "@/lib/drafts";
import MessageInput from "./MessageInput";
import DebugConsole from "./DebugConsole";
import { useDebug } from "@/contexts/DebugContext";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import type { ReactionGroup } from "@/lib/reactions";
import type { ReplyQuote } from "@/lib/reply";
import { TYPING_INTERVAL_MS } from "@/lib/realtime/typing";
import type { DirectMessageWire } from "@/lib/realtime/direct";
import type { AttachmentWire } from "@/lib/attachments";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";
import type { SealedChannels } from "./sealed";
import { SealedFilesProvider } from "./SealedFiles";

/** `WAITING`: an encrypted channel's message the device holds and has not been able to send yet (see sealed.ts). */
export type MessageStatus = "PENDING" | "SENT" | "FAILED" | "WAITING";

/**
 * What an end-to-end encrypted conversation does in place of the routes: the text is sealed and opened on the device, so the
 * list and the composer call these and fetch nothing. Each answers the message as the device now holds it.
 */
export interface SealedDirect {
  send: (content: string) => Promise<ClientMessage>;
  edit: (messageId: string, content: string) => Promise<{ content: string; editedAt: string }>;
  remove: (messageId: string) => Promise<void>;
}

export interface ClientMessage {
  id: string;
  clientId: string;
  content: string;
  sentAt: string;
  sequence: number;
  status: MessageStatus;
  serverId: string;
  channelId: string;
  // null once the author's membership or account is gone (a kick, a ban, a deleted account)
  member: {
    id: string;
    role: string;
    user: PublicUser;
  } | null;
  /** The account that wrote it: stays after a kick or a ban, null once the account is deleted. Absent on a message the server has not answered for yet (read it with messageAuthor). */
  author?: PublicUser | null;
  createdAt?: string;
  /** The message this one answers, the quote above it, and whether that original was deleted. */
  replyToId?: string | null;
  replyTo?: ReplyQuote | null;
  replyToDeleted?: boolean;
  /** When the author last edited it; absent or null for a message never edited. */
  editedAt?: string | null;
  /** When the message was pinned to its channel; absent or null for one that is not pinned. */
  pinnedAt?: string | null;
  reactions?: ReactionGroup[];
  /** The files on the message. Absent or empty for a message with none. */
  attachments?: AttachmentWire[];
  error?: string;
  retryCount?: number;
}

interface ChatContainerProps {
  serverId: string;
  /** The channel on show. The workspace above keeps the list for it and keys this component by it, so a channel starts fresh. */
  channelId: string;
  currentMember: {
    id: string;
    role: MemberRole;
    user: PublicUser;
  };
  isRestricted: boolean;
  messages: ClientMessage[];
  setMessages: Dispatch<SetStateAction<ClientMessage[]>>;
  /** The first page of the channel has arrived. */
  loaded: boolean;
  hasMoreMessages: boolean;
  setHasMoreMessages: Dispatch<SetStateAction<boolean>>;
  /** The live connection has been gone for a few seconds. */
  reconnecting: boolean;
  /** The server's current members: what the composer offers after @, and what a mention token in a message reads as. */
  members: PublicUser[];
  /** The names of the people typing in this channel, the viewer left out: the line under the composer is made from them. */
  typingNames: string[];
  /** The list moved to or from its newest message (the workspace reads the channel as read while it is there). */
  onAtBottomChange: (atBottom: boolean) => void;
  /** The message to open at and highlight (a search hit); see MessageList. */
  anchor?: { id: string; n: number } | null;
  /** The viewer is an owner or a moderator: a message gets Pin and Unpin. */
  canPin?: boolean;
  /** `messages` are the previous channel's, held in place while this channel's first page is fetched (see MessageList). */
  stale?: boolean;
  /** How far the person had read this channel when it opened: the New divider goes after it. */
  readAt?: string | null;
  /** The time-out the person is under (when it ends and why): the composer shows it in place of the box, and nothing can be posted. */
  timedOut?: { until: string; reason: string } | null;
  /** The server is switched to end-to-end encryption: its earlier messages are read-only and the composer says so. */
  legacyFrozen?: boolean;
  /** The page heard something from the server that its own device knows to be untrue (see sealed.ts): it stands in place of the composer. */
  stoppedNote?: string | null;
  /** A private channel of an encrypted server takes nothing for now: the composer says why, and replying and reacting go. */
  privateClosed?: boolean;
  /** The server refused a post because of a time-out the page did not know of (403 `timed_out`): it says when it ends and why. */
  onTimedOut?: (timeout: { until: string; reason: string }) => void;
  /**
   * A direct conversation shown in this chat: the same list and composer, over the conversation's messages route.
   * `serverId` is empty and `channelId` is the conversation's id. There is no typing signal, no reply and no
   * mention list, and `blockedNote` (when the two share no server any more) replaces the composer with that note.
   */
  /**
   * An end-to-end encrypted server's channel: send, edit, delete, react, older pages and files go through the device
   * (see sealed.ts) and nothing is posted to the message routes. `hint` replaces the line that explains the keys.
   */
  sealed?: SealedChannels;
  sealedHint?: string;
  direct?: {
    messagesPath: string;
    /** Where a file picked in the composer is uploaded. */
    attachmentsPath: string;
    toClient: (raw: DirectMessageWire) => ClientMessage;
    empty: { title: string; text: string };
    hint: string;
    blockedNote: string | null;
    blockedAlert?: boolean;
    /** Set for an encrypted conversation: send, edit and delete go through the device, and no files are attached. */
    sealed?: SealedDirect;
  };
}

export default function ChatContainer({
  serverId,
  channelId,
  currentMember,
  isRestricted,
  messages,
  setMessages,
  loaded,
  hasMoreMessages,
  setHasMoreMessages,
  reconnecting,
  members,
  typingNames,
  onAtBottomChange,
  anchor = null,
  canPin = false,
  stale = false,
  readAt = null,
  timedOut = null,
  legacyFrozen = false,
  privateClosed = false,
  stoppedNote = null,
  onTimedOut,
  sealed,
  sealedHint,
  direct,
}: ChatContainerProps) {
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  const [lastReadMessageId, setLastReadMessageId] = useState<string | null>(null);
  // The message the composer is answering. It is cleared when the message is sent, or by Escape.
  const [replyingTo, setReplyingTo] = useState<ReplyQuote | null>(null);
  const { isDebug, logAction } = useDebug();
  const { t, err } = useI18n();
  // A person who is timed out reads and cannot post: the composer is replaced by the note, and replying and reacting go
  const timeoutNote = !direct && timedOut
    ? t.moderation.timedOutNotice(
        new Date(timedOut.until).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
        timedOut.reason,
      )
    : null;
  // A server that is switched to end-to-end encryption keeps its plaintext history read-only: the composer of the plaintext list is
  // replaced by a note. An encrypted channel (`sealed`) is written through the device, so the switch does not close its composer.
  const legacyNote = !direct && !sealed && legacyFrozen ? t.encryption.frozenNote : null;
  const closedNote = privateClosed ? err(PRIVATE_CHANNEL_CLOSED) : null;
  const canPost = direct
    ? direct.blockedNote === null
    : stoppedNote === null && timeoutNote === null && legacyNote === null && closedNote === null && (!isRestricted || currentMember.role !== MemberRole.GUEST);
  const messageSequenceRef = useRef(0);
  const messagesPath = direct?.messagesPath ?? `/api/servers/${serverId}/channels/${channelId}/messages`;
  const attachmentsPath = direct?.attachmentsPath ?? `/api/servers/${serverId}/channels/${channelId}/attachments`;

  // Tell the server this person is typing, at most once per interval; the server refuses a faster one anyway
  const lastTypingSignal = useRef(0);
  const signalTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingSignal.current < TYPING_INTERVAL_MS + 200) return;
    lastTypingSignal.current = now;
    fetch(`/api/servers/${serverId}/channels/${channelId}/typing`, { method: "POST", credentials: "include" }).catch(() => {
      // A signal that does not arrive costs nothing: the next keystroke sends another.
    });
  }, [serverId, channelId]);

  // Add optimistic message and sync in background
  const sendMessage = useCallback(
    async (content: string, attachments: AttachmentWire[] = []) => {
      // The reply the message answers is taken now, so a later change of mind does not alter a message already on its way
      const reply = replyingTo;
      setReplyingTo(null);

      // Increment sequence
      messageSequenceRef.current += 1;
      const sequence = messageSequenceRef.current;

      const clientId = crypto.randomUUID();
      // Only the optimistic copy carries this time, for its label while it is sent; the server stamps the stored one
      const sentAt = new Date().toISOString();

      const optimisticMessage: ClientMessage = {
        id: clientId, // Temporary ID
        clientId,
        content,
        sentAt,
        sequence,
        status: "PENDING",
        serverId,
        channelId,
        member: currentMember,
        replyToId: reply?.id ?? null,
        replyTo: reply,
        replyToDeleted: false,
        editedAt: null,
        reactions: [],
        attachments,
      };

      // Add to state instantly
      setMessages((prev) => [...prev, optimisticMessage]);

      // Background sync
      try {
        if (sealed) {
          const stored = await sealed.send(channelId, { content, replyTo: reply, attachments });
          // The device says whether it went out or waits
          setMessages((prev) => prev.map((m) => (m.clientId === clientId ? stored : m)));
          return;
        }
        if (direct?.sealed) {
          const sealed = await direct.sealed.send(content);
          setMessages((prev) => prev.map((m) => (m.clientId === clientId ? { ...sealed, status: "SENT" as const } : m)));
          return;
        }
        if (process.env.THECORD_ENCRYPTED_ONLY === "1") throw new ReadableRefusedError();
        const res = await fetch(messagesPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            clientId,
            content,
            sequence,
            ...(reply && { replyToId: reply.id }),
            ...(attachments.length > 0 && { attachmentIds: attachments.map((file) => file.id) }),
          }),
        });

        const data = await res.json();

        if (!res.ok) {
          // Log debug action for failed message
          if (isDebug) {
            logAction("POST", messagesPath, res.status, err(data.error || "Failed to send message"));
          }
          // A time-out the page did not know of: the answer says when it ends and why, and the composer shows it
          if (data.error === "timed_out" && typeof data.until === "string") {
            onTimedOut?.({ until: data.until, reason: typeof data.reason === "string" ? data.reason : "" });
          }
          throw new Error(data.error || "Failed to send message");
        }

        // Log debug action for successful message
        if (isDebug) {
          logAction("POST", messagesPath, res.status, t.chat.messageSent);
        }

        const serverMessage = direct ? direct.toClient(data) : data;

        // Update to SENT
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId
              ? { ...serverMessage, status: "SENT" as const }
              : m
          )
        );
      } catch (error) {
        // Mark as FAILED
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === clientId
              ? {
                  ...m,
                  status: "FAILED" as const,
                  error: error instanceof Error ? error.message : "Unknown error",
                }
              : m
          )
        );
      }
    },
    [serverId, channelId, messagesPath, direct, sealed, currentMember, replyingTo, isDebug, logAction, t, err, setMessages, onTimedOut]
  );

  // Retry failed message
  const retryMessage = useCallback(
    async (message: ClientMessage) => {
      // Update status back to PENDING
      setMessages((prev) =>
        prev.map((m) =>
          m.clientId === message.clientId
            ? {
                ...m,
                status: "PENDING" as const,
                error: undefined,
                retryCount: (m.retryCount || 0) + 1,
              }
            : m
        )
      );

      // Retry sync
      try {
        if (sealed) {
          const stored = await sealed.send(channelId, { content: message.content, replyTo: message.replyTo ?? null, attachments: message.attachments ?? [] });
          setMessages((prev) => prev.map((m) => (m.clientId === message.clientId ? stored : m)));
          return;
        }
        if (direct?.sealed) {
          const sealed = await direct.sealed.send(message.content);
          setMessages((prev) => prev.map((m) => (m.clientId === message.clientId ? { ...sealed, status: "SENT" as const } : m)));
          return;
        }
        if (process.env.THECORD_ENCRYPTED_ONLY === "1") throw new ReadableRefusedError();
        const res = await fetch(messagesPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            clientId: message.clientId,
            content: message.content,
            sequence: message.sequence,
            ...(message.replyToId && { replyToId: message.replyToId }),
            ...(message.attachments && message.attachments.length > 0 && { attachmentIds: message.attachments.map((file) => file.id) }),
          }),
        });

        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Failed to send message");
        }

        const raw = await res.json();
        const serverMessage = direct ? direct.toClient(raw) : raw;

        // Update to SENT
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === message.clientId
              ? { ...serverMessage, status: "SENT" as const }
              : m
          )
        );
      } catch (error) {
        // Mark as FAILED again
        setMessages((prev) =>
          prev.map((m) =>
            m.clientId === message.clientId
              ? {
                  ...m,
                  status: "FAILED" as const,
                  error:
                    error instanceof Error ? error.message : "Unknown error",
                }
              : m
          )
        );
      }
    },
    [messagesPath, channelId, direct, sealed, setMessages]
  );

  const body = (
    <div className="chat-container">
      <div className="chat-feed">
        <MessageList
          serverId={serverId}
          channelId={channelId}
          messages={messages}
          setMessages={setMessages}
          loaded={loaded}
          hasMoreMessages={hasMoreMessages}
          setHasMoreMessages={setHasMoreMessages}
          reconnecting={reconnecting}
          onRetry={retryMessage}
          lastReadMessageId={lastReadMessageId}
          setLastReadMessageId={setLastReadMessageId}
          currentMember={currentMember}
          names={names}
          onAtBottomChange={onAtBottomChange}
          canPost={canPost}
          onReply={setReplyingTo}
          replyingToId={replyingTo?.id ?? null}
          onCancelReply={() => setReplyingTo(null)}
          anchor={anchor}
          canPin={canPin}
          stale={stale}
          readAt={readAt}
          sealed={sealed}
          direct={direct}
        />
      </div>

      <div className="chat-input-wrapper">
        <MessageInput
          userRole={currentMember.role}
          isRestricted={isRestricted}
          onSendMessage={sendMessage}
          attachmentsPath={attachmentsPath}
          noFiles={Boolean(direct?.sealed)}
          upload={sealed ? (file, onProgress) => sealed.upload(channelId, file, onProgress) : undefined}
          members={members}
          typingNames={typingNames}
          onTyping={canPost && !direct ? signalTyping : undefined}
          replyingTo={replyingTo}
          onCancelReply={() => setReplyingTo(null)}
          hint={direct?.hint ?? sealedHint}
          draftScope={draftScopeOf(currentMember.user.id, channelId, !!direct)}
          blockedNote={direct?.blockedNote ?? stoppedNote ?? closedNote ?? timeoutNote ?? legacyNote}
          blockedAlert={direct?.blockedAlert || stoppedNote !== null}
        />
      </div>

      {/* Debug Console - Only visible in debug mode */}
      <DebugConsole />
    </div>
  );
  // The bytes of an encrypted channel's files are opened on this device: the provider tells the list and the viewer where
  return sealed ? <SealedFilesProvider openFile={sealed.openFile}>{body}</SealedFilesProvider> : body;
}
