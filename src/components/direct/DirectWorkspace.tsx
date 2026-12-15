"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ChatContainer, { type ClientMessage } from "@/components/chat/ChatContainer";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import { useI18n } from "@/i18n/I18nProvider";
import type { ConversationSummary } from "@/lib/direct";
import type { PublicUser } from "@/lib/public-user";
import type { DirectEvent, DirectMessageWire } from "@/lib/realtime/direct";
import { applyDirectListEvent, applyDirectMessageEvent, sortConversations, toClientMessage } from "@/lib/realtime/direct-client";
import { mergeSnapshot } from "@/lib/realtime/merge";
import { Panel, usePanels } from "@/components/chat/Panels";
import ConversationList from "./ConversationList";
import { useDirect, type DirectSignal } from "./DirectProvider";
import { useBlocks } from "@/components/safety/BlocksProvider";
import SafetyChoices, { type SafetyMode } from "@/components/safety/SafetyChoices";

/** The composer offers no @ list in a conversation; one array, so the chat's memo on it holds. */
const NO_MEMBERS: PublicUser[] = [];
const NO_NAMES: string[] = [];

/** How long the newest message has to stay in view before the read is posted. A run of messages posts once. */
const READ_DEBOUNCE_MS = 400;

/** The conversation on show. `canSend` is whether the two still share a server and neither has blocked the other when the page was made. */
export interface ActiveConversation {
  id: string;
  other: PublicUser | null;
  canSend: boolean;
}

/**
 * The list of conversations beside the conversation on show, on the person's one live connection (see DirectProvider).
 * The chat is the channel chat's message list and composer over the conversation's routes. A page of messages is
 * fetched on mount and again each time the stream (re)connects, and events that arrive while it is fetched are held and
 * applied after it, so a page read just before an event cannot undo it.
 *
 * It sits in the page's row of panels (see Panels.tsx). On a phone the list of conversations, with the servers' rail
 * beside it, is the drawer on the left of the chat, as on a server's page; opening a conversation slides the chat in.
 */
export default function DirectWorkspace({
  viewer,
  initialConversations,
  initialNow,
  active,
  rail,
}: {
  viewer: PublicUser;
  initialConversations: ConversationSummary[];
  /** The time the page was made (ISO), the first reference for "5 min. ago". */
  initialNow: string;
  active: ActiveConversation | null;
  /** The person's servers as a strip beside the list; shown on a phone, where the drawer holds both. */
  rail?: ReactNode;
}) {
  const { t } = useI18n();
  const panels = usePanels();
  const direct = useDirect();
  const activeId = active?.id ?? null;

  const [conversations, setConversations] = useState(initialConversations);
  const [now, setNow] = useState(() => new Date(initialNow));
  const [messages, setMessages] = useState<ClientMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [canSend, setCanSend] = useState(active?.canSend ?? false);
  const { blocked } = useBlocks();
  // The block and report choices under the bar, for the conversation they were opened in (another conversation starts closed)
  const [personMenu, setPersonMenu] = useState<{ conversationId: string; mode: SafetyMode } | null>(null);
  const personMenuButton = useRef<HTMLButtonElement>(null);
  const personMenuMode = personMenu && personMenu.conversationId === activeId ? personMenu.mode : null;
  const [atBottom, setAtBottom] = useState(true);
  const [visible, setVisible] = useState(true);

  // What the stream's handlers need between two renders
  const seen = useRef({ activeId, atBottom, visible });
  useEffect(() => {
    seen.current = { activeId, atBottom, visible };
  });
  const posted = useRef<string | null>(null);
  const loading = useRef(0);
  const held = useRef<DirectEvent[]>([]);
  const latestLoad = useRef(0);

  const seeing = useCallback((id: string) => seen.current.activeId === id && seen.current.atBottom && seen.current.visible, []);

  const loadList = useCallback(async () => {
    try {
      const res = await fetch("/api/conversations", { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.conversations)) {
        setConversations(sortConversations(data.conversations));
        setNow(new Date());
      }
    } catch {
      // The next event or reconnect fetches it again.
    }
  }, []);

  const loadMessages = useCallback(async () => {
    if (!activeId) return;
    const id = ++latestLoad.current;
    loading.current++;
    try {
      const [conversationRes, messagesRes] = await Promise.all([
        fetch(`/api/conversations/${activeId}`, { credentials: "include" }),
        fetch(`/api/conversations/${activeId}/messages`, { credentials: "include" }),
      ]);
      if (conversationRes.ok) {
        const data = await conversationRes.json();
        if (id === latestLoad.current) setCanSend(Boolean(data.conversation?.canSend));
      }
      if (!messagesRes.ok) return;
      const data = await messagesRes.json();
      const page: ClientMessage[] = (data.messages as DirectMessageWire[]).map(toClientMessage);
      // Only the newest request counts: an older answer that arrives late is a staler picture.
      if (id === latestLoad.current) {
        setHasMore(page.length >= 100);
        setLoaded(true);
        setMessages((prev) => mergeSnapshot(prev, page));
      }
    } catch (error) {
      console.error("Failed to fetch messages:", error);
    } finally {
      loading.current--;
      if (loading.current === 0) {
        const events = held.current;
        held.current = [];
        for (const event of events) setMessages((prev) => (activeId ? applyDirectMessageEvent(prev, event, activeId) : prev));
      }
    }
  }, [activeId]);

  // A block made or lifted while the conversation is open changes whether the person may write: ask the server again
  const blocksSeen = useRef(blocked);
  useEffect(() => {
    if (blocksSeen.current === blocked) return;
    blocksSeen.current = blocked;
    void loadMessages();
  }, [blocked, loadMessages]);

  // The stream: every (re)connect fetches what it missed, and each event updates the list and the open conversation
  useEffect(() => {
    return direct.subscribe((signal: DirectSignal) => {
      if (signal.type === "connected") {
        void loadList();
        void loadMessages();
        return;
      }
      const next = applyDirectListEvent(conversations, signal, viewer.id, seeing);
      if (next === null || signal.type === "dm.read" || signal.type === "dm.deleted") void loadList();
      else {
        setConversations(next);
        setNow(new Date());
      }

      if (!activeId) return;
      if (loading.current > 0) held.current.push(signal);
      else setMessages((prev) => applyDirectMessageEvent(prev, signal, activeId));
    });
  }, [direct, conversations, viewer.id, seeing, activeId, loadList, loadMessages]);

  // The first page. A page opened with the stream already connected has no `connected` signal coming.
  useEffect(() => {
    // The page is fetched from an external system and its state set after the await, never during the effect itself
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A message that arrives in the conversation on screen, at its newest message, is read as it arrives
  const isSeen = Boolean(activeId) && atBottom && visible;
  const { setSeeing } = direct;
  useEffect(() => {
    setSeeing(isSeen ? activeId : null);
    return () => setSeeing(null);
  }, [isSeen, activeId, setSeeing]);

  // The open conversation counts as read once its newest message has been in view, in a visible tab, for a moment
  const newestId = useMemo(() => messages.findLast((m) => m.status === "SENT")?.id ?? null, [messages]);
  const { refresh } = direct;
  useEffect(() => {
    if (!activeId || !loaded || !atBottom || !visible || !newestId) return;
    if (posted.current === newestId) return;

    const timer = setTimeout(() => {
      fetch(`/api/conversations/${activeId}/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ upTo: newestId }),
      })
        .then((res) => {
          if (!res.ok) return;
          posted.current = newestId;
          setConversations((prev) => prev.map((c) => (c.id === activeId ? { ...c, unread: 0 } : c)));
          refresh();
        })
        .catch(() => {
          // Posted again the next time something changes; a failed read changes nothing on the server.
        });
    }, READ_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [activeId, loaded, atBottom, visible, newestId, refresh]);

  const otherName = active?.other?.name ?? t.chat.deletedUser;
  const closePersonMenu = () => {
    setPersonMenu(null);
    personMenuButton.current?.focus();
  };
  const viewerMember = useMemo(() => ({ id: viewer.id, role: "GUEST" as const, user: viewer }), [viewer]);
  const chat = useMemo(
    () =>
      active
        ? {
            messagesPath: `/api/conversations/${active.id}/messages`,
            attachmentsPath: `/api/conversations/${active.id}/attachments`,
            toClient: toClientMessage,
            empty: { title: t.direct.chatEmptyTitle, text: t.direct.chatEmptyText(otherName) },
            hint: t.direct.hint,
            // A block the viewer made says so; a block the other person made reads like the loss of a shared server, so it
            // tells the viewer nothing
            blockedNote: !active.other
              ? t.direct.accountGone
              : blocked.has(active.other.id)
                ? t.safety.blockedByYou(otherName)
                : canSend
                  ? null
                  : t.direct.noSharedServer,
          }
        : null,
    [active, canSend, blocked, otherName, t],
  );

  // What the menu button on the chat's bar says about the drawer behind it: a dot when another conversation has something unread
  const unreadElsewhere = conversations.some((c) => c.id !== activeId && c.unread > 0);

  return (
    <>
      <Panel name="drawer">
        {rail}
        {/* A tap on a conversation closes the drawer at once; the navigation behind it follows */}
        <div
          className="channel-column direct-column"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("[data-conversation-link]")) panels.show("chat");
          }}
        >
          <div className="server-info-header">
            <div className="server-info-text">
              <p className="eyebrow">{t.direct.eyebrow}</p>
              <h1 className="server-info-title">{t.direct.title}</h1>
            </div>
          </div>
          <ConversationList conversations={conversations} activeId={activeId} viewer={{ id: viewer.id, name: viewer.name }} now={now} />
        </div>
      </Panel>

      <Panel name="chat">
        <div className="chat-main-area">
          {/* The bar over the messages: on a phone it holds the way to the drawer, with the list of conversations */}
          <div className={`chat-channel-bar${active ? "" : " is-bare"}`}>
            <button type="button" className="btn btn-ghost btn-icon chat-bar-button chat-bar-menu" aria-label={t.panels.openConversations} onClick={() => panels.show("drawer")}>
              <Icon name="menu" size={22} />
              {unreadElsewhere && <span className="unread-dot chat-bar-dot" aria-hidden="true" />}
            </button>
            {active && (
              <>
                <Avatar className="avatar avatar-xs bg-tertiary direct-bar-avatar" name={otherName} pictureId={active.other?.avatarId ?? null} />
                <h2 className="chat-channel-title">
                  <span className="chat-channel-name">{t.direct.conversationWith(otherName)}</span>
                </h2>
                {/* Block or report the person without a message of theirs to press it on; a deleted account has no one to */}
                {active.other && (
                  <button
                    ref={personMenuButton}
                    type="button"
                    className="btn btn-ghost btn-icon direct-bar-more"
                    onClick={() => setPersonMenu(personMenuMode ? null : { conversationId: active.id, mode: "menu" })}
                    title={t.safety.moreTitle(otherName)}
                    aria-label={t.safety.moreTitle(otherName)}
                    aria-expanded={personMenuMode !== null}
                  >
                    <Icon name="more" />
                  </button>
                )}
              </>
            )}
          </div>
          {active?.other && personMenuMode && (
            <div className="direct-safety">
              <SafetyChoices
                userId={active.other.id}
                name={otherName}
                mode={personMenuMode}
                onMode={(mode) => setPersonMenu({ conversationId: active.id, mode })}
                onClose={closePersonMenu}
              />
            </div>
          )}
          {active && chat ? (
            <ChatContainer
              key={active.id}
              serverId=""
              channelId={active.id}
              currentMember={viewerMember}
              isRestricted={false}
              messages={messages}
              setMessages={setMessages}
              loaded={loaded}
              hasMoreMessages={hasMore}
              setHasMoreMessages={setHasMore}
              reconnecting={direct.reconnecting}
              members={NO_MEMBERS}
              typingNames={NO_NAMES}
              onAtBottomChange={setAtBottom}
              direct={chat}
            />
          ) : (
            <div className="chat-state">
              <span className="state-icon">
                <Icon name="message" size={22} />
              </span>
              <h3 className="state-title">{t.direct.pickTitle}</h3>
              <p className="state-text">{t.direct.pickText}</p>
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
