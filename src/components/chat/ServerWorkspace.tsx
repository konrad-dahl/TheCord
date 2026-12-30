"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { MemberRole } from "@prisma/client";
import ChannelList from "./ChannelList";
import ChatContainer, { type ClientMessage } from "./ChatContainer";
import { SearchBox, SearchPanel, emptySearch, isSearchable, useSearchPanelId, type SearchHit, type SearchState } from "./MessageSearch";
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
import { ServerNotificationsProvider, useServerNotificationState } from "@/components/notifications/ServerNotifications";
import { applyLevel, resolveLevel, type ServerSettings } from "@/lib/notification-levels";
import type { SealedServer, SealedUnread } from "./sealed";
import LegacyChannelMessages from "./LegacyChannelMessages";
import { Panel, usePanels } from "./Panels";
import { applyChannelEvent, firstChannel, sortChannels } from "@/lib/realtime/channel";
import { applyVoiceEvent, emptyVoice, voiceFromList, type VoiceHeard, type VoiceState } from "@/lib/voice/state";
import { createVoiceTransport } from "@/lib/voice/transport";
import { useVoice } from "./useVoice";
import VoicePanel from "./VoicePanel";
import VoiceDock from "./VoiceDock";
import Link from "next/link";
import { applyRealtimeEvent, compareMessages, mergeSnapshot } from "@/lib/realtime/merge";
import { keepChannels, noteSwitch, readKept, type ChannelSnapshot } from "@/lib/kept-channels";
import { pathTo } from "@/site/routes";
import { messageAuthor } from "@/lib/message-author";
import { canPinMessages, withPinChange } from "@/lib/pins";
import ChannelPins from "./ChannelPins";

export interface ServerWorkspaceProps {
  serverId: string;
  /** The server's name and its actions, built by the page; they sit on top of the channel column. */
  header: ReactNode;
  /** The person's servers as a strip beside the channel column; shown on a phone, where the drawer holds both. */
  rail?: ReactNode;
  initialChannels: RealtimeChannel[];
  /** The channel the address names; null only for a server that has no channel at all. A tap on a channel shows it before the page has answered (see `pending`). */
  channelId: string | null;
  currentMember: {
    id: string;
    role: MemberRole;
    user: PublicUser;
  };
  isRestricted: boolean;
  /** The server's members when the page was made; the workspace keeps them current on every (re)connect. */
  initialMembers: PublicUser[];
  /** Each member's role by user id, for the list of guests a private channel can name; kept current like the members. */
  initialRoles?: Record<string, MemberRole>;
  /** What is unread in each channel when the page was made. */
  initialUnread: UnreadMap;
  /** The person's own notification settings for this server when the page was made; the menus change them. */
  initialNotifications?: ServerSettings;
  /** The mentions waiting in the person's other servers: they count in the tab's title with this server's own. */
  otherMentions: number;
  /** The time-out the person is under when the page was made (when it ends and why), or null. The stream and the post routes keep it current. */
  initialTimeout?: { until: string; reason: string } | null;
  /** The message a link (?m=<id>) names: the channel opens at it and marks it. Only the first value counts; see the effect below. */
  initialMessageId?: string | null;
  /** Voice is set up on this installation: the owner can make voice channels, and a person can join them. */
  voiceAvailable?: boolean;
  /**
   * The server's channels are end-to-end encrypted (the encryption switch is on): the messages, what is unread, the read marks and
   * the search come from the device through these functions and not from the message routes, and there are no pins. Absent, every
   * request below goes to the routes as it always did. Made by EncryptedServerWorkspace, which is the only part that holds keys.
   */
  sealed?: SealedServer;
  /** The owner switched the server to end-to-end encryption: its earlier messages are read-only. */
  legacyFrozen?: boolean;
}

/** What a (re)connect fetches: the server's channels, its members, what is unread and the recent messages of the channel on show. */
interface Page {
  /** Null for a page that was asked only for a channel's messages (a switch of channel): the list the workspace has stays. */
  channels: RealtimeChannel[] | null;
  messages: ClientMessage[];
  /** Set when the messages are the window around a message (a search hit) and not the newest page. */
  window: { hasOlder: boolean; hasNewer: boolean } | null;
  /** Null when the members could not be fetched: the list the workspace has stays. */
  members: PublicUser[] | null;
  /** Their roles by user id; null with the members. */
  roles: Record<string, MemberRole> | null;
  /** Null when the unread state could not be fetched: the picture the workspace has stays. */
  unread: UnreadMap | null;
  /** The channel's pinned messages; null when they could not be fetched: the list the workspace has stays. */
  pins: ClientMessage[] | null;
  /** The channel the messages are of and the person's read marker for it when they were fetched (a newest page only). */
  channelId: string | null;
  readAt: string | null;
  /** Null when voice could not be fetched: the picture the workspace has stays. */
  voice: VoiceState | null;
  /** Set for an encrypted server: what the device holds for the channel on show, and whether it holds older messages. */
  sealedPage: { hasOlder: boolean; unread: Record<string, SealedUnread> } | null;
}

/** The device's counts as the picture of unread the lists draw, after the person's notification level for each channel. */
function unreadFromDevice(raw: Record<string, SealedUnread>, settings: ServerSettings): UnreadMap {
  return Object.fromEntries(Object.entries(raw).map(([id, counts]) => [id, applyLevel(resolveLevel(settings, id).level, { unread: counts.count, mentions: counts.mentions, replies: counts.replies })]));
}

/**
 * What the device read replaces what the list held, but a message still being sent, failed, or newer than anything the read saw
 * (its own send landing meanwhile) stays. So does a waiting one of this channel that the read began too early to hold.
 */
function mergeSealed(prev: ClientMessage[], page: ClientMessage[]): ClientMessage[] {
  const newest = Math.max(0, ...page.map((m) => m.sequence));
  const ids = new Set(page.map((m) => m.id));
  const local = prev.filter((m) => m.status === "PENDING" || m.status === "FAILED" || (m.status === "WAITING" && !ids.has(m.id) && page.every((p) => p.channelId === m.channelId)));
  const ahead = prev.filter((m) => m.status === "SENT" && m.sequence > newest && !ids.has(m.id));
  const localClientIds = new Set(local.map((m) => m.clientId));
  return [...local, ...ahead, ...page.filter((m) => !localClientIds.has(m.clientId)).map((m) => (m.status === "WAITING" ? m : { ...m, status: "SENT" as const }))].sort(compareMessages);
}

/** How long the last channel's messages stay in place while the next channel's page is fetched. */
const STALE_HOLD_MS = 700;

/** How many channels are kept for the next visit. */
const SNAPSHOT_CHANNELS = 6;

/** The notification settings of a person who never chose any: every channel follows all messages. */
const NO_SETTINGS: ServerSettings = { server: null, channels: {} };

/** The key that focuses the search box when no field has the focus (written as an escape so it is no page address to the path check). */
const SLASH_KEY = "\u002f";

/** How long the newest message has to stay in view before the read is posted. A run of messages posts once. */
const READ_DEBOUNCE_MS = 400;

/**
 * The channel column and the chat beside it, on one live connection. The stream is one per server (GET
 * /api/servers/[id]/stream), so every channel's events arrive here: the list of channels takes all of them, and the
 * messages of the channel on show take the message events that carry its channelId. The server page for another
 * channel's address mounts a new workspace, so the old one hands the channels it kept to the new one (see
 * `kept-channels.ts`) and the messages never start from nothing. A channel that disappears under the viewer moves them to the first one left. Alt + Up and
 * Alt + Down open the channel above and below.
 *
 * On a phone the channel column (with the rail beside it) is a drawer on the left of the chat; see Panels.tsx. Opening
 * a channel or a search hit slides the chat back into place.
 */
export default function ServerWorkspace({
  serverId,
  header,
  rail,
  initialChannels,
  channelId: addressChannelId,
  currentMember,
  isRestricted,
  initialMembers,
  initialRoles = {},
  initialUnread,
  initialNotifications = NO_SETTINGS,
  otherMentions,
  initialTimeout = null,
  initialMessageId = null,
  voiceAvailable = false,
  sealed,
  legacyFrozen = false,
}: ServerWorkspaceProps) {
  const router = useRouter();
  const { lang, t } = useI18n();
  const panels = usePanels();

  // A tap on a channel shows it at once: the page for its address is made by the server and takes a moment, and the channel's
  // messages are fetched in the meantime. `pending` is that channel until the address catches up (or the page for another address
  // arrives); the address stays the truth for everything else.
  const [pending, setPending] = useState<string | null>(null);
  const [seenAddress, setSeenAddress] = useState(addressChannelId);
  if (seenAddress !== addressChannelId) {
    setSeenAddress(addressChannelId);
    if (pending !== null) setPending(null);
  }
  const channelId = pending ?? addressChannelId;
  useEffect(() => {
    if (pending === null) return;
    // A navigation that never arrived must not leave the workspace on a channel the address does not name
    const timer = setTimeout(() => setPending(null), 8_000);
    return () => clearTimeout(timer);
  }, [pending]);

  // The device's side of an encrypted server, and the notification settings its counts are read through, between two renders
  const sealedRef = useRef(sealed);
  const settingsRef = useRef(initialNotifications);
  useEffect(() => {
    sealedRef.current = sealed;
  });
  // The list as the server and the stream send it; after the switch a sealed channel's `name` in it is the row's id, which is never drawn
  const [listed, setChannels] = useState(initialChannels);
  // The sealed channels' names as this device opened them, by id (null: it cannot open it yet), and a count of what asks it to open them again
  const [opened, setOpened] = useState<Record<string, string | null>>({});
  const [namesTick, setNamesTick] = useState(0);
  // What is drawn: a sealed channel carries its opened name, or a neutral placeholder, and never the row's own id
  const channels = useMemo(
    () => (listed.some((c) => c.nameSealed) ? listed.map((c) => (c.nameSealed ? { ...c, name: opened[c.id] ?? t.sealedChannels.channelNameLocked } : c)) : listed),
    [listed, opened, t.sealedChannels.channelNameLocked],
  );
  // The newest list, readable by the stream's handlers and the key handler between two renders.
  const channelsRef = useRef(initialChannels);
  // What the workspace before this one kept (an encrypted server's messages never leave its own component, and a message a link names
  // opens through its page). A channel seen a moment ago with nothing unread in it starts as it was, one with something unread starts
  // with its own kept messages held (see `heldOwn`), and any other starts with the messages the last workspace had in view.
  const [start] = useState(() => {
    const none = { messages: [] as ClientMessage[], pins: [] as ClientMessage[], hasMore: true, loaded: false, heldOwn: null as string | null, staleFrom: null as string | null, snapshots: {} as Record<string, ChannelSnapshot>, opened: null as { channelId: string; readAt: string } | null };
    const handed = sealed || initialMessageId ? null : readKept(currentMember.user.id, serverId);
    if (!handed) return none;
    const snapshot = addressChannelId ? handed.snapshots[addressChannelId] : undefined;
    const base = { ...none, snapshots: handed.snapshots };
    if (snapshot) {
      // The page of the channel the person tapped had already arrived in the workspace before: its read marker is here too, so it stands
      const arrived = handed.opened?.channelId === addressChannelId;
      const clean = arrived || !initialUnread[addressChannelId!]?.unread;
      return { ...base, messages: snapshot.messages, pins: snapshot.pins, hasMore: snapshot.hasMore, loaded: clean, heldOwn: clean ? null : addressChannelId, opened: arrived ? handed.opened : null };
    }
    if (handed.shown && handed.shown.channelId !== addressChannelId) return { ...base, messages: handed.shown.messages, staleFrom: handed.shown.channelId };
    return base;
  });
  const [messages, setMessages] = useState<ClientMessage[]>(start.messages);
  // The open channel's pinned messages, kept by the page fetch and the stream's pin events
  const [pins, setPins] = useState<ClientMessage[]>(start.pins);
  const [loaded, setLoaded] = useState(start.loaded);
  const [hasMoreMessages, setHasMoreMessages] = useState(start.hasMore);
  const [members, setMembers] = useState(initialMembers);
  const [roles, setRoles] = useState(initialRoles);
  // A hand-over changes two roles and the page asks again: the roles it sends win over the ones held here. They are
  // compared by value, since the page builds a new object on every render.
  const rolesSent = JSON.stringify(initialRoles);
  const [rolesSeen, setRolesSeen] = useState(rolesSent);
  if (rolesSeen !== rolesSent) {
    setRolesSeen(rolesSent);
    setRoles(initialRoles);
  }
  const [unread, setUnread] = useState(initialUnread);
  // How far the person had read the open channel when it was opened, for the New divider
  const [openedAt, setOpenedAt] = useState<{ channelId: string; readAt: string } | null>(start.opened);
  // Who is in which voice channel, and who this device hears speaking; the fetched list replaces it on every (re)connect, the stream's events change it
  const [voice, setVoice] = useState<VoiceState>(emptyVoice);
  // A time-out the person is under: the composer says so while it holds. It ends by itself at its time (one timer set for
  // that instant, not a check that repeats), or earlier when a moderator lifts it (member.timedout with no end).
  const [timedOut, setTimedOut] = useState(initialTimeout);
  useEffect(() => {
    if (!timedOut) return;
    const timer = setTimeout(() => setTimedOut(null), Math.max(0, Date.parse(timedOut.until) - Date.now()));
    return () => clearTimeout(timer);
  }, [timedOut]);
  // Who is typing in which channel, with when each signal runs out. Nothing about it is stored.
  const [typing, setTyping] = useState<TypingMap>({});
  const applyPresence = useApplyPresence();
  // Whether the open channel is scrolled to its newest message, and whether the tab is visible: only then is it read
  const [atBottom, setAtBottom] = useState(initialMessageId === null || channelId === null);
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

  // Search: what is typed and chosen, and the box the shortcuts focus
  const [search, setSearch] = useState<SearchState>(emptySearch);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchPanelId = useSearchPanelId();
  // A search hit being shown in its place. The ref is what the next page fetch reads (it is set in the same step that
  // asks for the fetch); the state is what the chat opens at. `hasNewer` means the list holds a window with newer
  // messages beyond it, so live messages are not added to it until the viewer jumps back to the latest.
  // A link to a message (?m=<id>) opens the same way: the window around the message, scrolled to and marked
  const linked = initialMessageId !== null && channelId !== null ? { messageId: initialMessageId, channelId } : null;
  const aroundRef = useRef<{ messageId: string; channelId: string } | null>(linked);
  const [anchor, setAnchor] = useState<{ id: string; channelId: string; n: number } | null>(
    linked ? { id: linked.messageId, channelId: linked.channelId, n: 1 } : null,
  );
  const [hasNewer, setHasNewer] = useState(false);
  // A new epoch starts the chat afresh, so it opens at the message (or at the newest one again)
  const [epoch, setEpoch] = useState(0);

  // Another channel on show. A channel seen a moment ago comes back as it was, and is fetched again behind it; one with something unread
  // comes back with its kept messages dimmed (see `stale`) until its page brings the person's read marker; a channel not seen yet keeps
  // the last one's messages in place, dimmed too, until its own first page arrives, so the chat is never blank.
  const [shownChannelId, setShownChannelId] = useState(channelId);
  const [snapshots, setSnapshots] = useState<Record<string, ChannelSnapshot>>(start.snapshots);
  const [staleFrom, setStaleFrom] = useState<string | null>(start.staleFrom);
  // The channel whose kept messages are on show, dimmed, while its page is on the way
  const [heldOwn, setHeldOwn] = useState<string | null>(start.heldOwn);
  if (shownChannelId !== channelId) {
    setShownChannelId(channelId);
    let kept = snapshots;
    if (shownChannelId && loaded) {
      const own = messages.filter((m) => m.channelId === shownChannelId && m.status === "SENT");
      // The newest few channels are kept; the oldest goes first
      kept = { ...snapshots, [shownChannelId]: { messages: own, pins, hasMore: hasMoreMessages } };
      const ids = Object.keys(kept);
      while (ids.length > SNAPSHOT_CHANNELS) delete kept[ids.shift()!];
      setSnapshots(kept);
    }
    // A channel with something unread opens through its page (the New divider and the landing need the person's read marker), and so does a
    // search hit or a link: the window around the message is what it opens at. Its kept messages are shown meanwhile, not counted as
    // loaded, so nothing is read from them and the list lands where the page says once it is here.
    const snapshot = channelId && anchor?.channelId !== channelId ? kept[channelId] : undefined;
    const cached = snapshot && channelId && !unread[channelId]?.unread ? snapshot : undefined;
    if (cached) {
      setMessages(cached.messages);
      setPins(cached.pins);
      setHasMoreMessages(cached.hasMore);
      setLoaded(true);
      setStaleFrom(null);
      setHeldOwn(null);
    } else if (snapshot) {
      setMessages(snapshot.messages);
      setPins(snapshot.pins);
      setHasMoreMessages(snapshot.hasMore);
      setLoaded(false);
      setStaleFrom(null);
      setHeldOwn(channelId);
    } else {
      setPins([]);
      setHasMoreMessages(true);
      setLoaded(false);
      setStaleFrom(shownChannelId);
      setHeldOwn(null);
    }
    setAtBottom(true);
    if (anchor && anchor.channelId !== channelId) {
      setAnchor(null);
      setHasNewer(false);
    }
  }

  const channelPath = (id: string) => pathTo(lang, "channel", { id: serverId, channelId: id });
  /** Show another channel now, with the page for its address on the way. */
  const userId = currentMember.user.id;
  const showNow = useCallback(
    (id: string) => {
      noteSwitch(userId, serverId, id);
      setPending(id);
    },
    [userId, serverId],
  );
  /** Open another channel: shown now, and its address follows. */
  const goToChannel = (id: string) => {
    showNow(id);
    router.push(channelPath(id));
  };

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
      const first = firstChannel(next);
      router.replace(first ? channelPath(first.id) : pathTo(lang, "server", { id: serverId }));
    } else if (!channelId && next[0]) {
      router.replace(channelPath(firstChannel(next)!.id));
    }
  };

  const loadPage = async (scope?: "channel"): Promise<Page> => {
    // The members and the unread state improve the page and are not what it is made of: a failure leaves what there is
    const optional = (path: string) =>
      fetch(path, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);

    // A search hit is open: the window around it. A hit that was deleted since answers 404, and the newest page is shown.
    if (aroundRef.current && aroundRef.current.channelId !== channelId) aroundRef.current = null;
    // A voice channel holds no messages: there is nothing to fetch for it
    const showsVoice = channelsRef.current.find((c) => c.id === channelId)?.kind === "VOICE";
    // An encrypted server's messages, what is unread and the pins are not on the server in any form it can read: the device has them
    const encrypted = sealedRef.current !== undefined;
    const messagesPath = channelId && !showsVoice && !encrypted ? `/api/servers/${serverId}/channels/${channelId}/messages` : null;
    const fetchMessages = async () => {
      if (!messagesPath) return { res: null, windowed: false };
      if (aroundRef.current) {
        const res = await fetch(`${messagesPath}?around=${encodeURIComponent(aroundRef.current.messageId)}`, { credentials: "include" });
        if (res.status !== 404) return { res, windowed: true };
        aroundRef.current = null;
      }
      return { res: await fetch(messagesPath, { credentials: "include" }), windowed: false };
    };

    // Opening another channel needs that channel's messages and pins; the members, the list of channels, what is unread and who is in
    // voice are the connection's own and are already held, so they are not fetched again for every tap on the list
    const channelOnly = scope === "channel" && !encrypted;
    const [channelsRes, fetched, membersData, unreadData, pinsData, voiceData] = await Promise.all([
      channelOnly ? null : fetch(`/api/servers/${serverId}/channels`, { credentials: "include" }),
      fetchMessages(),
      channelOnly ? null : optional(`/api/servers/${serverId}/members`),
      encrypted || channelOnly ? null : optional(`/api/servers/${serverId}/unread`),
      channelId && !encrypted ? optional(`/api/servers/${serverId}/channels/${channelId}/pins`) : null,
      channelOnly ? null : optional(`/api/servers/${serverId}/voice`),
    ]);

    const { res: messagesRes, windowed } = fetched;
    if (channelsRes && !channelsRes.ok) throw new Error("Failed to fetch channels");
    // A channel deleted while this loads answers 404: the list has no such channel either, and moves the viewer on.
    if (messagesRes && !messagesRes.ok && messagesRes.status !== 404) throw new Error("Failed to fetch messages");

    const channelsData = channelsRes ? await channelsRes.json() : null;
    const messagesData = messagesRes?.ok ? await messagesRes.json() : null;
    // The device reads the channel (all of it when a message is asked for: it holds what it has opened) once it can; until then the gate is shown
    const device = sealedRef.current;
    let sealedPage: Page["sealedPage"] = null;
    let sealedMessages: ClientMessage[] = [];
    if (device && !device.gate) {
      const around = aroundRef.current && aroundRef.current.channelId === channelId ? aroundRef.current.messageId : null;
      const read = channelId && !showsVoice ? await device.page(channelId, around).catch(() => null) : null;
      if (read) sealedMessages = read.messages;
      sealedPage = { hasOlder: read?.hasOlder ?? false, unread: await device.unread().catch(() => ({})) };
    }
    return {
      channels: channelsData ? channelsData.channels || [] : null,
      messages: sealedPage ? sealedMessages : messagesData?.messages || [],
      pins: Array.isArray(pinsData?.pins) ? pinsData.pins : null,
      channelId,
      readAt: !windowed && typeof messagesData?.readAt === "string" ? messagesData.readAt : null,
      window: windowed && messagesData ? { hasOlder: Boolean(messagesData.hasOlder), hasNewer: Boolean(messagesData.hasNewer) } : null,
      members: membersData?.members ? membersData.members.map((m: { user: PublicUser }) => m.user) : null,
      roles: membersData?.members
        ? Object.fromEntries(membersData.members.map((m: { user: PublicUser; role: MemberRole }) => [m.user.id, m.role]))
        : null,
      // Only the answer's own shape is taken: a map of channel ids
      unread: unreadData?.channels && typeof unreadData.channels === "object" && !Array.isArray(unreadData.channels) ? unreadData.channels : null,
      voice: Array.isArray(voiceData?.participants) ? voiceFromList(voiceData.participants) : null,
      sealedPage,
    };
  };

  /** Ask the server what is unread: its answer is the truth, and the picture takes it whole. */
  const refreshUnread = async () => {
    const device = sealedRef.current;
    if (device) {
      // What is unread is counted on the device from the messages it has opened
      if (device.gate) return;
      try {
        setUnread(unreadFromDevice(await device.unread(), settingsRef.current));
      } catch {
        // The next read of the group counts again.
      }
      return;
    }
    try {
      const res = await fetch(`/api/servers/${serverId}/unread`, { credentials: "include" });
      if (res.ok) setUnread((await res.json()).channels);
    } catch {
      // The next (re)connect fetches it again.
    }
  };

  // The person's notification settings for this server, kept on the server: a change asks for what is unread again, since
  // the level decides what counts, and one made on another device arrives on the person's own stream
  const notifications = useServerNotificationState(serverId, initialNotifications, () => void refreshUnread());
  useEffect(() => {
    settingsRef.current = notifications.settings;
  });

  // The page replaces the list (see mergeSnapshot), so "load older" starts over from it.
  const applyPage = (page: Page) => {
    if (page.channels) updateChannels(sortChannels(page.channels));
    setHasMoreMessages(page.sealedPage ? page.sealedPage.hasOlder : page.window ? page.window.hasOlder : page.messages.length >= 100);
    setHasNewer(page.window?.hasNewer ?? false);
    // A message asked for by a search hit or a link is scrolled to and marked; the device holds all of the channel, so the list is not a window
    if (!page.window && !(page.sealedPage && aroundRef.current)) setAnchor(null);
    setLoaded(true);
    setMessages((prev) => (page.sealedPage ? mergeSealed(prev, page.messages) : mergeSnapshot(prev, page.messages)));
    if (page.sealedPage) setUnread(unreadFromDevice(page.sealedPage.unread, settingsRef.current));
    if (page.pins && page.channelId === channelId) setPins(page.pins);
    if (page.members) setMembers(page.members);
    if (page.roles) setRoles(page.roles);
    if (page.unread) setUnread(page.unread);
    // The marker of the first page a channel is opened with stays for as long as it is open: a later page (a reconnect)
    // holds a marker that has moved on, and the divider must not
    const pageChannel = page.channelId;
    if (pageChannel && page.readAt) {
      setOpenedAt((prev) => (prev?.channelId === pageChannel ? prev : { channelId: pageChannel, readAt: page.readAt as string }));
    }
    // The list is the truth about who is in a room; whoever was marked as speaking and is still in it stays marked
    if (page.voice) setVoice((prev) => voiceFromList(Object.values(page.voice!.participants), prev));
  };

  // The names of a server that was switched: opened on the device when it can read, and again when it takes in something new (a name key
  // from an admin arrives as a message of the group), so a channel that showed the placeholder shows its name once the key is here.
  const gateReady = sealed ? sealed.gate === null : false;
  useEffect(() => {
    if (!gateReady) return;
    return sealedRef.current?.subscribe(() => setNamesTick((n) => n + 1));
  }, [gateReady]);
  useEffect(() => {
    const device = sealedRef.current?.names;
    if (!device || !gateReady || !listed.some((c) => c.nameSealed)) return;
    let live = true;
    device
      .channels(listed)
      .then((names) => {
        if (!live) return;
        setOpened((prev) => {
          const keys = Object.keys(names);
          return keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === names[k]) ? prev : names;
        });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [listed, gateReady, namesTick]);

  // The device shows an author by the name and role the page holds for them
  useEffect(() => {
    sealedRef.current?.sync({ members, roles, channels: channels.map((c) => ({ id: c.id, name: c.name, isPrivate: c.isPrivate })) });
  }, [members, roles, channels]);

  // The person's own voice connection lives here, above the channel on show, so they can read another channel while they talk
  const voiceUserId = currentMember.user.id;
  const dispatchVoice = useCallback((event: WireEvent | VoiceHeard) => setVoice((prev) => applyVoiceEvent(prev, event)), []);
  const voiceConnection = useVoice({
    serverId,
    userId: voiceUserId,
    self: voice.participants[voiceUserId],
    createTransport: createVoiceTransport,
    dispatch: dispatchVoice,
    encryption: sealed?.voice ?? null,
  });
  const { onServerEvent: onVoiceServerEvent } = voiceConnection;

  const applyEvent = (event: WireEvent) => {
    // An encrypted server's messages come from the device and from nowhere else: a readable one, an edit or a reaction on this stream is
    // nobody's word but the server's, so it is neither drawn nor counted
    if (sealed && (event.type.startsWith("message.") || event.type.startsWith("reaction."))) return;
    // What is unread follows the same events as the lists do
    if (event.type === "message.created") {
      if (!counted.current.has(event.message.id)) {
        counted.current.add(event.message.id);
        const viewing = {
          userId: currentMember.user.id,
          settings: notifications.settings,
          isSeen: (id: string) => seen.current.channelId === id && seen.current.atBottom && seen.current.visible,
        };
        setUnread((prev) => applyUnreadEvent(prev, event, viewing));
      }
    } else if (event.type === "channel.deleted") {
      setUnread((prev) => applyUnreadEvent(prev, event, { userId: currentMember.user.id, isSeen: () => false }));
    } else if (event.type === "message.deleted" && messageAuthor(event.message)?.id !== currentMember.user.id) {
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
      case "voice.joined":
      case "voice.updated":
        setVoice((prev) => applyVoiceEvent(prev, event));
        return;
      case "voice.left":
      case "voice.moved":
        // A move is for this person alone: their connection goes to the room they were moved to. A "left" that is theirs ends it.
        setVoice((prev) => applyVoiceEvent(prev, event));
        onVoiceServerEvent(event);
        return;
      case "channel.read":
        // Read on another device (or this one): the answer says what is still unread behind it
        void refreshUnread();
        return;
      case "channel.created":
      case "channel.updated":
        updateChannels(applyChannelEvent(channelsRef.current, event));
        return;
      case "channel.deleted":
        updateChannels(applyChannelEvent(channelsRef.current, event));
        setVoice((prev) => applyVoiceEvent(prev, event));
        onVoiceServerEvent(event);
        return;
      case "server.updated":
        // The name sits in the page's header: ask the page again
        router.refresh();
        return;
      case "member.removed":
        setVoice((prev) => applyVoiceEvent(prev, event));
        setMembers((prev) => prev.filter((m) => m.id !== event.userId));
        setMessages((prev) => applyRealtimeEvent(prev, event));
        // Removed or banned: the stream is over, and the page asks again, so the person reads what happened and why
        if (event.userId === currentMember.user.id) router.refresh();
        return;
      case "member.updated":
        // The role sits in the member list and in the person's own controls, which the page builds: ask it again
        setRoles((prev) => ({ ...prev, [event.userId]: event.role }));
        router.refresh();
        return;
      case "member.timedout":
        if (event.userId === currentMember.user.id) {
          setTimedOut(event.until ? { until: event.until, reason: event.reason ?? "" } : null);
        }
        return;
      case "message.pinned":
      case "message.unpinned":
        // The channel's list of pins and the message's own mark; a pin in another channel is that channel's
        if (event.message.channelId !== channelId) return;
        setPins((prev) => withPinChange(prev, event.message as ClientMessage));
        setMessages((prev) => applyRealtimeEvent(prev, event));
        return;
      case "reaction.added":
      case "reaction.removed":
        if (event.channelId !== channelId) return;
        setMessages((prev) => applyRealtimeEvent(prev, event));
        return;
      default:
        // Someone's message ends their typing at once, in whichever channel it is
        if (event.type === "message.created") {
          const sender = messageAuthor(event.message);
          const sentIn = event.message.channelId;
          if (sender) setTyping((prev) => clearTyping(prev, sentIn, sender.id));
        }
        // The stream carries every channel's messages; this chat shows one.
        if (event.message.channelId !== channelId) return;
        // An edit shows in the list of pins too, and a deleted message leaves it
        if (event.type === "message.updated") setPins((prev) => (prev.some((p) => p.id === event.message.id) ? prev.map((p) => (p.id === event.message.id ? (event.message as ClientMessage) : p)) : prev));
        if (event.type === "message.deleted") setPins((prev) => (prev.some((p) => p.id === event.message.id) ? prev.filter((p) => p.id !== event.message.id) : prev));
        // A window around an older message has a gap to the newest; the message would sit on the far side of it
        if (event.type === "message.created" && hasNewer) return;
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

  const { reconnecting, reload } = useMessageStream<Page, "channel">({
    serverId,
    userId: currentMember.user.id,
    loadPage,
    onPage: applyPage,
    onEvent: applyEvent,
    tab: tabId,
    onConnected: reportVisibility,
  });

  // An encrypted server: when the device took in something new (the live stream's content-free event, read by the part that holds the
  // keys), or became able to read at all, the open channel and what is unread are read from it again. Nothing polls.
  const gateOpen = sealed ? sealed.gate === null : false;
  const [openedGate, setOpenedGate] = useState(gateOpen);
  if (openedGate !== gateOpen) {
    setOpenedGate(gateOpen);
    if (!gateOpen) setLoaded(false);
  }
  const refreshSealed = useCallback(async () => {
    const device = sealedRef.current;
    if (!device || device.gate) return;
    const showing = channelsRef.current.find((c) => c.id === channelId);
    try {
      if (channelId && showing && showing.kind !== "VOICE") {
        const read = await device.page(channelId, aroundRef.current && aroundRef.current.channelId === channelId ? aroundRef.current.messageId : null);
        // The counts are read before anything is drawn: a channel shown with its messages but not yet its counts looks read when it is not
        const counts = await device.unread();
        setMessages((prev) => mergeSealed(prev, read.messages));
        setHasMoreMessages(read.hasOlder);
        setLoaded(true);
        setUnread(unreadFromDevice(counts, settingsRef.current));
        return;
      }
      setUnread(unreadFromDevice(await device.unread(), settingsRef.current));
    } catch {
      // The next event reads again.
    }
  }, [channelId]);
  useEffect(() => {
    if (!sealed || !gateOpen) return;
    void refreshSealed();
    return sealed.subscribe(() => void refreshSealed());
    // The subscription belongs to the device's side and to the channel on show, not to each render of the object
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateOpen, refreshSealed]);

  // The connection stays when the viewer opens another channel; the new channel's page is fetched over it.
  const fetchedFor = useRef(channelId);
  useEffect(() => {
    if (fetchedFor.current === channelId) return;
    fetchedFor.current = channelId;
    setOpenedAt(null);
    reload("channel");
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
      if (next) {
        showNow(next.id);
        router.push(pathTo(lang, "channel", { id: serverId, channelId: next.id }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [channelId, lang, router, serverId, showNow]);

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
  const newest = useMemo(
    () => messages.findLast((m) => m.channelId === channelId && m.status === "SENT") ?? null,
    [messages, channelId],
  );
  const newestId = newest?.id ?? null;
  const newestSeq = newest?.sequence ?? 0;
  useEffect(() => {
    if (!channelId || !loaded || !atBottom || !visible || !newestId || hasNewer) return;
    if (posted.current.get(channelId) === newestId) return;

    const device = sealedRef.current;
    if (device) {
      if (device.gate) return;
      // The mark is the group's number of the newest message the device has opened, sent to the person's own devices as a signed message
      let timer: ReturnType<typeof setTimeout> | null = null;
      const send = () => {
        if (timer === null) return;
        clearTimeout(timer);
        timer = null;
        device.markRead(channelId, newestSeq).then(
          () => {
            posted.current.set(channelId, newestId);
            setUnread((prev) => clearChannel(prev, channelId));
          },
          () => {
            // Sent again the next time something changes; a marker that did not go changes nothing for anyone else.
          },
        );
      };
      timer = setTimeout(send, READ_DEBOUNCE_MS);
      // A page that is being left does not wait out the moment: the mark goes to the device now, which keeps it before the next page asks
      const onHide = () => {
        if (document.visibilityState === "hidden") send();
      };
      window.addEventListener("pagehide", send);
      document.addEventListener("visibilitychange", onHide);
      return () => {
        if (timer !== null) clearTimeout(timer);
        window.removeEventListener("pagehide", send);
        document.removeEventListener("visibilitychange", onHide);
      };
    }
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
  }, [serverId, channelId, loaded, atBottom, visible, newestId, newestSeq, hasNewer, gateOpen]);

  // The tab's title carries the mentions waiting in every server: (3) TheCord
  useMentionTitle(totalMentions(unread) + otherMentions, [channelId]);

  // Another channel opened, from the drawer, a search hit or a channel just made: the drawer gives way to the chat.
  const openedChannel = useRef(channelId);
  const { show } = panels;
  useEffect(() => {
    if (openedChannel.current === channelId) return;
    openedChannel.current = channelId;
    show("chat");
  }, [channelId, show]);

  // On a phone the search box is in the drawer, and a panel that is out of view cannot take the focus: the shortcut
  // slides the drawer in and the focus follows once it is there.
  const panelsRef = useRef(panels);
  useEffect(() => {
    panelsRef.current = panels;
  });
  const focusSearchOnceShown = useRef(false);
  const focusSearch = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  };
  useEffect(() => {
    if (panels.view !== "drawer" || !focusSearchOnceShown.current) return;
    focusSearchOnceShown.current = false;
    focusSearch();
  }, [panels.view]);

  // Ctrl + K and / move to the search box. A / typed into a field is a character, so it is left alone there.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
      const ctrlK = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
      const slash = event.key === SLASH_KEY && !event.ctrlKey && !event.metaKey && !event.altKey && !typing;
      if (!ctrlK && !slash) return;
      event.preventDefault();
      const { phone, view, show: showPanel } = panelsRef.current;
      if (phone && view !== "drawer") {
        focusSearchOnceShown.current = true;
        showPanel("drawer");
        return;
      }
      focusSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** Open a search hit: its channel, scrolled to the message and highlighted. The window around it is fetched when the list does not hold it. */
  /** A channel found by its name: the results close and the channel opens. */
  const openChannel = (target: string) => {
    setSearch((prev) => ({ ...prev, open: false }));
    panels.show("chat");
    if (target !== channelId) goToChannel(target);
  };

  const openHit = (hit: SearchHit) => {
    setSearch((prev) => ({ ...prev, open: false }));
    openMessage(hit.message.id, hit.channel.id);
  };

  /** Open a message in its channel: a search hit, a pin, or the one a link names. */
  const openMessage = (id: string, target: string) => {
    setAnchor((prev) => ({ id, channelId: target, n: (prev?.n ?? 0) + 1 }));
    panels.show("chat");
    if (target === channelId && loaded && messages.some((m) => m.id === id)) return;

    aroundRef.current = { messageId: id, channelId: target };
    setAtBottom(false);
    if (target === channelId) {
      setEpoch((n) => n + 1);
      setMessages([]);
      setLoaded(false);
      setHasMoreMessages(true);
      reload();
    } else {
      goToChannel(target);
    }
  };

  // A link opened while this page is already on show (an address typed or followed within the app) opens the message
  // the same way. The first value is what the workspace opened with, so it is not opened twice.
  const handledLink = useRef(initialMessageId);
  const openLinked = useRef(openMessage);
  useEffect(() => {
    openLinked.current = openMessage;
  });
  useEffect(() => {
    if (!initialMessageId) {
      handledLink.current = null;
      return;
    }
    if (initialMessageId === handledLink.current || !channelId) return;
    handledLink.current = initialMessageId;
    openLinked.current(initialMessageId, channelId);
  }, [initialMessageId, channelId]);

  /** Leave the window around an older message for the newest messages of the channel. */
  const jumpToLatest = () => {
    aroundRef.current = null;
    setAnchor(null);
    setHasNewer(false);
    setAtBottom(true);
    setEpoch((n) => n + 1);
    setMessages([]);
    setLoaded(false);
    setHasMoreMessages(true);
    reload();
  };

  const active = channels.find((c) => c.id === channelId);
  // The voice channel the person is in (or is joining), whatever channel they are looking at
  const voiceRoom = voiceConnection.channelId ? (channels.find((c) => c.id === voiceConnection.channelId) ?? null) : null;
  // Whatever order things arrive in, the chat is handed only the messages that carry its channel's id. A channel that has none yet shows the
  // previous channel's, held in place until its first page arrives, and a channel seen before shows its own kept ones (the list dims them
  // and ignores the pointer).
  const ownMessages = useMemo(() => messages.filter((m) => m.channelId === channelId), [messages, channelId]);
  const showingStale = !loaded && (heldOwn === channelId ? ownMessages.length > 0 : ownMessages.length === 0 && staleFrom !== null && staleFrom !== channelId);
  const shownMessages = useMemo(
    () => (showingStale && heldOwn !== channelId ? messages.filter((m) => m.channelId === staleFrom) : ownMessages),
    [showingStale, heldOwn, channelId, messages, staleFrom, ownMessages],
  );
  // What this workspace holds is kept outside it after every change: the address of another channel renders a new workspace before this one
  // is taken down, so the new one reads what was kept by then (the channels shown before, this one once its page has come, and the
  // messages in view). An encrypted server keeps nothing outside its component.
  useEffect(() => {
    if (sealed) return;
    const sent = (list: ClientMessage[]) => list.filter((m) => m.status === "SENT");
    const kept = { ...snapshots };
    if (loaded && channelId && !hasNewer) {
      delete kept[channelId];
      kept[channelId] = { messages: sent(ownMessages), pins, hasMore: hasMoreMessages };
    }
    const ids = Object.keys(kept);
    while (ids.length > SNAPSHOT_CHANNELS) delete kept[ids.shift()!];
    const inView = showingStale && heldOwn !== channelId ? staleFrom : channelId;
    const shown = inView && shownMessages.length > 0 ? { channelId: inView, messages: sent(shownMessages) } : null;
    keepChannels(currentMember.user.id, serverId, { snapshots: kept, shown, opened: loaded && openedAt?.channelId === channelId ? openedAt : null });
  }, [sealed, openedAt, snapshots, loaded, channelId, hasNewer, ownMessages, pins, hasMoreMessages, showingStale, heldOwn, staleFrom, shownMessages, currentMember.user.id, serverId]);
  // A page that is slow to come is no longer a moment: after that the placeholder rows stand in for the old messages
  useEffect(() => {
    if (!showingStale) return;
    const timer = setTimeout(() => setStaleFrom(null), STALE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [showingStale]);
  const isOwner = currentMember.role === "OWNER";
  // The names a mention token reads as in the list of pins
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  // The names in the line under the composer: whoever is typing in the open channel and is still a member. The timer
  // above removes a signal when it runs out, so every signal in the picture is live (a time of 0 leaves them all in).
  const typingNames = typersIn(typing, channelId ?? "", currentMember.user.id, 0)
    .map((id) => members.find((m) => m.id === id)?.name)
    .filter((name): name is string => Boolean(name));

  // What the menu button on the chat's bar says about the drawer behind it: the mentions waiting anywhere, else a dot
  // when another channel of this server has something unread.
  const mentionsElsewhere = totalMentions(unread) + otherMentions;
  const unreadElsewhere = channels.some((c) => c.id !== channelId && unread[c.id]?.unread);

  return (
    <ServerNotificationsProvider value={notifications}>
      <Panel name="drawer">
        {rail}
        {/* A tap on a channel closes the drawer at once; the navigation behind it follows */}
        <div
          className="channel-column"
          onClick={(event) => {
            const link = (event.target as HTMLElement).closest<HTMLElement>("[data-channel-link]");
            if (!link) return;
            panels.show("chat");
            // The link handled the tap itself (a plain click; a click for a new tab is left to the browser): the channel shows now and the page follows
            const id = link.dataset.channelId;
            if (event.defaultPrevented && id && id !== channelId) showNow(id);
          }}
        >
          {header}
          <SearchBox
            value={search.q}
            open={search.open}
            panelId={searchPanelId}
            inputRef={searchInputRef}
            // The results replace the chat only once there is something to search for: focusing the box moves nothing
            onChange={(q) => setSearch((prev) => ({ ...prev, q, open: prev.open || isSearchable({ ...prev, q }) }))}
            onClose={() => setSearch((prev) => ({ ...prev, open: false }))}
            onFirstHit={() => document.getElementById(searchPanelId)?.querySelector<HTMLElement>("[data-search-hit]")?.focus()}
          />
          <ChannelList
            serverId={serverId}
            channels={channels}
            activeId={channelId}
            isOwner={isOwner}
            canManageAccess={isOwner || currentMember.role === "MODERATOR"}
            members={members}
            roles={roles}
            onChange={updateChannels}
            sealName={sealed?.sealChannelName}
            unread={unread}
            voice={voice}
            currentUserId={currentMember.user.id}
            voiceAvailable={voiceAvailable}
            privateUnavailable={sealed !== undefined}
          />
          {voiceRoom && <VoiceDock serverId={serverId} channel={voiceRoom} self={voice.participants[currentMember.user.id]} voice={voice} members={members} connection={voiceConnection} />}
        </div>
      </Panel>

      {/* The results fill a phone's screen, so the chat, which holds them, stays live while they are open */}
      <Panel name="chat" keepInteractive={search.open}>
        <div className="chat-main-area">
          {search.open && (
            <SearchPanel
              id={searchPanelId}
              serverId={serverId}
              state={search}
              members={members}
              channels={channels}
              inputRef={searchInputRef}
              onChange={(next) => setSearch((prev) => ({ ...prev, ...next }))}
              onClose={() => setSearch((prev) => ({ ...prev, open: false }))}
              onPick={openHit}
              source={sealed?.search}
              note={sealed ? t.sealedChannels.searchNote : undefined}
              nameSource={sealed?.names ? (query) => sealedRef.current!.names!.search(channelsRef.current, query) : undefined}
              onPickChannel={openChannel}
            />
          )}
          {/* The bar over the messages: on a phone it holds the way to the drawer and to the members */}
          <div className={`chat-channel-bar${active ? "" : " is-bare"}`}>
            <button type="button" className="btn btn-ghost btn-icon chat-bar-button chat-bar-menu" aria-label={t.panels.openChannels} onClick={() => panels.show("drawer")}>
              <Icon name="menu" size={22} />
              {mentionsElsewhere > 0 ? (
                <span className="mention-badge chat-bar-badge" aria-hidden="true">
                  {mentionsElsewhere > 99 ? "99+" : mentionsElsewhere}
                </span>
              ) : (
                unreadElsewhere && <span className="unread-dot chat-bar-dot" aria-hidden="true" />
              )}
            </button>
            {active && (
              <div className="chat-channel-heading">
                <h2 className="chat-channel-title">
                  {active.kind === "VOICE" ? (
                    <span className="channel-hash channel-voice-icon" aria-hidden="true">
                      <Icon name="volume" size={16} />
                    </span>
                  ) : (
                    <span className="channel-hash" aria-hidden="true">
                      #
                    </span>
                  )}
                  <span className="chat-channel-name">{active.name}</span>
                  {active.kind === "VOICE" && <span className="sr-only">, {t.channels.kindVoice}</span>}
                  {active.isPrivate && (
                    <span className="chat-channel-lock" title={t.channels.private}>
                      <Icon name="lock" size={14} />
                      <span className="sr-only">{t.channels.private}</span>
                    </span>
                  )}
                </h2>
                {/* The topic is plain text: React puts it in as a text node, so markup in it is shown and never run */}
                {active.topic && (
                  <p className="chat-channel-topic" title={active.topic}>
                    <span className="sr-only">{t.channels.topicLabel}: </span>
                    {active.topic}
                  </p>
                )}
              </div>
            )}
            {active && !sealed && (
              <ChannelPins
                // Another channel has its own pins: the panel starts closed
                key={active.id}
                serverId={serverId}
                channelId={active.id}
                pins={pins}
                names={names}
                canManage={canPinMessages(currentMember.role)}
                onOpen={(id) => openMessage(id, active.id)}
                onUnpinned={(message) => {
                  setPins((prev) => withPinChange(prev, message as ClientMessage));
                  setMessages((prev) => applyRealtimeEvent(prev, { type: "message.unpinned", message }));
                }}
              />
            )}
            {/* On a phone the channel column is out of view: this is the way back to the room the person is in */}
            {voiceRoom && voiceRoom.id !== active?.id && (
              <Link
                href={channelPath(voiceRoom.id)}
                prefetch={false}
                className="btn btn-ghost btn-icon chat-bar-button chat-bar-voice"
                aria-label={t.voice.joinedRoom(voiceRoom.name)}
                title={t.voice.joinedRoom(voiceRoom.name)}
              >
                <Icon name="volume" size={22} />
              </Link>
            )}
            {/* A phone slides to the members; a wide screen hides and shows their column */}
            <button
              type="button"
              className={`btn btn-ghost btn-icon chat-bar-button chat-bar-members${!panels.phone && panels.membersOpen ? " is-on" : ""}`}
              aria-label={!panels.phone && panels.membersOpen ? t.panels.hideMembers : t.panels.openMembers}
              aria-expanded={panels.phone ? undefined : panels.membersOpen}
              onClick={() => (panels.phone ? panels.show("members") : panels.toggleMembers())}
            >
              <Icon name="users" size={22} />
            </button>
          </div>
          {active?.kind === "VOICE" ? (
            <VoicePanel
              serverId={serverId}
              channel={active}
              channels={channels}
              voice={voice}
              members={members}
              currentUserId={currentMember.user.id}
              currentRole={currentMember.role}
              connection={voiceConnection}
            />
          ) : active ? (
            <>
              {hasNewer && (
                <div className="chat-around-bar" role="status">
                  <span>{t.search.viewingOlder}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={jumpToLatest}>
                    {t.search.jumpToLatest}
                  </button>
                </div>
              )}
              {/* What the server held as plaintext before the switch: its own list, labelled, read-only, apart from the encrypted messages */}
              {sealed?.notice}
              {sealed && <LegacyChannelMessages serverId={serverId} channelId={active.id} names={names} />}
              {sealed?.gate ? (
                <div className="direct-identity" data-sealed-gate>
                  {sealed.gate}
                </div>
              ) : (
              <ChatContainer
                key={`${active.id}:${epoch}`}
                serverId={serverId}
                channelId={active.id}
                currentMember={currentMember}
                isRestricted={isRestricted}
                messages={shownMessages}
                stale={showingStale}
                setMessages={setMessages}
                loaded={loaded}
                hasMoreMessages={hasMoreMessages}
                setHasMoreMessages={setHasMoreMessages}
                reconnecting={reconnecting}
                members={members}
                typingNames={typingNames}
                onAtBottomChange={setAtBottom}
                timedOut={timedOut}
                onTimedOut={setTimedOut}
                legacyFrozen={legacyFrozen}
                canPin={!sealed && canPinMessages(currentMember.role)}
                anchor={anchor && anchor.channelId === active.id ? { id: anchor.id, n: anchor.n } : null}
                readAt={openedAt?.channelId === active.id ? openedAt.readAt : null}
                sealed={sealed?.channels}
                sealedHint={sealed ? t.sealedChannels.hint : undefined}
                stoppedNote={sealed?.stopped}
                privateClosed={!!sealed && active.isPrivate}
              />
              )}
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
      </Panel>
    </ServerNotificationsProvider>
  );
}
