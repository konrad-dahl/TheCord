"use client";

import { useState, useRef, useCallback, useMemo, type Dispatch, type SetStateAction } from "react";
import { MemberRole } from "@prisma/client";
import MessageList from "./MessageList";
import { draftScope as draftScopeOf } from "@/lib/drafts";
import { useKeepRefused } from "./useKeepRefused";
import MessageInput from "./MessageInput";
import DebugConsole from "./DebugConsole";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import type { ReactionGroup } from "@/lib/reactions";
import type { ReplyQuote } from "@/lib/reply";
import { TYPING_INTERVAL_MS } from "@/lib/realtime/typing";
import type { AttachmentWire } from "@/lib/attachments";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";
import type { SealedChannels } from "./sealed";
import { SealedFilesProvider } from "./SealedFiles";
import type { Upload } from "./useAttachments";

/** `WAITING`: an encrypted channel's message the device holds and has not been able to send yet (see sealed.ts). */
export type MessageStatus = "PENDING" | "SENT" | "FAILED" | "WAITING";

/**
 * What an end-to-end encrypted conversation does in place of the routes: the text is sealed and opened on the device, so the
 * list and the composer call these and fetch nothing. Each answers the message as the device now holds it.
 */
export interface SealedDirect {
  send: (input: { content: string; replyTo: ReplyQuote | null; attachments: AttachmentWire[] }) => Promise<ClientMessage>;
  edit: (messageId: string, content: string) => Promise<{ content: string; editedAt: string }>;
  remove: (messageId: string) => Promise<void>;
  /** Puts this person's reaction on, or takes it off. */
  react: (messageId: string, emoji: string, on: boolean) => Promise<void>;
  /** Encrypts a picked file here and uploads the ciphertext; the answer's attachment carries what the message needs. */
  upload: (file: File, onProgress: (fraction: number) => void) => Upload;
  /** Fetches and opens a file of a message, as a channel's does. */
  openFile: SealedChannels["openFile"];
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
  /** The account that wrote it: stays after a kick or a ban, null once the account is deleted. Absent on a message that is still being sent (read it with messageAuthor). */
  author?: PublicUser | null;
  createdAt?: string;
  /** The message this one answers, the quote above it, and whether that original was deleted. */
  replyToId?: string | null;
  replyTo?: ReplyQuote | null;
  replyToDeleted?: boolean;
  /** When the author last edited it; absent or null for a message never edited. */
  editedAt?: string | null;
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
  /** `messages` are the previous channel's, held in place while this channel's first page is fetched (see MessageList). */
  stale?: boolean;
  /** The time-out the person is under (when it ends and why): the composer shows it in place of the box, and nothing can be posted. */
  timedOut?: { until: string; reason: string } | null;
  /** The page heard something from the server that its own device knows to be untrue (see sealed.ts): it stands in place of the composer. */
  stoppedNote?: string | null;
  /** A private channel of an encrypted server takes nothing for now: the composer says why, and replying and reacting go. */
  privateClosed?: boolean;
  /**
   * An end-to-end encrypted server's channel: send, edit, delete, react, older pages and files go through the device
   * (see sealed.ts). `sealedHint` is the line that explains the keys. One of `sealed` and `direct` is always set.
   */
  sealed?: SealedChannels;
  sealedHint?: string;
  /**
   * A direct conversation shown in this chat: the same list and composer, over the conversation's own functions on the device.
   * `serverId` is empty and `channelId` is the conversation's id. There is no typing signal and no mention list, and
   * `blockedNote` (when the two share no server any more) replaces the composer with that note.
   */
  direct?: {
    empty: { title: string; text: string };
    hint: string;
    blockedNote: string | null;
    blockedAlert?: boolean;
    sealed: SealedDirect;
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
  stale = false,
  timedOut = null,
  privateClosed = false,
  stoppedNote = null,
  sealed,
  sealedHint,
  direct,
}: ChatContainerProps) {
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  const { t, err } = useI18n();
  useKeepRefused({ scope: draftScopeOf(currentMember.user.id, channelId, !!direct), channelId, messages, setMessages, names, gone: t.chat.deletedUser });
  const [lastReadMessageId, setLastReadMessageId] = useState<string | null>(null);
  // The message the composer is answering. It is cleared when the message is sent, or by Escape.
  const [picked, setReplyingTo] = useState<ReplyQuote | null>(null);
  // A conversation's list holds all of it: a message that is not there any more was deleted, and cannot be answered
  const replyingTo = direct && picked && !messages.some((m) => m.id === picked.id) ? null : picked;
  // A person who is timed out reads and cannot post: the composer is replaced by the note, and replying and reacting go
  const timeoutNote = !direct && timedOut
    ? t.moderation.timedOutNotice(
        new Date(timedOut.until).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
        timedOut.reason,
      )
    : null;
  const closedNote = privateClosed ? err(PRIVATE_CHANNEL_CLOSED) : null;
  const canPost = direct
    ? direct.blockedNote === null
    : stoppedNote === null && timeoutNote === null && closedNote === null && (!isRestricted || currentMember.role !== MemberRole.GUEST);
  const messageSequenceRef = useRef(0);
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

  /** Hands a message to the device; answers it as the device now holds it. */
  const deliver = useCallback(
    async (content: string, reply: ReplyQuote | null, attachments: AttachmentWire[]): Promise<ClientMessage> => {
      // The device says whether it went out or waits
      if (sealed) return sealed.send(channelId, { content, replyTo: reply, attachments });
      if (direct) return { ...(await direct.sealed.send({ content, replyTo: reply, attachments })), status: "SENT" };
      throw new Error("Failed to send message");
    },
    [sealed, direct, channelId],
  );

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
        const stored = await deliver(content, reply, attachments);
        setMessages((prev) => prev.map((m) => (m.clientId === clientId ? stored : m)));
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
    [serverId, channelId, deliver, currentMember, replyingTo, setMessages]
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
        const stored = await deliver(message.content, message.replyTo ?? null, message.attachments ?? []);
        setMessages((prev) => prev.map((m) => (m.clientId === message.clientId ? stored : m)));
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
    [deliver, setMessages]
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
          stale={stale}
          sealed={sealed}
          direct={direct}
        />
      </div>

      <div className="chat-input-wrapper">
        <MessageInput
          userRole={currentMember.role}
          isRestricted={isRestricted}
          onSendMessage={sendMessage}
          upload={sealed ? (file, onProgress) => sealed.upload(channelId, file, onProgress) : direct?.sealed.upload}
          members={members}
          typingNames={typingNames}
          onTyping={canPost && !direct ? signalTyping : undefined}
          replyingTo={replyingTo}
          onCancelReply={() => setReplyingTo(null)}
          hint={direct?.hint ?? sealedHint}
          draftScope={draftScopeOf(currentMember.user.id, channelId, !!direct)}
          blockedNote={direct?.blockedNote ?? stoppedNote ?? closedNote ?? timeoutNote}
          blockedAlert={direct?.blockedAlert || stoppedNote !== null}
        />
      </div>

      {/* Debug Console - Only visible in debug mode */}
      <DebugConsole />
    </div>
  );
  // The bytes of an encrypted file are opened on this device: the provider tells the list and the viewer where
  const openFile = sealed?.openFile ?? direct?.sealed.openFile;
  return openFile ? <SealedFilesProvider openFile={openFile}>{body}</SealedFilesProvider> : body;
}
