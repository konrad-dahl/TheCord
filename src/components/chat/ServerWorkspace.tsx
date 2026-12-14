"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { MemberRole } from "@prisma/client";
import ChannelList from "./ChannelList";
import ChatContainer, { type ClientMessage } from "./ChatContainer";
import { useMessageStream } from "./useMessageStream";
import { useApplyPresence } from "./PresenceContext";
import { currentTabId } from "./tab-id";
import { clearTyping, nextTypingExpiry, noteTyping, pruneTyping, typersIn, type TypingMap } from "@/lib/realtime/typing";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel, WireEvent } from "@/lib/realtime/bus";
import { applyUnreadEvent, clearChannel, totalMentions, type UnreadMap } from "@/lib/realtime/unread";
import { useMentionTitle } from "@/components/useMentionTitle";
import { applyChannelEvent, sortChannels } from "@/lib/realtime/channel";
import { applyRealtimeEvent, mergeSnapshot } from "@/lib/realtime/merge";
import { pathTo } from "@/site/routes";

interface ServerWorkspaceProps {
  serverId: string;
  /** The server's name and its actions, built by the page; they sit on top of the channel column. */
  header: ReactNode;
  initialChannels: RealtimeChannel[];
  /** The channel on show; null only for a server that has no channel at all. */
  channelId: string | null;
  currentMember: {
    id: string;
    role: MemberRole;
    user: PublicUser;
  };
  isRestricted: boolean;
  /** The server's members when the page was made; the workspace keeps them current on every (re)connect. */
  initialMembers: PublicUser[];
  /** What is unread in each channel when the page was made. */
  initialUnread: UnreadMap;
  /** The mentions waiting in the person's other servers: they count in the tab's title with this server's own. */
  otherMentions: number;
}

/** What a (re)connect fetches: the server's channels, its members, what is unread and the recent messages of the channel on show. */
interface Page {
  channels: RealtimeChannel[];
  messages: ClientMessage[];
  /** Null when the members could not be fetched: the list the workspace has stays. */
  members: PublicUser[] | null;
  /** Null when the unread state could not be fetched: the picture the workspace has stays. */
  unread: UnreadMap | null;
}

/** How long the newest message has to stay in view before the read is posted. A run of messages posts once. */
const READ_DEBOUNCE_MS = 400;

/**
 * The channel column and the chat beside it, on one live connection. The stream is one per server (GET
 * /api/servers/[id]/stream), so every channel's events arrive here: the list of channels takes all of them, and the
 * messages of the channel on show take the message events that carry its channelId. The workspace stays mounted when
 * the viewer opens another channel of the server, so the connection and the focus stay where they are; only the
 * messages start over. A channel that disappears under the viewer moves them to the first one left. Alt + Up and
 * Alt + Down open the channel above and below.
 */
export default function ServerWorkspace({
  serverId,
  header,
  initialChannels,
  channelId,
  currentMember,
  isRestricted,
  initialMembers,
  initialUnread,
  otherMentions,
}: ServerWorkspaceProps) {
  const router = useRouter();
  const { lang, t } = useI18n();

  const [channels, setChannels] = useState(initialChannels);
  // The newest list, readable by the stream's handlers and the key handler between two renders.
  const channelsRef = useRef(initialChannels);
  const [messages, setMessages] = useState<ClientMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);
  const [members, setMembers] = useState(initialMembers);
  const [unread, setUnread] = useState(initialUnread);
  // Who is typing in which channel, with when each signal runs out. Nothing about it is stored.
  const [typing, setTyping] = useState<TypingMap>({});
  const applyPresence = useApplyPresence();
  // Whether the open channel is scrolled to its newest message, and whether the tab is visible: only then is it read
  const [atBottom, setAtBottom] = useState(true);
  const [visible, setVisible] = useState(true);
  // What the stream's handlers need between two renders
  const seen = useRef({ channelId, atBottom, visible });
  useEffect(() => {
    seen.current = { channelId, atBottom, visible };
  });
  // The messages already counted as unread, so the same event twice counts once
  const counted = useRef(new Set<string>());
  // The newest message each channel's read was posted for
  const posted = useRef(new Map<string, string>());

  // Another channel on show: its messages start from nothing until its first page arrives.
  const [shownChannelId, setShownChannelId] = useState(channelId);
  if (shownChannelId !== channelId) {
    setShownChannelId(channelId);
    setMessages([]);
    setLoaded(false);
    setHasMoreMessages(true);
    setAtBottom(true);
  }

  const channelPath = (id: string) => pathTo(lang, "channel", { id: serverId, channelId: id });

  /**
   * Take a new list of channels: from a fetched page, from the stream, or from a change this person made. When the
   * channel on show is no longer in it the viewer moves to the first one left, and a server that had no channel
   * opens the first one that appears.
   */
  const updateChannels = (next: RealtimeChannel[]) => {
    if (next === channelsRef.current) return;
    channelsRef.current = next;
    setChannels(next);

    if (channelId && !next.some((c) => c.id === channelId)) {
      router.replace(next[0] ? channelPath(next[0].id) : pathTo(lang, "server", { id: serverId }));
    } else if (!channelId && next[0]) {
      router.replace(channelPath(next[0].id));
    }
  };

  const loadPage = async (): Promise<Page> => {
    // The members and the unread state improve the page and are not what it is made of: a failure leaves what there is
    const optional = (path: string) =>
      fetch(path, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);

    const [channelsRes, messagesRes, membersData, unreadData] = await Promise.all([
      fetch(`/api/servers/${serverId}/channels`, { credentials: "include" }),
      channelId
        ? fetch(`/api/servers/${serverId}/channels/${channelId}/messages`, { credentials: "include" })
        : Promise.resolve(null),
      optional(`/api/servers/${serverId}/members`),
      optional(`/api/servers/${serverId}/unread`),
    ]);

    if (!channelsRes.ok) throw new Error("Failed to fetch channels");
    // A channel deleted while this loads answers 404: the list has no such channel either, and moves the viewer on.
    if (messagesRes && !messagesRes.ok && messagesRes.status !== 404) throw new Error("Failed to fetch messages");

    const channelsData = await channelsRes.json();
    const messagesData = messagesRes?.ok ? await messagesRes.json() : null;
    return {
      channels: channelsData.channels || [],
      messages: messagesData?.messages || [],
      members: membersData?.members ? membersData.members.map((m: { user: PublicUser }) => m.user) : null,
      // Only the answer's own shape is taken: a map of channel ids
      unread: unreadData?.channels && typeof unreadData.channels === "object" && !Array.isArray(unreadData.channels) ? unreadData.channels : null,
    };
  };

  /** Ask the server what is unread: its answer is the truth, and the picture takes it whole. */
  const refreshUnread = async () => {
    try {
      const res = await fetch(`/api/servers/${serverId}/unread`, { credentials: "include" });
      if (res.ok) setUnread((await res.json()).channels);
    } catch {
      // The next (re)connect fetches it again.
    }
  };

  // The page replaces the list (see mergeSnapshot), so "load older" starts over from it.
  const applyPage = (page: Page) => {
    updateChannels(sortChannels(page.channels));
    setHasMoreMessages(page.messages.length >= 100);
    setLoaded(true);
    setMessages((prev) => mergeSnapshot(prev, page.messages));
    if (page.members) setMembers(page.members);
    if (page.unread) setUnread(page.unread);
  };

  const applyEvent = (event: WireEvent) => {
    // What is unread follows the same events as the lists do
    if (event.type === "message.created") {
      if (!counted.current.has(event.message.id)) {
        counted.current.add(event.message.id);
        const viewing = {
          userId: currentMember.user.id,
          isSeen: (id: string) => seen.current.channelId === id && seen.current.atBottom && seen.current.visible,
        };
        setUnread((prev) => applyUnreadEvent(prev, event, viewing));
      }
    } else if (event.type === "channel.deleted") {
      setUnread((prev) => applyUnreadEvent(prev, event, { userId: currentMember.user.id, isSeen: () => false }));
    } else if (event.type === "message.deleted" && event.message.member?.user.id !== currentMember.user.id) {
      // A deleted message may have been one of the unread; only the server knows which
      void refreshUnread();
    }

    switch (event.type) {
      case "presence.changed":
        applyPresence(event.userId, event.state);
        return;
      case "typing":
        setTyping((prev) => noteTyping(prev, event.channelId, event.userId, Date.now()));
        return;
      case "channel.read":
        // Read on another device (or this one): the answer says what is still unread behind it
        void refreshUnread();
        return;
      case "channel.created":
      case "channel.updated":
      case "channel.deleted":
        updateChannels(applyChannelEvent(channelsRef.current, event));
        return;
      case "member.removed":
        setMembers((prev) => prev.filter((m) => m.id !== event.userId));
        setMessages((prev) => applyRealtimeEvent(prev, event));
        return;
      case "reaction.added":
      case "reaction.removed":
        if (event.channelId !== channelId) return;
        setMessages((prev) => applyRealtimeEvent(prev, event));
        return;
      default:
        // Someone's message ends their typing at once, in whichever channel it is
        if (event.type === "message.created" && event.message.member) {
          const author = event.message.member.user.id;
          setTyping((prev) => clearTyping(prev, event.message.channelId, author));
        }
        // The stream carries every channel's messages; this chat shows one.
        if (event.message.channelId !== channelId) return;
        setMessages((prev) => applyRealtimeEvent(prev, event));
    }
  };

  // The tab tells the server when it comes to the front or goes to the back, and again whenever the stream (re)connects
  const [tabId] = useState(currentTabId);
  const reportVisibility = () => {
    fetch("/api/presence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ tab: tabId, visible: document.visibilityState === "visible" }),
      keepalive: true,
    }).catch(() => {
      // The next change, or the next (re)connect, tells it again.
    });
  };

  const { reconnecting, reload } = useMessageStream<Page>({
    serverId,
    userId: currentMember.user.id,
    loadPage,
    onPage: applyPage,
    onEvent: applyEvent,
    tab: tabId,
    onConnected: reportVisibility,
  });

  // The connection stays when the viewer opens another channel; the new channel's page is fetched over it.
  const fetchedFor = useRef(channelId);
  useEffect(() => {
    if (fetchedFor.current === channelId) return;
    fetchedFor.current = channelId;
    reload();
  }, [channelId, reload]);

  // Alt + Up and Alt + Down open the channel above and below the one on show. A keyboard action, so no motion.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      // While a channel name is being typed the keys belong to the field.
      if ((event.target as HTMLElement | null)?.closest?.("[data-channel-field]")) return;

      const list = channelsRef.current;
      const at = list.findIndex((c) => c.id === channelId);
      if (at === -1) return;
      event.preventDefault();
      const next = list[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) router.push(pathTo(lang, "channel", { id: serverId, channelId: next.id }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [channelId, lang, router, serverId]);

  // A tab that is not in front reads nothing, and the server is told, since a person with every tab hidden turns idle.
  // The browser says when that changes.
  const reportRef = useRef(reportVisibility);
  useEffect(() => {
    reportRef.current = reportVisibility;
  });
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    const onChange = () => {
      onVisibility();
      reportRef.current();
    };
    onVisibility();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  // A typing signal that is not renewed runs out six seconds after the last one: one timer for the nearest, no polling.
  useEffect(() => {
    const next = nextTypingExpiry(typing);
    if (next === null) return;
    const timer = setTimeout(() => setTyping((prev) => pruneTyping(prev, Date.now())), Math.max(next - Date.now(), 0) + 1);
    return () => clearTimeout(timer);
  }, [typing]);

  // The open channel counts as read once its newest message has been in view, in a visible tab, for a moment.
  const newestId = useMemo(
    () => messages.findLast((m) => m.channelId === channelId && m.status === "SENT")?.id ?? null,
    [messages, channelId],
  );
  useEffect(() => {
    if (!channelId || !loaded || !atBottom || !visible || !newestId) return;
    if (posted.current.get(channelId) === newestId) return;

    const timer = setTimeout(() => {
      fetch(`/api/servers/${serverId}/channels/${channelId}/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ upTo: newestId }),
      })
        .then((res) => {
          if (!res.ok) return;
          posted.current.set(channelId, newestId);
          setUnread((prev) => clearChannel(prev, channelId));
        })
        .catch(() => {
          // Posted again the next time something changes; the server's state is not touched by a failed read.
        });
    }, READ_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [serverId, channelId, loaded, atBottom, visible, newestId]);

  // The tab's title carries the mentions waiting in every server: (3) TheCord
  useMentionTitle(totalMentions(unread) + otherMentions, [channelId]);

  const active = channels.find((c) => c.id === channelId);
  // Whatever order things arrive in, the chat is handed only the messages that carry its channel's id.
  const shownMessages = useMemo(() => messages.filter((m) => m.channelId === channelId), [messages, channelId]);
  const isOwner = currentMember.role === "OWNER";
  // The names in the line under the composer: whoever is typing in the open channel and is still a member. The timer
  // above removes a signal when it runs out, so every signal in the picture is live (a time of 0 leaves them all in).
  const typingNames = typersIn(typing, channelId ?? "", currentMember.user.id, 0)
    .map((id) => members.find((m) => m.id === id)?.name)
    .filter((name): name is string => Boolean(name));

  return (
    <>
      <div className="channel-column">
        {header}
        <ChannelList
          serverId={serverId}
          channels={channels}
          activeId={channelId}
          isOwner={isOwner}
          onChange={updateChannels}
          unread={unread}
        />
      </div>

      <div className="chat-main-area">
        {active ? (
          <>
            <div className="chat-channel-bar">
              <h2 className="chat-channel-title">
                <span className="channel-hash" aria-hidden="true">
                  #
                </span>
                <span className="chat-channel-name">{active.name}</span>
              </h2>
            </div>
            <ChatContainer
              key={active.id}
              serverId={serverId}
              channelId={active.id}
              currentMember={currentMember}
              isRestricted={isRestricted}
              messages={shownMessages}
              setMessages={setMessages}
              loaded={loaded}
              hasMoreMessages={hasMoreMessages}
              setHasMoreMessages={setHasMoreMessages}
              reconnecting={reconnecting}
              members={members}
              typingNames={typingNames}
              onAtBottomChange={setAtBottom}
            />
          </>
        ) : !channelId ? (
          <div className="chat-state">
            <span className="state-icon">
              <Icon name="message" size={22} />
            </span>
            <h3 className="state-title">{t.channels.emptyTitle}</h3>
            <p className="state-text">{isOwner ? t.channels.emptyTextOwner : t.channels.emptyText}</p>
          </div>
        ) : null}
      </div>
    </>
  );
}
