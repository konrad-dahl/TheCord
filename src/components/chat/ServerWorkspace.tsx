"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { MemberRole } from "@prisma/client";
import ChannelList from "./ChannelList";
import ChatContainer, { type ClientMessage } from "./ChatContainer";
import { useMessageStream } from "./useMessageStream";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel, RealtimeEvent } from "@/lib/realtime/bus";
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
}

/** What a (re)connect fetches: the server's channels and the recent messages of the channel on show. */
interface Page {
  channels: RealtimeChannel[];
  messages: ClientMessage[];
}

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
}: ServerWorkspaceProps) {
  const router = useRouter();
  const { lang, t } = useI18n();

  const [channels, setChannels] = useState(initialChannels);
  // The newest list, readable by the stream's handlers and the key handler between two renders.
  const channelsRef = useRef(initialChannels);
  const [messages, setMessages] = useState<ClientMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);

  // Another channel on show: its messages start from nothing until its first page arrives.
  const [shownChannelId, setShownChannelId] = useState(channelId);
  if (shownChannelId !== channelId) {
    setShownChannelId(channelId);
    setMessages([]);
    setLoaded(false);
    setHasMoreMessages(true);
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
    const [channelsRes, messagesRes] = await Promise.all([
      fetch(`/api/servers/${serverId}/channels`, { credentials: "include" }),
      channelId
        ? fetch(`/api/servers/${serverId}/channels/${channelId}/messages`, { credentials: "include" })
        : Promise.resolve(null),
    ]);

    if (!channelsRes.ok) throw new Error("Failed to fetch channels");
    // A channel deleted while this loads answers 404: the list has no such channel either, and moves the viewer on.
    if (messagesRes && !messagesRes.ok && messagesRes.status !== 404) throw new Error("Failed to fetch messages");

    const channelsData = await channelsRes.json();
    const messagesData = messagesRes?.ok ? await messagesRes.json() : null;
    return { channels: channelsData.channels || [], messages: messagesData?.messages || [] };
  };

  // The page replaces the list (see mergeSnapshot), so "load older" starts over from it.
  const applyPage = (page: Page) => {
    updateChannels(sortChannels(page.channels));
    setHasMoreMessages(page.messages.length >= 100);
    setLoaded(true);
    setMessages((prev) => mergeSnapshot(prev, page.messages));
  };

  const applyEvent = (event: RealtimeEvent) => {
    switch (event.type) {
      case "channel.created":
      case "channel.updated":
      case "channel.deleted":
        updateChannels(applyChannelEvent(channelsRef.current, event));
        return;
      case "member.removed":
        setMessages((prev) => applyRealtimeEvent(prev, event));
        return;
      default:
        // The stream carries every channel's messages; this chat shows one.
        if (event.message.channelId !== channelId) return;
        setMessages((prev) => applyRealtimeEvent(prev, event));
    }
  };

  const { reconnecting, reload } = useMessageStream<Page>({
    serverId,
    userId: currentMember.user.id,
    loadPage,
    onPage: applyPage,
    onEvent: applyEvent,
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

  const active = channels.find((c) => c.id === channelId);
  // Whatever order things arrive in, the chat is handed only the messages that carry its channel's id.
  const shownMessages = useMemo(() => messages.filter((m) => m.channelId === channelId), [messages, channelId]);
  const isOwner = currentMember.role === "OWNER";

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
