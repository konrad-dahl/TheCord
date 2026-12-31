"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Avatar from "@/components/Avatar";
import ChatContainer, { type ClientMessage, type SealedDirect } from "@/components/chat/ChatContainer";
import { Panel, usePanels } from "@/components/chat/Panels";
import Icon from "@/components/Icon";
import ApproveDevice from "@/components/e2ee/ApproveDevice";
import DeviceHistory from "@/components/e2ee/DeviceHistory";
import DeviceList from "@/components/e2ee/DeviceList";
import ContactKeyWarning from "@/components/e2ee/ContactKeyWarning";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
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
import ConversationList from "./ConversationList";
import { useDirect, type DirectSignal } from "./DirectProvider";
import type { ActiveConversation } from "./DirectWorkspace";
import LegacyMessages from "./LegacyMessages";

const NO_MEMBERS: PublicUser[] = [];
const NO_NAMES: string[] = [];

/** How long the newest message has to stay in view before the read marker is sent. A run of messages sends once. */
const READ_DEBOUNCE_MS = 400;

const errorName = (error: unknown) => (error as { name?: string } | null)?.name ?? "";

/** An encrypted message as the shared message list takes it: the author is the "member", the conversation stands where a channel would. */
function toClientMessage(view: MessageView, conversationId: string, people: ReadonlyMap<string, PublicUser>, fallback: string): ClientMessage {
  const author = people.get(view.from) ?? { id: view.from, name: fallback, avatarId: null };
  const at = new Date(view.at).toISOString();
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
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: view.edited ? at : null,
    reactions: [],
    attachments: [],
  };
}

/**
 * A row of the list as the server sent it. The last line in it can only be of a message the server reads, so it carries the label that
 * says so whatever the row says of itself.
 */
const fromServer = (row: ConversationSummary): ConversationSummary => ({ ...row, legacy: row.legacy === true || row.last !== null });

/** What the device opened, in place of what was there: a message still being sent or failed to send stays. */
function mergeViews(prev: ClientMessage[], next: ClientMessage[]): ClientMessage[] {
  return [...next, ...prev.filter((m) => m.status !== "SENT")];
}

/**
 * The list of conversations beside the open one, while the server's switch for end-to-end encryption is on. The conversation is made
 * and read on this device (`E2eeClient.dm`): the page shows the identity screens until the device is ready, then lists the
 * conversations, opens each one's group, shows the messages the device can read and sends the person's own as ciphertext. What the
 * server held in plaintext before the switch is shown in a read-only list of its own, labelled legacy. The page's layout is the plaintext
 * workspace's (see DirectWorkspace.tsx); only what feeds it differs.
 */
export default function EncryptedDirectWorkspace({
  viewer,
  initialConversations,
  initialNow,
  active,
  rail,
  saysOpen = false,
}: {
  viewer: PublicUser;
  initialConversations: ConversationSummary[];
  initialNow: string;
  active: ActiveConversation | null;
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

  // Counts up each time this device read the group of the person's own devices: the history block looks again then (no timer)
  const [historyRead, setHistoryRead] = useState(0);
  const markHistoryRead = useCallback(() => setHistoryRead((n) => n + 1), []);
  // Counts up when the list of the person's devices should be read again: the block was opened, or a device was just added
  const [devicesRead, setDevicesRead] = useState(0);
  const markDevicesRead = useCallback(() => setDevicesRead((n) => n + 1), []);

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
        // What this device opened is always newer than what the server can read, which was written before there was a group
        const last = view.last ? { excerpt: view.last.text, sentAt: new Date(view.last.at).toISOString(), authorId: view.last.mine ? viewer.id : (row.other?.id ?? null) } : row.last;
        return { ...row, last, unread: row.unread + view.unread.total };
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
  const activeRow = conversations.find((c) => c.id === activeId) ?? null;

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
    body = pick;
  } else {
    body = (
      <ConversationPane
        key={active.id}
        client={client}
        viewer={viewer}
        active={active}
        legacy={activeRow?.legacy === true}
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
            <details className="direct-encryption" onToggle={(event) => event.currentTarget.open && markDevicesRead()}>
              <summary className="direct-encryption-summary">{t.direct.encryptionTitle}</summary>
              <ApproveDevice
                client={client}
                subscribe={subscribe}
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
                <Avatar className="avatar avatar-xs bg-tertiary direct-bar-avatar" name={otherName} pictureId={active.other?.avatarId ?? null} />
                <h2 className="chat-channel-title">
                  <span className="chat-channel-name">{t.direct.conversationWith(otherName)}</span>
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
 * One open conversation on the device: it makes or joins the conversation's group, reads what the group holds, and sends, edits and
 * deletes as signed ciphertext. The messages the server held as plaintext are in the legacy list above, apart from these. A key of the
 * other person that changed since it was first seen stops the conversation behind the warning until it is accepted.
 */
function ConversationPane({
  client,
  viewer,
  active,
  legacy,
  saysOpen,
  blockedByViewer,
  subscribe,
  reconnecting,
  onChanged,
}: {
  client: E2eeClient;
  viewer: PublicUser;
  active: ActiveConversation;
  legacy: boolean;
  saysOpen: boolean;
  blockedByViewer: boolean;
  subscribe: (listener: (signal: DirectSignal) => void) => () => void;
  reconnecting: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const direct = useDirect();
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

  const people = useMemo(() => {
    const map = new Map<string, PublicUser>([[viewer.id, viewer]]);
    if (other) map.set(other.id, other);
    return map as ReadonlyMap<string, PublicUser>;
  }, [viewer, other]);
  const names = useMemo(() => new Map([...people].map(([id, user]) => [id, user.name])) as ReadonlyMap<string, string>, [people]);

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
    // A read while a message is being sent waits for it, so the list never holds the sent message twice
    if (sending.current > 0) {
      reloadAfterSend.current = true;
      return;
    }
    const request = ++latestLoad.current;
    try {
      const result = await client.dm.receive(conversationId);
      if (request !== latestLoad.current) return;
      setUnreadable(result.rejected > 0);
      setMessages((prev) => mergeViews(prev, result.messages.map((view) => toClientMessage(view, conversationId, people, t.chat.deletedUser))));
      setLoaded(true);
      setStatus((was) => (was === "joining" || was === "opening" ? "ready" : was));
      // The list's last line and unread count follow what was just read
      void onChanged();
    } catch (error) {
      if (errorName(error) === "ConversationUnavailableError") setStatus("joining");
      // A page that was left while it read closed the device under it: nothing to report
      else if (!closing.current) console.error("Failed to read the conversation:", error);
    }
  }, [client, conversationId, people, t.chat.deletedUser, onChanged]);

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
      if (next === "ready" || next === "joining") await load();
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

  // A message that arrives in the conversation on screen, at its newest message, is read as it arrives
  const isSeen = atBottom && visible;
  const { setSeeing } = direct;
  useEffect(() => {
    setSeeing(isSeen ? conversationId : null);
    return () => setSeeing(null);
  }, [isSeen, conversationId, setSeeing]);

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
  const sealed = useMemo<SealedDirect>(
    () => ({
      send: async (content) => {
        if (stopped) throw new Error(stopped);
        sending.current++;
        try {
          return toClientMessage(await client.dm.send(conversationId, { text: content }), conversationId, people, t.chat.deletedUser);
        } catch (error) {
          // The other person's key changed while the conversation was open: look again, which puts the warning in place of the composer
          if (errorName(error) === "KeyChangedError") setReopen((n) => n + 1);
          if (errorName(error) === "UnverifiedDeviceError") throw new Error(t.direct.sealedHeld);
          throw error;
        } finally {
          sending.current--;
          if (sending.current === 0 && reloadAfterSend.current) {
            reloadAfterSend.current = false;
            void load();
          }
        }
      },
      edit: async (messageId, content) => {
        if (stopped) throw new Error(stopped);
        await client.dm.edit(conversationId, messageId, content);
        const view = (await client.dm.messages(conversationId)).find((m) => m.id === messageId);
        return { content: view?.text ?? content, editedAt: new Date().toISOString() };
      },
      remove: (messageId) => client.dm.remove(conversationId, messageId),
    }),
    [client, conversationId, people, load, t.chat.deletedUser, t.direct.sealedHeld, stopped],
  );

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
      messagesPath: `/api/conversations/${conversationId}/messages`,
      attachmentsPath: `/api/conversations/${conversationId}/attachments`,
      toClient: () => {
        throw new Error("An encrypted conversation reads its messages on the device");
      },
      empty: { title: t.direct.chatEmptyTitle, text: t.direct.chatEmptyText(otherName) },
      hint: t.direct.sealedHint,
      blockedNote: canSend ? null : blockedNote,
      blockedAlert: !canSend && (status === "failed" || stopped !== null),
      sealed,
    }),
    [conversationId, otherName, canSend, blockedNote, status, sealed, stopped, t],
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
          <Icon name="lock" size={14} /> {t.direct.sealedNote}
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
        {/* What the server held as plaintext before the switch: its own list, labelled, read-only */}
        {legacy && <LegacyMessages conversationId={conversationId} names={names} />}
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
