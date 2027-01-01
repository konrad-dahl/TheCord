"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Avatar from "@/components/Avatar";
import ChatContainer, { type ClientMessage, type SealedDirect } from "@/components/chat/ChatContainer";
import { Panel, usePanels } from "@/components/chat/Panels";
import { filesOnMessage, fileRefs, sealedUpload, serverWords, useOpenedFiles } from "@/components/chat/sealedAttachments";
import Icon from "@/components/Icon";
import ApproveDevice from "@/components/e2ee/ApproveDevice";
import DeviceHistory from "@/components/e2ee/DeviceHistory";
import DeviceList from "@/components/e2ee/DeviceList";
import ContactKeyWarning from "@/components/e2ee/ContactKeyWarning";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
import JoinWait from "@/components/e2ee/JoinWait";
import IdentitySetup from "@/components/e2ee/IdentitySetup";
import SafetyNumber from "@/components/e2ee/SafetyNumber";
import type { IdentityEvent, Subscribe } from "@/components/e2ee/types";
import SafetyChoices, { type SafetyMode } from "@/components/safety/SafetyChoices";
import { useBlocks } from "@/components/safety/BlocksProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { ConversationSummary } from "@/lib/direct";
import type { E2eeClient } from "@/lib/e2ee/client";
import type { ConversationView, MessageView } from "@/lib/e2ee/dm";
import type { ContactStatus } from "@/lib/e2ee/engine";
import type { PublicUser } from "@/lib/public-user";
import { sortConversations } from "@/lib/realtime/direct-client";
import { ENCRYPTION_SECTION } from "@/site/anchors";
import ConversationList from "./ConversationList";
import { useDirect, type DirectSignal } from "./DirectProvider";

/** The conversation on show. `canSend` is whether the two still share a server and neither has blocked the other when the page was made. */
export interface ActiveConversation {
  id: string;
  other: PublicUser | null;
  canSend: boolean;
}

/** The composer offers no @ list in a conversation; one array, so the chat's memo on it holds. */
const NO_MEMBERS: PublicUser[] = [];
const NO_NAMES: string[] = [];

/** How long the newest message has to stay in view before the read marker is sent. A run of messages sends once. */
const READ_DEBOUNCE_MS = 400;

const errorName = (error: unknown) => (error as { name?: string } | null)?.name ?? "";

/** What an encrypted message is drawn with: whose conversation it is, and who wrote each message the device holds in it. */
export interface Conversation {
  id: string;
  viewer: PublicUser;
  /** The other person; null once their account is gone. */
  other: PublicUser | null;
  /** The name of a person whose account is gone. */
  gone: string;
  /** Message id to its author's id, of every message the device holds in the conversation. */
  authors: ReadonlyMap<string, string>;
}

/**
 * An encrypted message as the shared message list takes it: the author is the "member", the conversation stands where a channel would.
 * A quote is shown only while the device holds the message it quotes, so the words of a deleted one do not live on above its answers.
 */
export function toClientMessage(view: MessageView, { id: conversationId, viewer, other, gone, authors }: Conversation): ClientMessage {
  const person = (id: string): PublicUser => (id === viewer.id ? viewer : other && id === other.id ? other : { id, name: gone, avatarId: null });
  const author = person(view.from);
  const at = new Date(view.at).toISOString();
  const quoted = view.replyTo ? authors.get(view.replyTo.id) : undefined;
  return {
    id: view.id,
    clientId: view.id,
    content: view.text,
    sentAt: at,
    sequence: view.seq,
    status: "SENT",
    serverId: "",
    channelId: conversationId,
    member: { id: author.id, role: "GUEST", user: author },
    author,
    createdAt: at,
    replyToId: quoted ? view.replyTo!.id : null,
    replyTo: quoted ? { id: view.replyTo!.id, excerpt: view.replyTo!.excerpt, author: person(quoted) } : null,
    replyToDeleted: view.replyTo !== null && !quoted,
    editedAt: view.edited ? at : null,
    // The device counts and says whether one is the viewer's; with two people the rest is the other person's
    reactions: view.reactions.map((r) => {
      const users = [...(r.mine ? [viewer] : []), ...(r.count > (r.mine ? 1 : 0) ? [other ?? person("")] : [])];
      return { emoji: r.emoji, count: users.length, users };
    }),
    attachments: filesOnMessage(view.id, view.files),
  };
}

/**
 * A row of the list as the server sent it: who the conversation is with. The last line and the count are this device's to say, so
 * whatever the answer holds in their place is dropped.
 */
const fromServer = (row: ConversationSummary): ConversationSummary => ({ ...row, last: null, unread: 0 });

/** What the device opened, in place of what was there: a message still being sent or failed to send stays. */
function mergeViews(prev: ClientMessage[], next: ClientMessage[]): ClientMessage[] {
  return [...next, ...prev.filter((m) => m.status !== "SENT")];
}

const NO_SERVERS: readonly string[] = [];

/**
 * The list of conversations beside the open one, while the server's switch for end-to-end encryption is on. The conversation is made
 * and read on this device (`E2eeClient.dm`): the page shows the identity screens until the device is ready, then lists the
 * conversations, opens each one's group, shows the messages the device can read and sends the person's own as ciphertext.
 *
 * It sits in the page's row of panels (see Panels.tsx). On a phone the list of conversations, with the servers' rail beside it, is the
 * drawer on the left of the chat, as on a server's page; opening a conversation slides the chat in.
 */
export default function EncryptedDirectWorkspace({
  viewer,
  initialConversations,
  initialNow,
  active,
  waitingToJoin = 0,
  memberOf = NO_SERVERS,
  rail,
  saysOpen = false,
}: {
  viewer: PublicUser;
  initialConversations: ConversationSummary[];
  initialNow: string;
  active: ActiveConversation | null;
  /** How many servers this person has asked to join and waits for: with the encryption set up, that is what the page says. */
  waitingToJoin?: number;
  /** The ids of the servers this person is in: one that was not there while they waited is the one that let them in. */
  memberOf?: readonly string[];
  rail?: ReactNode;
  /** The server's answer calls these conversations unencrypted, on a page that is only ever drawn for encrypted ones: nothing is written, and the person is told. */
  saysOpen?: boolean;
}) {
  const { t } = useI18n();
  const panels = usePanels();
  const direct = useDirect();
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const activeId = active?.id ?? null;

  const [ready, setReady] = useState(false);
  const [conversations, setConversations] = useState(() => sortConversations(initialConversations.map(fromServer)));
  const [now, setNow] = useState(() => new Date(initialNow));
  const { blocked } = useBlocks();
  const [personMenu, setPersonMenu] = useState<{ conversationId: string; mode: SafetyMode } | null>(null);
  const personMenuButton = useRef<HTMLButtonElement>(null);
  const personMenuMode = personMenu && personMenu.conversationId === activeId ? personMenu.mode : null;

  // The device is opened by the provider; whether it is ready is its own state ("setup", "enrol", "pending", "removed", "ready")
  useEffect(() => {
    // The device's state is read once it is open, from an external system
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (client) setReady(client.state === "ready");
  }, [client]);

  // Somebody let in while this device slept finds out as the page is read again: a server has come that was not there when they waited
  const [waitedWith] = useState(() => (waitingToJoin > 0 ? memberOf : null));
  const letInto = waitedWith ? (memberOf.find((id) => !waitedWith.includes(id)) ?? null) : null;
  const joining = waitingToJoin > 0 || letInto !== null;

  // On a phone the list's own page starts on the list. A device that must be set up asks in the chat's place, so the row goes there
  const asksPerson = client !== null && client.state !== "ready" && !ready;
  // Nor does somebody who waits to be let into a server and has no conversation: the list has nothing to say to them, and the note has
  const readsNote = ready && !active && joining && initialConversations.length === 0;
  const showPanel = panels.show;
  useEffect(() => {
    if (asksPerson || readsNote) showPanel("chat");
  }, [asksPerson, readsNote, showPanel]);

  // Counts up each time this device read the group of the person's own devices: the history block looks again then (no timer)
  const [historyRead, setHistoryRead] = useState(0);
  const markHistoryRead = useCallback(() => setHistoryRead((n) => n + 1), []);
  // Counts up when the list of the person's devices should be read again: the block was opened, or a device was just added
  const [devicesRead, setDevicesRead] = useState(0);
  // Devices of the person's own that ask to be added: said on the folded block's line, or nobody would know to open it
  const [devicesWaiting, setDevicesWaiting] = useState(0);
  const markDevicesRead = useCallback(() => setDevicesRead((n) => n + 1), []);
  // A server's page leads here when a new device waits (DeviceWaitingNote). The block is drawn after the page, so it opens itself.
  const openIfLedHere = useCallback((block: HTMLDetailsElement | null) => {
    if (block && window.location.hash === `#${ENCRYPTION_SECTION}`) block.open = true;
  }, []);

  const latestList = useRef(0);
  const refreshList = useCallback(async () => {
    if (!client) return;
    const request = ++latestList.current;
    try {
      const [res, views] = await Promise.all([fetch("/api/conversations", { credentials: "include" }), client.dm.conversations().catch(() => [] as ConversationView[])]);
      if (!res.ok || request !== latestList.current) return;
      const data = await res.json();
      if (!Array.isArray(data.conversations)) return;
      const byId = new Map(views.map((v) => [v.conversationId, v]));
      const merged = (data.conversations as ConversationSummary[]).map(fromServer).map((row): ConversationSummary => {
        const view = byId.get(row.id);
        if (!view) return row;
        const last = view.last ? { excerpt: view.last.text, sentAt: new Date(view.last.at).toISOString(), authorId: view.last.mine ? viewer.id : (row.other?.id ?? null) } : null;
        return { ...row, last, unread: view.unread.total };
      });
      setConversations(sortConversations(merged));
      setNow(new Date());
    } catch {
      // The next event or reconnect fetches it again.
    }
  }, [client, viewer.id]);

  // When the device is ready: add the person's new devices to what they hold, read the read markers the other devices sent, list.
  useEffect(() => {
    if (!client || !ready) return;
    let live = true;
    void (async () => {
      await client.dm.syncDevices().catch(() => undefined);
      await client.dm.receiveMarkers().catch(() => undefined);
      if (live) markHistoryRead();
      if (live) await refreshList();
    })();
    return () => {
      live = false;
    };
  }, [client, ready, refreshList, markHistoryRead]);

  // The stream: a stored message in a group this device is in, and the reconnect that fetches what was missed
  useEffect(() => {
    if (!client || !ready) return;
    return direct.subscribe((signal: DirectSignal) => {
      if (signal.type === "connected") {
        void client.dm.receiveMarkers().catch(() => undefined).then(markHistoryRead).then(refreshList);
      } else if (signal.type === "e2ee.message") {
        // The group's number says something was stored; the open conversation's pane reads it, and everything else is a list update
        void client.dm.receiveMarkers().catch(() => undefined).then(markHistoryRead).then(refreshList);
      } else if (signal.type === "e2ee.device.ready") {
        // The look right after an approval can come before the new device has registered: this is when it can be added
        void client.dm.syncDevices().catch(() => undefined).then(refreshList);
      }
    });
  }, [client, ready, direct, refreshList, markHistoryRead]);

  const subscribe = useCallback<Subscribe>((handler) => direct.subscribe((signal) => handler(signal as IdentityEvent)), [direct]);

  const otherName = active?.other?.name ?? t.chat.deletedUser;
  const closePersonMenu = () => {
    setPersonMenu(null);
    personMenuButton.current?.focus();
  };
  const unreadElsewhere = conversations.some((c) => c.id !== activeId && c.unread > 0);

  const pick = (
    <div className="chat-state">
      <span className="state-icon">
        <Icon name="message" size={22} />
      </span>
      <h3 className="state-title">{t.direct.pickTitle}</h3>
      <p className="state-text">{t.direct.pickText}</p>
    </div>
  );
  // The identity screens come first, on the list's own address as well as in a conversation: a device that is not ready cannot read either
  let body: ReactNode;
  if (saysOpen && !ready) {
    body = (
      <p className="inline-error direct-sealed-state" role="alert">
        {t.sealedChannels.saysOpen}
      </p>
    );
  } else if (phase?.kind === "failed") {
    body = (
      <p className="inline-error direct-sealed-state" role="alert">
        {t.direct.sealedFailed}
      </p>
    );
  } else if (!client) {
    body = active ? (
      <p className="direct-sealed-state" role="status">
        {t.direct.sealedStarting}
      </p>
    ) : (
      pick
    );
  } else if (!ready) {
    body = (
      <div className="direct-identity">
        <IdentitySetup client={client} subscribe={subscribe} onReady={() => setReady(true)} />
      </div>
    );
  } else if (!active) {
    // Whoever was sent here from an invite to set up their encryption reads that it is done, and what is left
    body = joining ? <JoinWait client={client} subscribe={direct.subscribe} letInto={letInto} /> : pick;
  } else {
    body = (
      <ConversationPane
        key={active.id}
        client={client}
        viewer={viewer}
        active={active}
        saysOpen={saysOpen}
        blockedByViewer={active.other ? blocked.has(active.other.id) : false}
        subscribe={direct.subscribe}
        reconnecting={direct.reconnecting}
        onChanged={refreshList}
      />
    );
  }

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
            <div className="server-menu-head">
              <h1 className="server-info-title">{t.direct.title}</h1>
            </div>
          </div>
          <ConversationList conversations={conversations} activeId={activeId} viewer={{ id: viewer.id, name: viewer.name }} now={now} />
          {/* A device that holds the identity approves a new device of the person's here: the code the new one shows is typed in */}
          {client && ready && (
            <details id={ENCRYPTION_SECTION} ref={openIfLedHere} className="direct-encryption" onToggle={(event) => event.currentTarget.open && markDevicesRead()}>
              <summary className="direct-encryption-summary">
                {t.direct.encryptionTitle}
                <span className="direct-encryption-waiting" role="status">
                  {devicesWaiting > 0 && t.e2ee.approveWaiting(devicesWaiting)}
                </span>
              </summary>
              <ApproveDevice
                client={client}
                subscribe={subscribe}
                onWaiting={setDevicesWaiting}
                onApproved={() => {
                  markDevicesRead();
                  void client.dm.syncDevices().catch(() => undefined).then(refreshList);
                }}
              />
              <DeviceList client={client} refresh={devicesRead} />
              <DeviceHistory client={client} refresh={historyRead} onTaken={() => void refreshList()} />
            </details>
          )}
        </div>
      </Panel>

      <Panel name="chat">
        <div className="chat-main-area">
          <div className={`chat-channel-bar${active ? "" : " is-bare"}`}>
            <button type="button" className="btn btn-ghost btn-icon chat-bar-button chat-bar-menu" aria-label={t.panels.openConversations} onClick={() => panels.show("drawer")}>
              <Icon name="menu" size={22} />
              {unreadElsewhere && <span className="unread-dot chat-bar-dot" aria-hidden="true" />}
            </button>
            {active && (
              <>
                <Avatar className="avatar avatar-xs direct-bar-avatar" name={otherName} tintId={active.other?.id ?? null} pictureId={active.other?.avatarId ?? null} />
                <h2 className="chat-channel-title">
                  <span className="sr-only">{t.direct.conversationWith(otherName)}</span>
                  <span className="chat-channel-name" aria-hidden="true">{otherName}</span>
                </h2>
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
          {body}
        </div>
      </Panel>
    </>
  );
}

type PaneStatus = "opening" | "ready" | "joining" | "noIdentity" | "otherPerson" | "failed";

/**
 * One open conversation on the device: it makes or joins the conversation's group, reads what the group holds, and sends, answers,
 * reacts, edits and deletes as signed ciphertext, with files sealed here before they are uploaded. A key of the other person that
 * changed since it was first seen stops the conversation behind the warning until it is accepted.
 */
function ConversationPane({
  client,
  viewer,
  active,
  saysOpen,
  blockedByViewer,
  subscribe,
  reconnecting,
  onChanged,
}: {
  client: E2eeClient;
  viewer: PublicUser;
  active: ActiveConversation;
  saysOpen: boolean;
  blockedByViewer: boolean;
  subscribe: (listener: (signal: DirectSignal) => void) => () => void;
  reconnecting: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const { id: conversationId, other } = active;
  const otherName = other?.name ?? t.chat.deletedUser;

  const [status, setStatus] = useState<PaneStatus>("opening");
  const [contact, setContact] = useState<ContactStatus | null>(null);
  const [showSafety, setShowSafety] = useState(false);
  // True while the safety number is on screen because this conversation asked for it (a key not yet compared), not because the person opened it
  const [asking, setAsking] = useState(false);
  const asked = useRef(false);
  const [messages, setMessages] = useState<ClientMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [visible, setVisible] = useState(true);
  const [reopen, setReopen] = useState(0);

  // Who wrote each message the device holds here: what a quote is named by, and what can still be answered
  const authors = useRef(new Map<string, string>());
  const toClient = useCallback(
    (view: MessageView) => toClientMessage(view, { id: conversationId, viewer, other, gone: t.chat.deletedUser, authors: authors.current }),
    [conversationId, viewer, other, t.chat.deletedUser],
  );

  const sending = useRef(0);
  const closing = useRef(false);
  useEffect(() => {
    closing.current = false;
    return () => {
      closing.current = true;
    };
  }, []);
  const reloadAfterSend = useRef(false);
  const latestLoad = useRef(0);
  const posted = useRef(0);

  const load = useCallback(async () => {
    // A read while a message or a reaction is being sent waits for it, so the list never holds the sent message twice and a reaction
    // that is on its way is not taken off the screen
    if (sending.current > 0) {
      reloadAfterSend.current = true;
      return;
    }
    const request = ++latestLoad.current;
    try {
      const result = await client.dm.receive(conversationId);
      if (request !== latestLoad.current) return;
      if (sending.current > 0) {
        reloadAfterSend.current = true;
        return;
      }
      setUnreadable(result.rejected > 0);
      authors.current = new Map(result.messages.map((view) => [view.id, view.from]));
      const read = result.messages.map(toClient);
      setMessages((prev) => mergeViews(prev, read));
      setLoaded(true);
      setStatus((was) => (was === "joining" || was === "opening" ? "ready" : was));
      // The list's last line and unread count follow what was just read
      void onChanged();
    } catch (error) {
      if (errorName(error) === "ConversationUnavailableError") setStatus((was) => (was === "failed" ? was : "joining"));
      // A page that was left while it read closed the device under it: nothing to report
      else if (!closing.current) console.error("Failed to read the conversation:", error);
    }
  }, [client, conversationId, toClient, onChanged]);

  // Open the conversation's group (make it, or join it), check the other person's key, then read
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!other) {
        // An account that is gone: nothing to open, the device may still hold what it read
        await load();
        return;
      }
      setStatus("opening");
      let next: PaneStatus = "ready";
      try {
        const opened = await client.dm.open(conversationId, other.id);
        if (!opened.joined) next = "joining";
      } catch (error) {
        const name = errorName(error);
        // Not a word is read, sent or checked for the person the server put in the other's place
        if (name === "ConversationChangedError") {
          if (live) setStatus("otherPerson");
          return;
        }
        if (name === "SetupRequiredError") next = "noIdentity";
        else if (name !== "KeyChangedError") {
          console.error("Failed to open the conversation:", error);
          next = "failed";
        }
      }
      let status: ContactStatus | null = null;
      try {
        status = await client.contact(other.id);
      } catch (error) {
        if (errorName(error) === "SetupRequiredError") next = "noIdentity";
      }
      if (!live) return;
      setContact(status);
      // A key that has not been compared is put in front of the person once: the first conversation, and the key a person accepted after a change
      if (status && status.status !== "changed" && !status.verified && !status.deferred && !asked.current) {
        asked.current = true;
        setShowSafety(true);
        setAsking(true);
      }
      // A key that changed holds the conversation behind the warning: nothing is read or sent until it is accepted
      if (status?.status === "changed") return setStatus("failed");
      setStatus(next);
      // The server hides the keys of a person one shares no server with, so opening fails there; what this device holds is still read
      if (next !== "noIdentity") await load();
      else void onChanged();
    })();
    return () => {
      live = false;
    };
  }, [client, conversationId, other, reopen, load, onChanged]);

  // The stream: a stored message in this conversation's group is read at once; any other group is the list's business
  useEffect(
    () =>
      subscribe((signal) => {
        if (signal.type === "connected") void load();
        else if (signal.type === "e2ee.message") void load();
      }),
    [subscribe, load],
  );

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // The conversation counts as read once its newest message has been in view, in a visible tab, for a moment
  const newest = useMemo(() => messages.findLast((m) => m.status === "SENT")?.sequence ?? 0, [messages]);
  useEffect(() => {
    if (!loaded || !atBottom || !visible || newest === 0 || posted.current >= newest) return;
    const timer = setTimeout(() => {
      client.dm.markRead(conversationId).then(
        () => {
          posted.current = newest;
          void onChanged();
        },
        () => {
          // Sent again the next time something changes; a marker that did not go changes nothing for anyone else.
        },
      );
    }, READ_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, conversationId, loaded, atBottom, visible, newest, onChanged]);

  const stopped = saysOpen ? t.sealedChannels.saysOpen : status === "otherPerson" ? t.direct.otherPerson : null;
  const openFile = useOpenedFiles(useCallback((messageId: string, index: number) => client.dm.download(conversationId, messageId, index), [client, conversationId]));
  // One reaction at a time, in the order they were pressed: on and then off again must not arrive the other way round
  const reactions = useRef<Promise<unknown>>(Promise.resolve());
  const sealed = useMemo<SealedDirect>(() => {
    /** What the person is told when the device or the server refuses: the server's own words, or `otherwise`. */
    const refused = (error: unknown, otherwise: string): Error => {
      const name = errorName(error);
      if (name === "KeyChangedError") {
        // The other person's key changed while the conversation was open: look again, which puts the warning in place of the composer
        setReopen((n) => n + 1);
        return new Error(t.e2ee.contactChangedTitle(otherName));
      }
      if (name === "UnverifiedDeviceError") return new Error(t.direct.sealedHeld);
      // The rules said no, which is no fault: the device has dropped the message, and the words are the server's own
      if (name === "PostRefusedError") return new Error((error as Error).message);
      console.error("The conversation refused a change:", error);
      const words = serverWords(error);
      // The server hides the key of a person one shares no server with, so the look at it before a send is what is refused first
      return new Error(words === "Person not found" ? "You cannot message this person" : (words ?? otherwise));
    };
    /** Holds back every read of the conversation until `work` is done (see `load`). */
    const whileSending = async <T,>(work: () => Promise<T>): Promise<T> => {
      sending.current++;
      try {
        return await work();
      } finally {
        sending.current--;
        if (sending.current === 0 && reloadAfterSend.current) {
          reloadAfterSend.current = false;
          void load();
        }
      }
    };
    return {
      send: ({ content, replyTo, attachments }) =>
        whileSending(async () => {
          if (stopped) throw new Error(stopped);
          const files = fileRefs(attachments);
          // A message deleted since the answer was begun is not there to quote any more: the answer goes without the quote
          const answers = replyTo && authors.current.has(replyTo.id) ? replyTo.id : null;
          try {
            const view = await client.dm.send(conversationId, { text: content, ...(answers ? { replyTo: answers } : {}), ...(files.length ? { files } : {}) });
            authors.current.set(view.id, view.from);
            return toClient(view);
          } catch (error) {
            throw refused(error, t.direct.sealedSendFailed);
          }
        }),
      edit: async (messageId, content) => {
        if (stopped) throw new Error(stopped);
        await client.dm.edit(conversationId, messageId, content).catch((error) => {
          throw refused(error, "Failed to edit message");
        });
        const view = (await client.dm.messages(conversationId)).find((m) => m.id === messageId);
        return { content: view?.text ?? content, editedAt: new Date().toISOString() };
      },
      remove: (messageId) =>
        client.dm.remove(conversationId, messageId).catch((error) => {
          throw refused(error, "Failed to delete message");
        }),
      react: (messageId, emoji, on) =>
        whileSending(async () => {
          if (stopped) throw new Error(stopped);
          const mine = reactions.current.then(() => client.dm.react(conversationId, messageId, emoji, on));
          reactions.current = mine.catch(() => undefined);
          await mine.catch((error) => {
            throw refused(error, t.direct.sealedReactFailed);
          });
        }),
      upload: (file, onProgress) =>
        sealedUpload(file, onProgress, async (data) => {
          if (stopped) throw new Error(stopped);
          try {
            // Nothing goes to the server for a person whose key changed, the ciphertext of a file included
            if (other && (await client.contact(other.id)).status === "changed") throw Object.assign(new Error("changed"), { name: "KeyChangedError" });
            return await client.dm.attach(conversationId, file.name, file.type, data);
          } catch (error) {
            throw refused(error, "Failed to upload the file");
          }
        }),
      openFile,
    };
  }, [client, conversationId, other, otherName, toClient, load, openFile, t, stopped]);

  const canSend = !stopped && active.canSend && other !== null && !blockedByViewer && status === "ready";
  const blockedNote = stopped
    ? stopped
    : !other
    ? t.direct.accountGone
    : blockedByViewer
      ? t.safety.blockedByYou(otherName)
      : !active.canSend
        ? t.direct.noSharedServer
        : status === "noIdentity"
          ? t.direct.sealedNoIdentity(otherName)
          : status === "joining"
            ? t.direct.sealedJoining
            : status === "failed"
              ? contact?.status === "changed"
                ? t.e2ee.contactChangedTitle(otherName)
                : t.direct.sealedFailed
              : status === "opening"
                ? t.direct.sealedStarting
                : null;

  const chat = useMemo(
    () => ({
      empty: { title: t.direct.chatEmptyTitle, text: t.direct.chatEmptyText(otherName) },
      blockedNote: canSend ? null : blockedNote,
      blockedAlert: !canSend && (status === "failed" || stopped !== null),
      sealed,
    }),
    [otherName, canSend, blockedNote, status, sealed, stopped, t],
  );
  const viewerMember = useMemo(() => ({ id: viewer.id, role: "GUEST" as const, user: viewer }), [viewer]);

  // The same message twice (a read that crossed a send) is shown once
  const shown = useMemo(() => {
    const seen = new Set<string>();
    return messages.filter((m) => (m.status === "SENT" ? !seen.has(m.id) && !!seen.add(m.id) : true));
  }, [messages]);

  return (
    <>
      <div className={contact?.status === "changed" || showSafety ? "direct-sealed-top direct-sealed-top-room" : "direct-sealed-top"}>
        <p className="direct-sealed-note">
          <span className="direct-sealed-words">
            <Icon name="lock" size={14} />
            <span>{t.direct.sealedNote}</span>
          </span>
          {contact && contact.status !== "changed" && (
            <button type="button" className="btn btn-ghost btn-sm direct-safety-toggle" aria-expanded={showSafety} onClick={() => setShowSafety((open) => !open)}>
              {t.direct.safetyButton}
            </button>
          )}
        </p>
        {other && contact?.status === "changed" && (
          <ContactKeyWarning
            name={otherName}
            contact={contact}
            onAccept={async (verified) => {
              try {
                await client.acceptKeyChange(other.id, contact.identityKey);
                // The numbers were compared against the new key: it is marked as verified at once
                if (verified) await client.markVerified(other.id, contact.identityKey);
              } catch (error) {
                if (errorName(error) !== "KeyChangedError") throw error;
                // Not the key whose number is on the screen any more: the number of the one there is now is shown, and nothing was accepted
                setContact(await client.contact(other.id));
                return "moved";
              }
              // The new key, if it was not compared, is put in front of the person again once the conversation opens
              asked.current = false;
              setAsking(false);
              setReopen((n) => n + 1);
            }}
          />
        )}
        {other && contact && contact.status !== "changed" && showSafety && (
          <SafetyNumber
            name={otherName}
            contact={contact}
            first={asking && !contact.verified}
            onVerified={async () => {
              await client.markVerified(other.id, contact.identityKey).catch((error) => {
                if (errorName(error) !== "KeyChangedError") throw error;
              });
              setContact(await client.contact(other.id));
            }}
            onLater={
              contact.verified || !asking
                ? undefined
                : async () => {
                    await client.deferVerification(other.id, contact.identityKey).catch((error) => {
                      if (errorName(error) !== "KeyChangedError") throw error;
                    });
                    setShowSafety(false);
                    setAsking(false);
                  }
            }
          />
        )}
        {unreadable && (
          <p className="factor-notice" role="status">
            {t.direct.sealedUnreadable}
          </p>
        )}
      </div>
      <ChatContainer
        key={conversationId}
        serverId=""
        channelId={conversationId}
        currentMember={viewerMember}
        isRestricted={false}
        messages={shown}
        setMessages={setMessages}
        loaded={loaded || (status !== "ready" && status !== "opening")}
        hasMoreMessages={hasMore}
        setHasMoreMessages={setHasMore}
        reconnecting={reconnecting}
        members={NO_MEMBERS}
        typingNames={NO_NAMES}
        onAtBottomChange={setAtBottom}
        direct={chat}
      />
    </>
  );
}
