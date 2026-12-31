"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { MemberRole } from "@prisma/client";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import { NotificationChoices, levelOfChannel, useServerNotifications } from "@/components/notifications/ServerNotifications";
import ChannelAccessFields from "./ChannelAccessFields";
import { useDebug } from "@/contexts/DebugContext";
import { useI18n } from "@/i18n/I18nProvider";
import { ENCRYPTED_ONLY } from "@/lib/encrypted-only";
import { createChannelSchema, typedChannelName } from "@/lib/validations/channel";
import type { SealChannelName } from "./sealed";
import { participantsIn, type VoiceState } from "@/lib/voice/state";
import VoiceMember from "./VoiceMember";
import { characterCount } from "@/lib/validations/plain-text";
import { CHANNEL_TOPIC_MAX } from "@/lib/pictures";
import { moveChannel, sortChannels } from "@/lib/realtime/channel";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { PublicUser } from "@/lib/public-user";
import type { UnreadMap } from "@/lib/realtime/unread";
import { pathTo } from "@/site/routes";

interface ChannelListProps {
  serverId: string;
  channels: RealtimeChannel[];
  /** The channel on show, marked in the list; null when the server has none. */
  activeId: string | null;
  isOwner: boolean;
  /** The owner and the moderators choose who reads a channel: the menu of each channel carries that one item for a moderator. */
  canManageAccess?: boolean;
  /** The server's members and their roles by user id: the guests are who a private channel can list. */
  members?: PublicUser[];
  roles?: Record<string, MemberRole>;
  /** The list after a change this person made. The stream carries the same change to everyone else. */
  onChange: (channels: RealtimeChannel[]) => void;
  /** Given for a server on end-to-end encryption, or one this device could not find out about: seals a channel's name on this device, and only the sealed name is sent. */
  sealName?: SealChannelName;
  /** Given to the owner of a server whose names are about to be sealed: waited for before a name is sent, so none goes out readable meanwhile. */
  sealNamesFirst?: () => Promise<SealChannelName | undefined>;
  /** What is unread in each channel: a channel with unread messages shows a dot, and its mentions a mustard count. */
  unread?: UnreadMap;
  /** Who is in each voice channel and who is speaking: a voice channel lists its people under its name. */
  voice?: VoiceState;
  /** The person looking, marked "you" in a voice channel's list. */
  currentUserId?: string;
  /** Voice is set up on this installation: only then can the owner make a voice channel. */
  voiceAvailable?: boolean;
  /** No channel can be made private for now (an encrypted server): the private switch is off and says why. */
  privateUnavailable?: boolean;
}

/**
 * The channels of a server as "# name", the one on show marked. Arrow keys move between them and Enter opens one.
 * The Owner has a + to add a channel and a small menu on each channel (rename, topic, move up, move down, who can
 * read it, delete); a moderator has the menu with only "who can read it". A private channel shows a lock. In "Show
 * blocked actions" mode everyone sees the controls, and the server refuses what the role may not do.
 * The list itself is live: the workspace above feeds it the stream's channel events.
 */
export default function ChannelList({
  serverId,
  channels,
  activeId,
  isOwner,
  canManageAccess = isOwner,
  members = [],
  roles = {},
  onChange,
  sealName,
  sealNamesFirst,
  unread = {},
  voice,
  currentUserId,
  voiceAvailable = false,
  privateUnavailable = false,
}: ChannelListProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const { isDebug, logAction } = useDebug();

  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const [addKind, setAddKind] = useState<"TEXT" | "VOICE">("TEXT");
  const [addPrivate, setAddPrivate] = useState(false);
  const [addPicked, setAddPicked] = useState<string[]>([]);
  // The form for who reads a channel: the channel it is open for, what it holds and whether the list has arrived
  const [accessId, setAccessId] = useState<string | null>(null);
  const [accessPrivate, setAccessPrivate] = useState(false);
  const [accessPicked, setAccessPicked] = useState<string[]>([]);
  const [accessState, setAccessState] = useState<"loading" | "ready" | "failed">("loading");
  const accessIdRef = useRef<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState("");
  const [topicId, setTopicId] = useState<string | null>(null);
  const [topicText, setTopicText] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // The channel whose notification choices the menu shows instead of its items
  const [notifyId, setNotifyId] = useState<string | null>(null);
  const [notifyFailed, setNotifyFailed] = useState(false);
  const [notifyBusy, setNotifyBusy] = useState(false);
  const { settings: notifySettings, set: setNotify } = useServerNotifications();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // The one channel link the Tab key stops at. Arrow keys move it, and it goes back to the open channel on leaving.
  const [stopId, setStopId] = useState<string | null>(null);

  const listRef = useRef<HTMLUListElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const mayAdd = isOwner || isDebug;
  const mayEdit = isOwner || isDebug;
  const mayChangeAccess = canManageAccess || isDebug;
  const tabStopId = channels.some((c) => c.id === stopId) ? stopId : (activeId ?? channels[0]?.id ?? null);

  // An open menu closes on a click or a tap outside it.
  useEffect(() => {
    if (!menuId) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.parentElement?.contains(event.target as Node)) {
        setMenuId(null);
        setConfirmDeleteId(null);
        setNotifyId(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menuId]);

  // A menu opens with its first item focused, so the keyboard can carry on from there.
  useEffect(() => {
    if (menuId) menuRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [menuId, confirmDeleteId, notifyId]);

  function closeMenu(returnFocus = false) {
    const id = menuId;
    setMenuId(null);
    setConfirmDeleteId(null);
    setNotifyId(null);
    setNotifyFailed(false);
    if (returnFocus && id) {
      listRef.current?.querySelector<HTMLElement>(`[data-channel-menu-trigger="${id}"]`)?.focus();
    }
  }

  /** One request to the channels API: logged for the debug console, refused with the server's own words. */
  async function request<T>(method: string, path: string, body: unknown, done: string, failed: string): Promise<T> {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      credentials: "include",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      if (isDebug) logAction(method, path, res.status, err(data.error || failed));
      // The names were sealed between the look and the send, and the route takes no readable one any more
      throw new Error(data.error === "sealed_name_required" ? t.sealedChannels.justSealed : data.error || failed);
    }
    if (isDebug) logAction(method, path, res.status, done);
    return data as T;
  }

  const channelsPath = `/api/servers/${serverId}/channels`;
  // A server that is not switched: its names are the one thing typed here that the server reads, and the person is told where they type it
  const nameNote = ENCRYPTED_ONLY && !sealName ? t.sealedChannels.nameReadable : null;

  /** The server cannot read sealed names, so here is where two channels are kept from having one name. */
  const refuseTaken = (name: string, ownId?: string) => {
    if (channels.some((c) => c.id !== ownId && c.name === name)) throw new Error("A channel with that name already exists");
  };

  /** A new channel as the route takes it: a plain name, or an id picked here and the name sealed for it. */
  const newChannelName = async (name: string) => {
    const seal = sealName ?? (await sealNamesFirst?.());
    if (!seal) return { name };
    refuseTaken(name);
    const id = crypto.randomUUID();
    return { id, sealedName: await seal(id, name) };
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setActionError(null);

    const validation = createChannelSchema.safeParse({ name: addName, kind: addKind });
    if (!validation.success) {
      setActionError(err(validation.error.issues[0].message));
      return;
    }

    setBusy(true);
    try {
      const { channel } = await request<{ channel: RealtimeChannel }>(
        "POST",
        channelsPath,
        { ...(await newChannelName(validation.data.name)), kind: validation.data.kind, ...(addPrivate && { isPrivate: true, userIds: guestsOf(addPicked) }) },
        t.channels.created,
        "Failed to create channel",
      );
      onChange(sortChannels([...channels.filter((c) => c.id !== channel.id), channel]));
      setAdding(false);
      setAddName("");
      setAddPrivate(false);
      setAddPicked([]);
      setAddKind("TEXT");
      router.push(pathTo(lang, "channel", { id: serverId, channelId: channel.id }));
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to create channel"));
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (event: React.FormEvent, channel: RealtimeChannel) => {
    event.preventDefault();
    setActionError(null);

    const validation = createChannelSchema.safeParse({ name: renameName });
    if (!validation.success) {
      setActionError(err(validation.error.issues[0].message));
      return;
    }
    if (validation.data.name === channel.name) {
      setRenamingId(null);
      return;
    }

    setBusy(true);
    try {
      let change: { name: string } | { sealedName: string } = { name: validation.data.name };
      const seal = sealName ?? (await sealNamesFirst?.());
      if (seal) {
        refuseTaken(validation.data.name, channel.id);
        change = { sealedName: await seal(channel.id, validation.data.name) };
      }
      const { channel: renamed } = await request<{ channel: RealtimeChannel }>(
        "PATCH",
        `${channelsPath}/${channel.id}`,
        change,
        t.channels.renamed,
        "Failed to rename channel",
      );
      onChange(channels.map((c) => (c.id === renamed.id ? renamed : c)));
      setRenamingId(null);
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to rename channel"));
    } finally {
      setBusy(false);
    }
  };

  const handleTopic = async (event: React.FormEvent, channel: RealtimeChannel) => {
    event.preventDefault();
    setActionError(null);
    if (characterCount(topicText) > CHANNEL_TOPIC_MAX) {
      setActionError(err("Topic must be 120 characters or less"));
      return;
    }

    setBusy(true);
    try {
      const { channel: updated } = await request<{ channel: RealtimeChannel }>(
        "PATCH",
        `${channelsPath}/${channel.id}`,
        { topic: topicText },
        t.channels.topicSaved,
        "Failed to save the topic",
      );
      onChange(channels.map((c) => (c.id === updated.id ? updated : c)));
      setTopicId(null);
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to save the topic"));
    } finally {
      setBusy(false);
    }
  };

  /** The picked people who are still guests of the server: the only ones a list can hold. */
  const guestsOf = (ids: readonly string[]) => ids.filter((id) => members.some((m) => m.id === id) && (roles[id] ?? "GUEST") === "GUEST");

  const openAccess = (channel: RealtimeChannel) => {
    closeMenu();
    setActionError(null);
    setAccessId(channel.id);
    accessIdRef.current = channel.id;
    setAccessPrivate(channel.isPrivate);
    setAccessPicked([]);
    setAccessState("loading");
    request<{ isPrivate: boolean; userIds: string[] }>("GET", `${channelsPath}/${channel.id}/members`, undefined, t.channels.access, "Failed to load the list")
      .then((data) => {
        if (accessIdRef.current !== channel.id) return;
        setAccessPicked(data.userIds);
        setAccessState("ready");
      })
      .catch(() => {
        if (accessIdRef.current === channel.id) setAccessState("failed");
      });
  };

  const closeAccess = () => {
    accessIdRef.current = null;
    setAccessId(null);
  };

  const handleAccess = async (event: React.FormEvent, channel: RealtimeChannel) => {
    event.preventDefault();
    setActionError(null);

    setBusy(true);
    try {
      const { channel: updated } = await request<{ channel: RealtimeChannel }>(
        "PATCH",
        `${channelsPath}/${channel.id}`,
        { isPrivate: accessPrivate, ...(accessPrivate && { userIds: guestsOf(accessPicked) }) },
        t.channels.accessSaved,
        "Failed to save who can read the channel",
      );
      onChange(channels.map((c) => (c.id === updated.id ? updated : c)));
      closeAccess();
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to save who can read the channel"));
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (channel: RealtimeChannel, place: number) => {
    closeMenu(true);
    setActionError(null);
    setBusy(true);
    try {
      await request<{ channel: RealtimeChannel }>(
        "PATCH",
        `${channelsPath}/${channel.id}`,
        { position: place },
        t.channels.moved,
        "Failed to move channel",
      );
      onChange(moveChannel(channels, channel.id, place));
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to move channel"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (channel: RealtimeChannel) => {
    closeMenu();
    setActionError(null);
    setBusy(true);
    try {
      await request<{ success: boolean }>(
        "DELETE",
        `${channelsPath}/${channel.id}`,
        undefined,
        t.channels.deleted,
        "Failed to delete channel",
      );
      onChange(channels.filter((c) => c.id !== channel.id));
    } catch (error) {
      setActionError(err(error instanceof Error ? error.message : "Failed to delete channel"));
    } finally {
      setBusy(false);
    }
  };

  /** Up and down move the focus between the channels, Home and End go to the ends. Alt is the workspace's own: it opens one. */
  const handleListKeys = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    if (!target.matches("a[data-channel-link]")) return;
    const links = [...event.currentTarget.querySelectorAll<HTMLElement>("a[data-channel-link]")];
    const at = links.indexOf(target);
    const to =
      event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? links.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    links[Math.max(0, Math.min(to, links.length - 1))]?.focus();
  };

  /** Up and down walk the menu's items, Escape closes it and gives the focus back to the button that opened it. */
  const handleMenuKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const at = items.indexOf(event.target as HTMLElement);
    const to = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[to]?.focus();
  };

  const blocked = (allowed: boolean) => (isDebug && !isOwner && !allowed ? t.members.blocked : undefined);

  return (
    <nav className="channel-nav" aria-label={t.channels.title}>
      <div className="channel-nav-head">
        <h2 className="channel-nav-title">
          {t.channels.title} <span className="count">{channels.length}</span>
        </h2>
        {mayAdd && (
          <button
            ref={addButtonRef}
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => {
              setAdding((open) => !open);
              setActionError(null);
              setAddName("");
              setAddPrivate(false);
              setAddPicked([]);
            }}
            aria-expanded={adding}
            aria-label={t.channels.add}
            title={blocked(false) ?? t.channels.add}
          >
            <Icon name="plus" />
          </button>
        )}
      </div>

      {actionError && (
        <p className="inline-error" role="alert">
          {actionError}
        </p>
      )}

      {adding && (
        <form className="channel-form" onSubmit={handleCreate}>
          <label className="sr-only" htmlFor="new-channel-name">
            {t.channels.nameLabel}
          </label>
          <div className="channel-field">
            <span className="channel-hash" aria-hidden="true">
              #
            </span>
            <input
              id="new-channel-name"
              type="text"
              className="input-sm"
              data-channel-field
              value={addName}
              onChange={(e) => setAddName(typedChannelName(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setAdding(false);
                  setActionError(null);
                  addButtonRef.current?.focus();
                }
              }}
              placeholder={t.channels.namePlaceholder}
              maxLength={40}
              autoComplete="off"
              autoFocus
              aria-describedby="new-channel-hint"
            />
          </div>
          <p className="channel-hint" id="new-channel-hint">
            {t.channels.nameHint}
            {nameNote && ` ${nameNote}`}
          </p>
          {voiceAvailable && (
            <fieldset className="channel-kind">
              <legend className="sr-only">{t.channels.kindLabel}</legend>
              {(["TEXT", "VOICE"] as const).map((kind) => (
                <label key={kind} className={`channel-kind-option${addKind === kind ? " is-selected" : ""}`}>
                  <input type="radio" name="new-channel-kind" value={kind} checked={addKind === kind} onChange={() => setAddKind(kind)} />
                  <Icon name={kind === "VOICE" ? "volume" : "message"} size={14} />
                  <span>{kind === "VOICE" ? t.channels.kindVoice : t.channels.kindText}</span>
                </label>
              ))}
            </fieldset>
          )}
          <ChannelAccessFields
            idPrefix="new-channel"
            isPrivate={addPrivate}
            onPrivateChange={setAddPrivate}
            picked={addPicked}
            onPickedChange={setAddPicked}
            members={members}
            roles={roles}
            unavailable={privateUnavailable}
            disabled={busy}
          />

          <div className="channel-form-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(false)}>
              {t.channels.cancel}
            </button>
            <button type="submit" className="btn btn-sm" disabled={busy || !addName.trim()}>
              {busy ? t.channels.creating : t.channels.create}
            </button>
          </div>
        </form>
      )}

      <ul
        ref={listRef}
        className="channel-list"
        onKeyDown={handleListKeys}
        onBlur={(event) => {
          // Leaving the list puts the Tab stop back on the open channel.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setStopId(null);
        }}
      >
        {channels.map((channel, index) => {
          const isActive = channel.id === activeId;
          const isRenaming = renamingId === channel.id;
          const isEditingTopic = topicId === channel.id;
          const isEditingAccess = accessId === channel.id;
          const isMenuOpen = menuId === channel.id;
          const isStop = channel.id === tabStopId;
          const isFirst = index === 0;
          const isLast = index === channels.length - 1;
          const isOnly = channels.length === 1;
          const state = unread[channel.id];
          const isUnread = !!state && (state.unread || state.mentions > 0);
          const level = levelOfChannel(notifySettings, channel.id);
          const isVoice = channel.kind === "VOICE";
          const roster = isVoice && voice ? participantsIn(voice, channel.id) : [];

          return (
            <li
              key={channel.id}
              className={`channel-item${isActive ? " is-active" : ""}${isMenuOpen ? " menu-open" : ""}${isUnread ? " is-unread" : ""}${level === "MUTED" ? " is-muted" : ""}${isVoice ? " is-voice" : ""}`}
              onFocus={() => setStopId(channel.id)}
            >
              {isRenaming ? (
                <form
                  className="channel-rename"
                  onSubmit={(e) => handleRename(e, channel)}
                  onBlur={(e) => {
                    // Clicking or tabbing away from the form gives the rename up.
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setRenamingId(null);
                  }}
                >
                  <span className="channel-hash" aria-hidden="true">
                    #
                  </span>
                  <input
                    type="text"
                    className="input-sm"
                    data-channel-field
                    aria-label={t.channels.renameLabel(channel.name)}
                    aria-describedby={nameNote ? "rename-channel-note" : undefined}
                    value={renameName}
                    onChange={(e) => setRenameName(typedChannelName(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setRenamingId(null);
                        setActionError(null);
                      }
                    }}
                    maxLength={40}
                    autoComplete="off"
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button type="submit" className="btn btn-sm" disabled={busy || !renameName.trim()}>
                    {t.channels.save}
                  </button>
                  {nameNote && (
                    <p className="channel-hint" id="rename-channel-note">
                      {nameNote}
                    </p>
                  )}
                </form>
              ) : isEditingTopic ? (
                <form
                  className="channel-topic-form"
                  onSubmit={(e) => handleTopic(e, channel)}
                  onBlur={(e) => {
                    // Clicking or tabbing away from the form gives the edit up.
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTopicId(null);
                  }}
                >
                  <input
                    type="text"
                    className="input-sm"
                    data-channel-field
                    aria-label={t.channels.topicInput(channel.name)}
                    placeholder={t.channels.topicPlaceholder}
                    value={topicText}
                    onChange={(e) => setTopicText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setTopicId(null);
                        setActionError(null);
                      }
                    }}
                    autoComplete="off"
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <span className={`channel-topic-count${characterCount(topicText) > CHANNEL_TOPIC_MAX ? " is-over" : ""}`}>
                    {t.channels.topicCount(characterCount(topicText), CHANNEL_TOPIC_MAX)}
                  </span>
                  <button type="submit" className="btn btn-sm" disabled={busy || characterCount(topicText) > CHANNEL_TOPIC_MAX}>
                    {t.channels.save}
                  </button>
                </form>
              ) : isEditingAccess ? (
                <form
                  className="channel-access-form"
                  onSubmit={(e) => handleAccess(e, channel)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeAccess();
                      setActionError(null);
                    }
                  }}
                >
                  <p className="channel-access-title">{t.channels.accessTitle(channel.name)}</p>
                  {accessState === "loading" && <p className="channel-hint">{t.channels.accessLoading}</p>}
                  {accessState === "failed" && (
                    <p className="inline-error" role="alert">
                      {t.channels.accessLoadFailed}
                    </p>
                  )}
                  {accessState === "ready" && (
                    <ChannelAccessFields
                      idPrefix={`access-${channel.id}`}
                      channelName={channel.name}
                      isPrivate={accessPrivate}
                      onPrivateChange={setAccessPrivate}
                      picked={accessPicked}
                      onPickedChange={setAccessPicked}
                      members={members}
                      roles={roles}
                      lockedPublic={!channel.isPrivate && channels.filter((c) => !c.isPrivate).length === 1}
                      unavailable={privateUnavailable && !channel.isPrivate}
                      disabled={busy}
                    />
                  )}
                  <div className="channel-form-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={closeAccess}>
                      {t.channels.cancel}
                    </button>
                    <button type="submit" className="btn btn-sm" disabled={busy || accessState !== "ready"}>
                      {t.channels.save}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <Link
                    href={pathTo(lang, "channel", { id: serverId, channelId: channel.id })}
                    prefetch={false}
                    className="channel-link"
                    aria-current={isActive ? "page" : undefined}
                    tabIndex={isStop ? 0 : -1}
                    data-channel-link
                    data-channel-id={channel.id}
                  >
                    {isVoice ? (
                      <span className="channel-hash channel-voice-icon" aria-hidden="true">
                        <Icon name="volume" size={14} />
                      </span>
                    ) : (
                      <span className="channel-hash" aria-hidden="true">
                        #
                      </span>
                    )}
                    <span className="channel-name">{channel.name}</span>
                    {isVoice && <span className="sr-only">, {t.channels.kindVoice}</span>}
                    {channel.isPrivate && (
                      <>
                        <span className="channel-lock" aria-hidden="true">
                          <Icon name="lock" size={12} />
                        </span>
                        <span className="sr-only">{t.channels.private}</span>
                      </>
                    )}
                    {level !== "ALL" && (
                      <>
                        <span className="channel-level" aria-hidden="true">
                          <Icon name={level === "MUTED" ? "bell-off" : "bell"} size={12} />
                        </span>
                        <span className="sr-only">{level === "MUTED" ? t.notifications.mutedChannel : t.notifications.mentionsOnlyChannel}</span>
                      </>
                    )}
                    {isUnread && (
                      <>
                        {state.unread && <span className="unread-dot" aria-hidden="true" />}
                        {state.mentions > 0 && (
                          <span className="mention-badge" aria-hidden="true">
                            {state.mentions}
                          </span>
                        )}
                        <span className="sr-only">
                          {state.unread ? t.unread.channel : ""}
                          {state.unread && state.mentions > 0 ? ", " : ""}
                          {state.mentions > 0 ? t.unread.mentions(state.mentions) : ""}
                        </span>
                      </>
                    )}
                  </Link>

                  {/* Every member has the menu: it holds their own notification setting, and for the owner and a moderator the rest */}
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon channel-menu-trigger"
                    onClick={() => (isMenuOpen ? closeMenu() : (setMenuId(channel.id), setConfirmDeleteId(null), setNotifyId(null)))}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    aria-label={t.channels.menu(channel.name)}
                    title={blocked(false)}
                    tabIndex={isStop ? 0 : -1}
                    data-channel-menu-trigger={channel.id}
                  >
                    <Icon name="more" />
                  </button>

                  {isMenuOpen && (
                    <div
                      ref={menuRef}
                      className={`channel-menu${notifyId === channel.id ? " is-notify" : ""}`}
                      role="menu"
                      aria-label={t.channels.menu(channel.name)}
                      onKeyDown={handleMenuKeys}
                    >
                      {notifyId === channel.id ? (
                        <>
                          <button type="button" role="menuitem" className="channel-menu-item channel-menu-back" onClick={() => setNotifyId(null)}>
                            {t.notifications.back}
                          </button>
                          <NotificationChoices
                            role="menuitemradio"
                            label={t.notifications.channelGroup(channel.name)}
                            value={notifySettings.channels[channel.id] ?? null}
                            inherit={{ level: notifySettings.server ?? "ALL" }}
                            busy={notifyBusy}
                            onPick={async (level) => {
                              setNotifyBusy(true);
                              setNotifyFailed(false);
                              const saved = await setNotify(channel.id, level);
                              setNotifyBusy(false);
                              if (saved) closeMenu(true);
                              else setNotifyFailed(true);
                            }}
                          />
                          {notifyFailed && (
                            <p className="inline-error" role="alert">
                              {t.notifications.saveFailed}
                            </p>
                          )}
                        </>
                      ) : confirmDeleteId === channel.id ? (
                        <div className="channel-menu-confirm">
                          <button type="button" role="menuitem" className="btn btn-ghost btn-sm" onClick={() => setConfirmDeleteId(null)}>
                            {t.channels.keep}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="btn btn-sm btn-danger"
                            onClick={() => handleDelete(channel)}
                            disabled={busy}
                          >
                            {t.channels.deleteName(channel.name)}
                          </button>
                        </div>
                      ) : (
                        <>
                          <button type="button" role="menuitem" className="channel-menu-item" onClick={() => setNotifyId(channel.id)}>
                            {t.notifications.menuItemCurrent(t.notifications.levels[levelOfChannel(notifySettings, channel.id)])}
                          </button>
                          {mayEdit && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                className="channel-menu-item"
                                onClick={() => {
                                  closeMenu();
                                  setActionError(null);
                                  setRenamingId(channel.id);
                                  setRenameName(channel.name);
                                }}
                              >
                                {t.channels.rename}
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="channel-menu-item"
                                onClick={() => {
                                  closeMenu();
                                  setActionError(null);
                                  setTopicId(channel.id);
                                  setTopicText(channel.topic ?? "");
                                }}
                              >
                                {channel.topic ? t.channels.editTopic : t.channels.setTopic}
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="channel-menu-item"
                                disabled={isFirst && !isDebug}
                                onClick={() => handleMove(channel, index - 1)}
                              >
                                {t.channels.moveUp}
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="channel-menu-item"
                                disabled={isLast && !isDebug}
                                onClick={() => handleMove(channel, index + 1)}
                              >
                                {t.channels.moveDown}
                              </button>
                            </>
                          )}
                          {mayChangeAccess && (
                            <button type="button" role="menuitem" className="channel-menu-item" onClick={() => openAccess(channel)}>
                              {t.channels.access}
                            </button>
                          )}
                          {mayEdit && (
                            <button
                              type="button"
                              role="menuitem"
                              className="channel-menu-item is-danger"
                              disabled={isOnly && !isDebug}
                              title={isOnly ? t.channels.onlyChannel : undefined}
                              onClick={() => setConfirmDeleteId(channel.id)}
                            >
                              {t.channels.delete}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </>
              )}

              {roster.length > 0 && voice && (
                <ul className="voice-roster" aria-label={t.voice.roster(channel.name)}>
                  {roster.map((person) => (
                    <VoiceMember
                      key={person.userId}
                      person={person}
                      user={members.find((m) => m.id === person.userId)}
                      speaking={Boolean(voice.speaking[person.userId])}
                      isSelf={person.userId === currentUserId}
                      compact
                    />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      <p className="channel-shortcut">{t.channels.moveHint}</p>
    </nav>
  );
}
