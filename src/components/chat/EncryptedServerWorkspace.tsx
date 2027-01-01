"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ServerWorkspace, { type ServerWorkspaceProps } from "./ServerWorkspace";
import BuildWarnings, { type NamedBuildWarning } from "./BuildWarnings";
import { ConfirmOwner, GroupPeopleNote, PeopleToLetIn, useShowGroup, type GroupView } from "./GroupPeople";
import ClosedNamesNote from "./ClosedNamesNote";
import DeviceWaitingNote from "./DeviceWaitingNote";
import RefusedChangeNote from "./RefusedChangeNote";
import RestartNotes, { type Restarted } from "./RestartNotes";
import { rememberServerName, SealedServerName } from "./SealedNames";
import type { ClientMessage } from "./ChatContainer";
import type { SearchHit, SearchState } from "./MessageSearch";
import type { SealedChannels, SealedListed, SealedServer } from "./sealed";
import { useDirect, type DirectSignal } from "@/components/direct/DirectProvider";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
import Icon from "@/components/Icon";
import IdentitySetup from "@/components/e2ee/IdentitySetup";
import type { IdentityEvent, Subscribe } from "@/components/e2ee/types";
import { useWaitingDevices } from "@/components/e2ee/useWaitingDevices";
import { useI18n } from "@/i18n/I18nProvider";
import { useBuildPin } from "@/lib/build-pin";
import type { ChannelMessageView } from "@/lib/e2ee/channels";
import type { Delivered } from "@/lib/e2ee/engine";
import type { Applicant, ShownPerson } from "@/lib/e2ee/people";
import { letPersonIn } from "@/lib/let-in";
import { madeHere, toldMadeHere } from "@/lib/made-here";
import { PRIVATE_CHANNEL_CLOSED } from "@/lib/private-channel-block";
import { onRemoval } from "@/lib/removal-word";
import { readyToName, renewServerNames, sealNewServer } from "@/lib/server-names";
import { readServerGroup } from "@/lib/server-read";
import { pathTo } from "@/site/routes";
import type { PublicUser } from "@/lib/public-user";
import type { ReplyQuote } from "@/lib/reply";
import { MIN_QUERY_LENGTH, SNIPPET_ELLIPSIS, snippetSource, type SnippetPart } from "@/lib/search";
import { filesOnMessage, fileRefs, sealedUpload, useOpenedFiles } from "./sealedAttachments";
import type { VoiceDevice, VoiceKeySignal, VoiceKeySource, VoiceRefusal } from "@/lib/voice/types";

/** The messages a page of the open channel holds before an older one is asked for. */
const PAGE = 100;
/** How many hits a page of the search shows. */
const SEARCH_PAGE = 25;
/** The width of a snippet: the characters kept before and after the first match. */
const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 90;

type Standing = "opening" | "ready" | "waiting" | "joining" | "failed";

/** Runs the work when what was put in the queue before it is done, however that ended. */
function inTurn<T>(queue: { current: Promise<unknown> }, work: () => Promise<T>): Promise<T> {
  const next = queue.current.then(work, work);
  queue.current = next.catch(() => undefined);
  return next;
}

const lower = (value: string) => value.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();

/** The snippet of a message for a query: the text around the first matched word, matched words marked, an ellipsis where it is cut. */
export function snippetOf(text: string, query: string): SnippetPart[] {
  const source = snippetSource(text);
  const terms = lower(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // The words are found on the source with accents kept and compared without them, so a match marks the characters the person sees
  const words = [...source.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length, folded: lower(m[0]) }));
  const last = terms[terms.length - 1];
  const hit = (folded: string) => terms.slice(0, -1).includes(folded) || (last !== undefined && folded.startsWith(last));
  const matched = words.filter((w) => hit(w.folded));
  if (matched.length === 0) return [{ text: source.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER) + (source.length > SNIPPET_BEFORE + SNIPPET_AFTER ? SNIPPET_ELLIPSIS : ""), match: false }];
  const from = Math.max(0, matched[0].start - SNIPPET_BEFORE);
  const to = Math.min(source.length, matched[0].start + SNIPPET_AFTER);
  const parts: SnippetPart[] = [];
  let at = from;
  for (const w of matched) {
    if (w.start < from || w.end > to) continue;
    if (w.start > at) parts.push({ text: source.slice(at, w.start), match: false });
    parts.push({ text: source.slice(w.start, w.end), match: true });
    at = w.end;
  }
  if (at < to) parts.push({ text: source.slice(at, to), match: false });
  if (from > 0) parts.unshift({ text: SNIPPET_ELLIPSIS, match: false });
  if (to < source.length) parts.push({ text: SNIPPET_ELLIPSIS, match: false });
  return parts;
}

/** The start of a day in the viewer's own zone, as an instant (a date field's value is YYYY-MM-DD). */
function startOfDay(date: string, plusDays = 0): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d + plusDays).getTime();
}

/**
 * The channel pages of a server while the encryption switch is on. The page is the shared workspace (ServerWorkspace: the channel
 * list, the members, voice, the composer and the message list); what feeds it is the person's own device (`E2eeClient.channels`): the
 * server's one group carries every public channel, each message is signed ciphertext the server cannot read, and the device opens it,
 * counts what is unread and which messages mention the person, and searches the decrypted text. Until the device is ready the chat
 * panel holds the identity screens; until it is in the server's group, a note says why.
 *
 * Each client also tells the group which build it runs (the pin of the chat origin's service worker) and warns when a member's
 * differs from its own (src/lib/e2ee/builds.ts); that rides the same messages and the same events.
 *
 * The server's group reaches every member, so for now a private channel takes nothing from here: no message, edit, new reaction
 * or file is sent in one, what arrives for one is dropped, and search and unread answer from the channels the person may read.
 *
 * A server made while the encryption is on has its names readable until its owner's device seals them: once that device is in the
 * group, the page switches a server with no history by itself (`sealNewServer`, lib/server-names.ts), and tries again at the next
 * open or reconnect if it could not.
 *
 * What the server says of the encryption is held against what this device knows. An answer that calls the chat unencrypted
 * (`saysOpen`), or that gives a readable name to a server whose sealed name this device has opened, stops the composer with a
 * sentence, and no name is sent readable.
 *
 * Who is in the group is read from the device's own tree and never from the server's member list: a note says when the two differ, and
 * the member panel shows who the group holds (GroupPeople.tsx). Nobody enters on the server's word (src/lib/e2ee/admission.ts): an
 * owner or a moderator is told here of members whom nobody has let in, each with the press that does.
 *
 * A message the group cannot take yet (a removal is owed that this device could not commit) is drawn as waiting, never as sent.
 *
 * A change to the group that this device refuses (src/lib/e2ee/changes.ts) leaves it where it was: a note says so and offers the
 * owner the restart.
 *
 * When the server's owner restarts the encrypted group (`e2ee.group.restarted`, or found out after a reconnect), the page opens
 * it again: the device reads what the closed group still holds and moves to the new one, and a note says that it happened.
 *
 * The keys of the server's calls come from here too (`sealed.voice`): the call's key for the group's epoch now, and a word to the
 * call whenever the stream or the group says it may be another.
 *
 * Nothing here polls: the person's stream says that a message was stored in a group (`e2ee.message`, with its ciphertext, so a
 * device that is up to date asks the server nothing: lib/server-read.ts), that a key log changed (`e2ee.keys.changed`), that a
 * device asked into the group (`e2ee.join.requested`, answered by an owner's or a moderator's device), that a member was approved
 * (`e2ee.join.approved`) or that this person's device was added to the group (`e2ee.join.admitted`), and each is answered once.
 */
export default function EncryptedServerWorkspace({ serverNameSealed = null, saysOpen = false, ...props }: ServerWorkspaceProps & {
  /** The server's name sealed on a member's device (base64url), present once the owner switched the server; the name the header shows is this, opened here. */
  serverNameSealed?: string | null;
  /** The server's answer calls this chat unencrypted, on a page that is only ever drawn for an encrypted one. */
  saysOpen?: boolean;
}) {
  const { serverId, currentMember, initialMembers, initialRoles = {}, initialChannels } = props;
  const { lang, t } = useI18n();
  const router = useRouter();
  const direct = useDirect();
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const [ready, setReady] = useState(false);
  const [standing, setStanding] = useState<Standing>("opening");
  // The server's own name as this device opened it (null while it holds no name key for it)
  const [serverName, setServerName] = useState<string | null>(null);
  // Whether this device has opened a sealed name of this server, asked while the server sends a readable one; null until it has answered
  const [wasSealed, setWasSealed] = useState<boolean | null>(null);
  // The group the name key was sent into when this page opened it
  const published = useRef<string | null>(null);
  const [restarts, setRestarts] = useState<Restarted[]>([]);
  // The device would not apply a change to the group (lib/e2ee/changes.ts)
  const [refused, setRefused] = useState(false);
  // Who the group holds, from the device's own tree, and the members an owner or a moderator has still to decide about
  const [inside, setInside] = useState<{ people: ShownPerson[]; held: boolean; removing: number; dropping: boolean; members: PublicUser[] } | null>(null);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  // The build this client runs, as the service worker pinned it, and the members whose reported build does not match it
  const pin = useBuildPin();
  const pinRef = useRef(pin);
  const [buildWarnings, setBuildWarnings] = useState<NamedBuildWarning[]>([]);

  // The device's state is read once it is open, from an external system
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (client) setReady(client.state === "ready");
  }, [client]);

  useEffect(() => {
    if (!client || serverNameSealed) return;
    let live = true;
    client.names.wasSealed(serverId).then(
      (before) => live && setWasSealed(before),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, serverId, serverNameSealed]);
  const nameHolds = !saysOpen && (!!serverNameSealed || wasSealed === false);
  const stopped = saysOpen ? t.sealedChannels.saysOpen : !serverNameSealed && wasSealed ? t.sealedChannels.nameNoLongerSealed : null;

  // What the adapter shows an author, a quote and a hit as: the page's own lists, pushed in by the workspace as they change
  const people = useRef({
    members: initialMembers as PublicUser[],
    roles: initialRoles as Record<string, string>,
    channels: initialChannels.map((c) => ({ id: c.id, name: c.name, isPrivate: c.isPrivate })),
  });
  /** Who wrote each message the device has shown, so a reply's quote can name its original's author. */
  const authors = useRef(new Map<string, string>());
  const listeners = useRef(new Set<() => void>());
  const groupId = useRef<string | null>(null);
  const viewerId = currentMember.user.id;

  const userOf = useCallback(
    (id: string): PublicUser => {
      if (id === viewerId) return currentMember.user;
      return people.current.members.find((m) => m.id === id) ?? { id, name: t.chat.deletedUser, avatarId: null };
    },
    [viewerId, currentMember.user, t.chat.deletedUser],
  );

  /**
   * The roles of the people who are members now. A person who has left has none, whatever this page held for them, so their
   * messages are an owner's or a moderator's to take away.
   */
  const rolesNow = useCallback(
    (): Record<string, string> => ({ [viewerId]: currentMember.role, ...Object.fromEntries(people.current.members.map((m) => [m.id, people.current.roles[m.id] ?? "GUEST"])) }),
    [viewerId, currentMember.role],
  );

  /** One decrypted message in the shape the shared list draws. */
  const toClient = useCallback(
    (view: ChannelMessageView): ClientMessage => {
      authors.current.set(view.id, view.from);
      const author = userOf(view.from);
      const at = new Date(view.at).toISOString();
      const quoteOf = view.replyTo ? authors.current.get(view.replyTo.id) : undefined;
      const replyTo: ReplyQuote | null = view.replyTo ? { id: view.replyTo.id, excerpt: view.replyTo.excerpt, author: quoteOf ? userOf(quoteOf) : null } : null;
      return {
        id: view.id,
        clientId: view.id,
        content: view.text,
        sentAt: at,
        sequence: view.seq,
        status: view.waiting ? "WAITING" : "SENT",
        serverId,
        channelId: view.channelId,
        member: { id: author.id, role: rolesNow()[author.id] ?? "GUEST", user: author },
        author,
        createdAt: at,
        replyToId: view.replyTo?.id ?? null,
        replyTo,
        replyToDeleted: false,
        editedAt: view.edited ? at : null,
        reactions: view.reactions.map((r) => ({ emoji: r.emoji, count: r.count, users: r.people.map(userOf) })),
        attachments: filesOnMessage(view.id, view.files),
      };
    },
    [serverId, userOf, rolesNow],
  );

  // One thing at a time on the device's side: a read that crosses another read or a send would only do the same work twice
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serial = useCallback(<T,>(work: () => Promise<T>): Promise<T> => inTurn(queue, work), []);
  // A read of the group acknowledges what it holds in several steps, and making a call's key takes in more of it: never both at once.
  // The key does not wait in the queue above, where an upload may stand before it
  const groupReads = useRef<Promise<unknown>>(Promise.resolve());

  const notify = useCallback(() => {
    for (const listener of [...listeners.current]) listener();
  }, []);

  /**
   * The name key the group's admins sent (a signed message in the server's group, accepted only from an admin). The key is taken
   * whether or not this page knows yet that the server is sealed: reading the channels acknowledges every message of the group, so a
   * key that arrived before the page heard of the switch (the owner sends it just before and just after) would be dropped and never
   * read again. A failure here leaves the key as it was and answers false: the read of the channels then acknowledges nothing
   * (lib/server-read.ts), and the next event reads again.
   */
  const takeKey = useCallback(async (held = false) => {
    if (!client || !groupId.current) return true;
    try {
      await client.names.receiveKeys(groupId.current, serverId, { held });
      return true;
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to read the server's name key:", error);
      return false;
    }
  }, [client, serverId]);

  /** The server's name opened with the key this device holds, and drawn. A server that was not switched has no sealed name to open. */
  const showName = useCallback(async () => {
    if (!client || !serverNameSealed) return;
    try {
      const opened = await client.names.serverName(serverId, serverNameSealed);
      if (opened) rememberServerName(serverId, serverNameSealed, opened);
      setServerName((prev) => (prev === opened ? prev : opened));
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to open the server's name:", error);
    }
  }, [client, serverId, serverNameSealed]);

  /** The sealed channels the page last asked the names of. */
  const sealedList = useRef<SealedListed[]>([]);
  const [namesClosed, setNamesClosed] = useState(false);
  /**
   * Whether a name of this server stays closed on the owner's device, which the page then says. Asked once the group has been read:
   * before that, the key may be among what is not read yet.
   */
  const checkNames = useCallback(async () => {
    if (!client || !serverNameSealed || currentMember.role !== "OWNER") return;
    try {
      const server = await client.names.serverName(serverId, serverNameSealed);
      const channels = await client.names.channelNames(serverId, sealedList.current);
      setNamesClosed(server === null || channels.some(({ name }) => name === null));
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to check the server's names:", error);
    }
  }, [client, serverId, serverNameSealed, currentMember.role]);

  const takeNames = useCallback(async (held = false) => {
    const taken = await takeKey(held);
    await showName();
    return taken;
  }, [takeKey, showName]);

  /** An owner's or a moderator's device that holds the name key sends it into the group, for the devices in it and for ones added since. */
  const publishNameKey = useCallback(async () => {
    if (!client || !serverNameSealed || !groupId.current) return;
    try {
      if (await client.names.hasKey(serverId)) await client.names.publishKey(groupId.current, serverId);
    } catch (error) {
      // A person who may not post now sends it from a later visit
      if ((error as Error)?.message !== "closed" && (error as Error)?.name !== "PostRefusedError") console.error("Failed to send the server's name key:", error);
    }
  }, [client, serverId, serverNameSealed]);

  /**
   * The owner's device keeps the names under a key that nobody who left holds (lib/server-names.ts). Call it once the group's
   * commits are taken in. A try that fails is made again with the next event.
   */
  const renewNames = useCallback(async (held = false) => {
    if (!client || !serverNameSealed || !groupId.current || currentMember.role !== "OWNER") return;
    try {
      await renewServerNames({ serverId, groupId: groupId.current, names: client.names, held });
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to renew the server's sealed names:", error);
    }
  }, [client, serverId, serverNameSealed, currentMember.role]);

  /** Set once there is nothing more to seal from this page: it switched the server, or the server is switched already. */
  const nothingToSeal = useRef(false);
  // The same for the drawing: the page's data says it only once it has been read again
  const [sealedNow, setSealedNow] = useState(false);

  /** The owner's device seals the names of a server that is not switched yet (lib/server-names.ts). A try that fails is made again. */
  const sealNames = useCallback(async () => {
    if (!client || !groupId.current || nothingToSeal.current || stopped || serverNameSealed || currentMember.role !== "OWNER") return;
    try {
      const sealed = await sealNewServer({ serverId, groupId: groupId.current, names: client.names });
      nothingToSeal.current = true;
      setSealedNow(true);
      if (!sealed) return;
      // The header keeps the name while the page reads its data again, which now holds only the sealed one
      rememberServerName(serverId, sealed.sealedName, sealed.name);
      setServerName(sealed.name);
      router.refresh();
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to seal the server's names:", error);
    }
  }, [client, serverId, serverNameSealed, stopped, currentMember.role, router]);

  const sealChannelName = useCallback(
    async (channelId: string, name: string) => {
      try {
        if (!client) throw new Error("The device is not ready");
        // A key another device of the owner made since the last read is the one to seal with
        await serial(async () => {
          await takeKey();
          // The owner's devices that held the key are lost: a new one, or no channel could ever be named again
          if (groupId.current && currentMember.role === "OWNER" && (!(await client.names.hasKey(serverId)) || (await client.names.keyUnsent(serverId)))) await readyToName({ serverId, groupId: groupId.current, names: client.names });
        });
        return await client.names.seal(serverId, "channel", channelId, name);
      } catch {
        throw new Error(t.sealedChannels.cannotSealName);
      }
    },
    [client, serverId, serial, takeKey, currentMember.role, t],
  );
  const sealNamesFirst = useCallback(async () => {
    await serial(sealNames);
    return nothingToSeal.current ? sealChannelName : undefined;
  }, [serial, sealNames, sealChannelName]);

  /** Sends this client's pinned build into the group (nothing while there is no pin), for the other members' clients to compare. */
  const publishBuild = useCallback(async () => {
    const mine = pinRef.current;
    if (!client || !mine || !groupId.current) return;
    try {
      await client.builds.publish(groupId.current, mine);
    } catch (error) {
      // A guest of a read-only server and a person who is timed out send no report: the server refuses it as it does a message
      if ((error as Error)?.message !== "closed" && (error as Error)?.name !== "PostRefusedError") console.error("Failed to send this client's build:", error);
    }
  }, [client]);

  /** The members whose reported build does not match the one pinned here, from the reports the device has opened. */
  const checkBuilds = useCallback(async () => {
    if (!client) return;
    try {
      // A person who is no longer a member is not warned about; the others are named as the page's member list names them
      const found = (await client.builds.warnings(serverId, pinRef.current))
        .filter((w) => w.userId !== viewerId && people.current.members.some((m) => m.id === w.userId))
        .map((w): NamedBuildWarning => ({ userId: w.userId, kind: w.kind, name: userOf(w.userId).name }));
      setBuildWarnings((prev) => (JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to compare the members' builds:", error);
    }
  }, [client, serverId, viewerId, userOf]);

  /**
   * Who is in the group, read from the device. Somebody the page's member list does not have may only have joined since: the server is
   * asked for its list once more before the two are said to differ.
   */
  const checkInside = useCallback(async () => {
    if (!client || !groupId.current) return;
    try {
      const now = await client.people.inside(serverId);
      let members = [currentMember.user, ...people.current.members.filter((m) => m.id !== viewerId)];
      if (now.people.some((p) => p.userId && !members.some((m) => m.id === p.userId))) {
        const res = await fetch(`/api/servers/${serverId}/members`, { credentials: "include" });
        if (res.ok) members = ((await res.json()) as { members: { user: PublicUser }[] }).members.map((m) => m.user);
      }
      const next = { ...now, members };
      setInside((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to read who is in the server's group:", error);
    }
  }, [client, serverId, viewerId, currentMember.user]);

  /** The members nobody has let into the group, for an owner or a moderator. */
  const checkApplicants = useCallback(async () => {
    if (!client || !groupId.current || (currentMember.role !== "OWNER" && currentMember.role !== "MODERATOR")) return;
    try {
      const owner = currentMember.role === "MODERATOR" ? Object.entries(rolesNow()).find(([, role]) => role === "OWNER")?.[0] : undefined;
      setApplicants(await client.people.waiting(serverId, { members: people.current.members.map((m) => m.id), owner }));
    } catch (error) {
      if ((error as Error)?.message !== "closed") console.error("Failed to look up who waits to be let in:", error);
    }
  }, [client, serverId, currentMember.role, rolesNow]);

  // Those off the server's list are in `GroupPeopleNote`: nobody is asked to approve somebody without a name
  const listedMembers = inside?.members;
  const ownerToConfirm = applicants.find((a) => a.kind === "owner") ?? null;
  const toLetIn = useMemo(() => applicants.filter((a) => a.kind !== "owner").filter((a) => a.kind !== "inside" || !listedMembers || listedMembers.some((m) => m.id === a.userId)), [applicants, listedMembers]);

  const letIn = useCallback(async (applicant: Applicant) => {
    if (!client) return;
    try {
      await serial(() => letPersonIn({ people: client.people, serverId, applicant }));
    } finally {
      await serial(checkInside);
      await serial(checkApplicants);
    }
  }, [client, serverId, serial, checkInside, checkApplicants]);

  /** The owner's identity is the one the moderator compared: this device acts on what the owner approves, and on what is in force now. */
  const confirmOwner = useCallback(async (applicant: Applicant) => {
    if (!client) return;
    try {
      await serial(async () => {
        await client.people.approve(serverId, applicant.userId, applicant.key!);
        await client.channels.syncDevices(serverId, people.current.members.map((m) => m.id));
        await client.channels.admit(serverId);
      });
    } finally {
      await serial(checkInside);
      await serial(checkApplicants);
    }
  }, [client, serverId, serial, checkInside, checkApplicants]);

  /** Whether the device's work failed on a change it refused, which the page then says. */
  const sawRefusal = useCallback((error: unknown): boolean => {
    if ((error as Error)?.name !== "RefusedChangeError") return false;
    setRefused(true);
    return true;
  }, []);

  const voiceListeners = useRef(new Set<(signal: VoiceKeySignal) => void>());
  const tellVoice = useCallback((signal: VoiceKeySignal) => {
    for (const listener of [...voiceListeners.current]) listener(signal);
  }, []);

  /**
   * After this person removed somebody (the member list): their approval goes with them, on this device and on the others. A call is told
   * here and not by the server, which could keep still: its microphone closes, or goes on under a key the removed person does not have.
   * It waits for nothing else this page is doing, since a server can hold an answer back for as long as it likes. The device keeps the
   * removal before it asks for anything, and says so to every page (`onRemoval`).
   */
  const putOut = useCallback(async (userId: string) => {
    if (!client) return;
    const out = client.people.putOut(serverId, userId).catch((error) => {
      if (!sawRefusal(error) && (error as Error)?.message !== "closed") console.error("Failed to take a removed member out of the server's group:", error);
    });
    tellVoice({ type: "removal" });
    await out;
    tellVoice({ type: "changed" });
    await serial(async () => {
      await renewNames();
      await checkInside();
      await checkApplicants();
    });
  }, [client, serverId, serial, sawRefusal, tellVoice, renewNames, checkInside, checkApplicants]);

  const privateChannels = useCallback(() => people.current.channels.filter((c) => c.isPrivate).map((c) => c.id), []);

  /**
   * The private channels, for the reader of the group to drop what names them. What is dropped is not read again, and the page's list
   * can be behind (a channel made public while this device was away, with messages waiting), so a list that holds a private channel
   * is asked for afresh. One that holds none needs no question: no channel becomes private while this page is the one drawn.
   */
  const closedChannels = useCallback(async (): Promise<string[]> => {
    if (!people.current.channels.some((c) => c.isPrivate)) return [];
    const res = await fetch(`/api/servers/${serverId}/channels`, { credentials: "include" });
    if (!res.ok) throw new Error(`The list of channels could not be read: ${res.status}`);
    const { channels } = (await res.json()) as { channels: { id: string; isPrivate: boolean }[] };
    return channels.filter((c) => c.isPrivate).map((c) => c.id);
  }, [serverId]);

  /** Takes in what the stream carried, or what the group holds, and tells the page. */
  const receive = useCallback(async (delivered?: Delivered) => {
    if (!client) return;
    try {
      await serial(() => inTurn(groupReads, () => readServerGroup({ device: client, serverId, delivered, takeNames, privateChannels, closedChannels, renewNames, checkBuilds, roles: rolesNow })));
      notify();
      await serial(checkInside);
      await serial(checkNames);
    } catch (error) {
      // What came before a refused change was read, and is drawn
      if (sawRefusal(error)) notify();
      // A page that was left while it read closed the device under it; any other failure is read again with the next event
      else if ((error as Error)?.message !== "closed") console.error("Failed to read the server's encrypted channels:", error);
    }
  }, [client, serverId, serial, notify, takeNames, checkBuilds, privateChannels, closedChannels, renewNames, rolesNow, sawRefusal, checkInside, checkNames]);

  /** Admits the devices that asked into the group: an owner's or a moderator's page. */
  const admit = useCallback(() => {
    if (!client) return;
    // A device admitted into the group reads from its join on: the name key is sent again for it
    void serial(async () => {
      const admitted = await client.channels.admit(serverId).catch((error) => void sawRefusal(error));
      if (admitted && admitted.added.length > 0) {
        await publishNameKey();
        await publishBuild();
        await checkInside();
      }
      await checkApplicants();
    });
  }, [client, serverId, serial, sawRefusal, publishNameKey, publishBuild, checkInside, checkApplicants]);

  /** Makes the server's group or asks into it, adds the members' devices that are missing, and reads. */
  const openGroup = useCallback(async () => {
    if (!client) return;
    try {
      // A change of a key log may have passed while this page was not there to hear it
      await serial(() => client.forgetKeys());
      const closed = await closedChannels();
      const result = await serial(() => client.channels.open(serverId, { members: people.current.members.map((m) => m.id), closed, ...(madeHere(serverId) && { made: true }) }));
      toldMadeHere(serverId);
      groupId.current = result.groupId;
      setRestarts(result.restarted ?? []);
      setStanding(!result.groupId ? "waiting" : !result.joined ? "joining" : "ready");
      if (result.joined) {
        // The key first: a device that was sent it reads it before anything is drawn
        await serial(takeKey);
        // The owner's device that switched the server sends the name key once a page of it is open: members added while it was away get it
        // now. It goes before the name is drawn, so an owner who sees the names and leaves at once has already sent it; a page closed
        // earlier sends nothing, and the next page the owner opens does.
        // After a restart a moderator sends it too: the owner may be on a device that was never sent the key
        if ((currentMember.role === "OWNER" || (currentMember.role === "MODERATOR" && result.replaced)) && published.current !== result.groupId) {
          published.current = result.groupId;
          await serial(publishNameKey);
        }
        // The devices this page just admitted read from their join on, as after `e2ee.join.requested`
        if (result.admitted) await serial(publishNameKey);
        await serial(showName);
        await serial(sealNames);
        await serial(() => client.dm.syncDevices().catch(() => undefined));
        await serial(publishBuild);
        await receive();
        await serial(checkApplicants);
      }
    } catch (error) {
      if ((error as Error)?.message === "closed") return;
      if (!(error as { name?: string })?.name?.includes("SetupRequired")) console.error("Failed to open the server's encrypted channels:", error);
      setStanding("failed");
    }
  }, [client, serverId, serial, receive, takeKey, showName, publishNameKey, sealNames, publishBuild, closedChannels, checkApplicants, currentMember.role]);

  /** The group this page reads was restarted: the chat waits behind the gate while the device moves to the new one. */
  const reopen = useCallback(() => {
    groupId.current = null;
    setStanding("opening");
    // What was refused was the closed group's
    setRefused(false);
    void openGroup();
  }, [openGroup]);

  useEffect(() => {
    if (!client || !ready) return;
    // The group is opened once the device is ready: a state set after the await, from an external system
    void openGroup();
  }, [client, ready, openGroup]);

  // The stream answers the events that concern this server's group, each once
  const standingRef = useRef(standing);
  useEffect(() => {
    standingRef.current = standing;
  });

  // ---- the keys of the server's calls ----

  /** This device once it is in the group, why it cannot be in a call, or null while the page is finding out. */
  const deviceId = client?.deviceId;
  const voiceEntry = useMemo<{ self: VoiceDevice } | { refused: VoiceRefusal } | null>(() => {
    if (phase?.kind === "failed") return { refused: "needsDevice" };
    if (!client) return null;
    if (!ready) return client.state === "ready" ? null : { refused: "needsDevice" };
    if (standing === "opening") return null;
    if (standing === "ready") return { self: { userId: viewerId, deviceId: deviceId! } };
    return { refused: standing === "failed" ? "noKey" : "notInGroup" };
  }, [phase?.kind, client, deviceId, ready, standing, viewerId]);
  const voiceEntryRef = useRef(voiceEntry);
  // A call joined while the page is still opening the device holds on to `voice` from before there was one, so its functions read it here
  const voiceDevice = useRef(client);
  const voiceEntered = useRef(new Set<() => void>());
  useEffect(() => {
    voiceDevice.current = client;
    voiceEntryRef.current = voiceEntry;
    if (voiceEntry) for (const entered of [...voiceEntered.current]) entered();
    // The device came into the group, or left it for the one that takes its place
    tellVoice({ type: "changed" });
  }, [client, voiceEntry, tellVoice]);
  // A removal made on another page of this browser: a device of the person's own, or a member (lib/removal-word.ts)
  useEffect(() => onRemoval(viewerId, () => tellVoice({ type: "removal" })), [viewerId, tellVoice]);

  const voice = useMemo<VoiceKeySource>(
    () => ({
      enter: () =>
        new Promise((resolve) => {
          const entered = () => {
            if (!voiceEntryRef.current) return;
            voiceEntered.current.delete(entered);
            resolve(voiceEntryRef.current);
          };
          voiceEntered.current.add(entered);
          entered();
        }),
      key: async (channelId) => {
        const group = groupId.current;
        const device = voiceDevice.current;
        if (!device) throw new Error("The device is not open");
        if (!group || standingRef.current !== "ready") throw new Error(`This device is not in the server's group (${standingRef.current})`);
        try {
          const key = await inTurn(groupReads, () => device.voiceKey(group, channelId, serverId));
          // The answer is of a group that was closed meanwhile
          if (groupId.current !== group) throw new Error("The server's group was restarted");
          return key;
        } catch (error) {
          sawRefusal(error);
          throw error;
        }
      },
      subscribe: (listener) => {
        voiceListeners.current.add(listener);
        return () => {
          voiceListeners.current.delete(listener);
        };
      },
    }),
    [sawRefusal, serverId],
  );

  // The page hears that the server was switched (its sealed name arrives with the refreshed data): the key may be on the device already
  useEffect(() => {
    if (!client || !serverNameSealed || standingRef.current !== "ready") return;
    void serial(takeNames);
  }, [client, serverNameSealed, serial, takeNames]);

  useEffect(() => {
    if (!client || !ready) return;
    return direct.subscribe((signal: DirectSignal) => {
      if (signal.type === "connected") {
        // What was stored while the connection was down, a changed key log among it
        void serial(() => client.forgetKeys());
        tellVoice({ type: "changed" });
        if (standingRef.current === "ready") {
          void serial(sealNames);
          // A request to join may have been told while the connection was down
          if (currentMember.role === "OWNER" || currentMember.role === "MODERATOR") admit();
          // A restart may have passed with the connection down, and the closed group would go on answering
          void serial(() => client.channels.replaced(serverId)).then(
            (replaced) => (replaced ? reopen() : receive()),
            () => receive(),
          );
        } else void openGroup();
      } else if (signal.type === "e2ee.epoch") {
        if (signal.groupId === groupId.current) tellVoice({ type: "epoch", groupId: signal.groupId, epoch: signal.epoch });
      } else if (signal.type === "e2ee.message") {
        // A message says its epoch too, should the word of the commit have been lost
        if (signal.groupId === groupId.current) tellVoice({ type: "epoch", groupId: signal.groupId, epoch: signal.epoch });
        if (standingRef.current === "ready") {
          if (signal.groupId === groupId.current) void receive(signal);
          else {
            // The group of the person's own devices: what they read elsewhere is not unread here
            void serial(() => client.dm.deliverMarkers(signal)).then(
              (own) => own && notify(),
              (error) => {
                if ((error as Error)?.message !== "closed") console.error("Failed to read the markers of the other devices:", error);
              },
            );
          }
        } else if (standingRef.current === "joining" || standingRef.current === "waiting") {
          // A message in a group this device was added to since: it may be this one
          void openGroup();
        }
      } else if (signal.type === "e2ee.keys.changed") {
        void serial(() => client.forgetKeys(signal.userId)).then(() => tellVoice({ type: "changed" }), () => undefined);
      } else if (signal.type === "e2ee.device.ready") {
        // A new device of this person, approved on another page or device, can be added to their conversations now
        void serial(() => client.dm.syncDevices().catch(() => undefined));
      } else if (signal.type === "e2ee.join.requested") {
        if (signal.groupId === groupId.current) admit();
      } else if (signal.type === "e2ee.group.restarted") {
        if (signal.serverId === serverId) reopen();
      } else if (signal.type === "e2ee.join.approved") {
        if (signal.serverId === serverId) void client.requestJoinServer(serverId).catch(() => undefined).then(openGroup);
      } else if (signal.type === "e2ee.join.admitted") {
        // An admin's device added this one to the group: a page still waiting to be added opens it and reads, with no message sent
        if (signal.serverId === serverId) {
          if (standingRef.current !== "ready") void openGroup();
          else tellVoice({ type: "changed" });
        }
      } else if (signal.type === "e2ee.removal") {
        if (signal.groupId === groupId.current) {
          tellVoice({ type: "removal" });
          // Whoever's commit took the person out, this one or another admin's, is taken in here; then the names get a new key
          void serial(async () => {
            await client.applyRemovals(signal.groupId).catch(sawRefusal);
            await renewNames();
            await checkInside();
          });
        }
      }
    });
  }, [client, ready, direct, serverId, receive, openGroup, reopen, serial, notify, admit, currentMember.role, renewNames, sealNames, sawRefusal, checkInside, tellVoice]);

  // The worker pinned a build, or a new one (the person accepted an update): the group is told, and what it holds is compared again
  useEffect(() => {
    pinRef.current = pin;
    if (!client || !ready || standingRef.current !== "ready") return;
    void serial(async () => {
      await publishBuild();
      await checkBuilds();
    });
  }, [pin, client, ready, serial, publishBuild, checkBuilds]);

  // ---- the objects the shared pages are given ----

  const openFile = useOpenedFiles(
    useCallback(
      async (messageId: string, index: number) => {
        if (!client) throw new Error("The device is not ready");
        return client.channels.download(serverId, messageId, index);
      },
      [client, serverId],
    ),
  );

  const channels = useMemo<SealedChannels | null>(() => {
    if (!client) return null;
    const device = client.channels;
    /** Thrown before anything is sealed: what is sent to the server's group reaches every member. */
    const refuseClosed = (channelId: string) => {
      if (stopped) throw new Error(stopped);
      if (people.current.channels.find((c) => c.id === channelId)?.isPrivate) throw new Error(PRIVATE_CHANNEL_CLOSED);
    };
    /** An edit, a delete or a reaction that waits has not happened for the others: the list stays as it was and the person is told. */
    const mustHaveGone = (sent: { queued: boolean }) => {
      if (sent.queued) throw new Error(t.sealedChannels.changeWaiting);
    };
    /** A send, an edit, a delete or a reaction: one that fails on a refused change is said over the messages too. */
    const write = <T,>(work: () => Promise<T>): Promise<T> =>
      serial(work).catch((error) => {
        throw sawRefusal(error) ? new Error(t.sealedChannels.sendFailed) : error;
      });
    return {
      send: async (channelId, input) => {
        refuseClosed(channelId);
        const files = fileRefs(input.attachments);
        const sent = await write(() => device.send(serverId, channelId, { text: input.content, replyTo: input.replyTo?.id, ...(files.length ? { files } : {}) }));
        if (!sent.message) throw new Error(t.sealedChannels.sendFailed);
        return toClient(sent.message);
      },
      edit: async (channelId, messageId, content) => {
        refuseClosed(channelId);
        mustHaveGone(await write(() => device.edit(serverId, channelId, messageId, content)));
        const held = (await device.messages(serverId, channelId, { limit: 200 })).find((m) => m.id === messageId);
        return { content: held?.text ?? content, editedAt: new Date().toISOString() };
      },
      remove: async (channelId, messageId) => {
        mustHaveGone(await write(() => device.remove(serverId, channelId, messageId, rolesNow())));
      },
      react: async (channelId, messageId, emoji, on) => {
        // Taking a reaction back stays possible, as deleting does
        if (on) refuseClosed(channelId);
        mustHaveGone(await write(() => device.react(serverId, channelId, messageId, emoji, on)));
      },
      older: async (channelId, beforeId) => (await device.messages(serverId, channelId, { before: beforeId, limit: 50 })).map(toClient),
      upload: (channelId, file, onProgress) =>
        sealedUpload(file, onProgress, async (data) => {
          refuseClosed(channelId);
          return serial(() => device.attach(serverId, channelId, file.name, file.type, data));
        }),
      openFile,
    };
  }, [client, serverId, serial, toClient, rolesNow, t, sawRefusal, stopped, openFile]);

  const subscribeIdentity = useCallback<Subscribe>((handler) => direct.subscribe((signal) => handler(signal as IdentityEvent)), [direct]);
  const devicesWaiting = useWaitingDevices(ready ? client : null, subscribeIdentity);

  // Of the group this page reads; none while the device moves to another
  const view = useMemo<GroupView | null>(
    () =>
      client && inside && standing === "ready"
        ? {
            serverId,
            viewerId,
            ...inside,
            load: async () => (await client.people.inside(serverId, { shorts: true })).people,
            recognise: async (userId, key) => {
              await serial(() => client.people.recognise(serverId, userId, key));
              await serial(checkInside);
            },
            putOut,
          }
        : null,
    [client, inside, standing, viewerId, serverId, serial, checkInside, putOut],
  );
  useShowGroup(view);

  let gate: ReactNode = null;
  if (stopped && (!client || !ready || standing !== "ready")) {
    // Nobody is asked to set anything up for a server that says this
    gate = (
      <p className="inline-error direct-sealed-state" role="alert">
        {stopped}
      </p>
    );
  } else if (phase?.kind === "failed") {
    gate = (
      <p className="inline-error direct-sealed-state" role="alert">
        {t.sealedChannels.failed}
      </p>
    );
  } else if (!client) {
    gate = (
      <p className="direct-sealed-state" role="status">
        {t.sealedChannels.starting}
      </p>
    );
  } else if (!ready) {
    gate = <IdentitySetup client={client} subscribe={subscribeIdentity} onReady={() => setReady(true)} />;
  } else if (standing === "waiting" || standing === "joining") {
    // Nothing to press: the page opens by itself when somebody has opened the door
    gate = (
      <div className="chat-state" role="status">
        <span className="state-icon">
          <Icon name={standing === "joining" ? "users" : "lock"} size={28} />
        </span>
        <h3 className="state-title">{standing === "joining" ? t.sealedChannels.joiningTitle : t.sealedChannels.waitingTitle}</h3>
        <p className="state-text">
          {standing !== "joining" ? t.sealedChannels.waitingForAdmin : currentMember.role === "GUEST" ? t.sealedChannels.joining : t.sealedChannels.joiningAdmin}
        </p>
        {/* An owner with no other device and nobody beside them would wait for good */}
        {standing === "joining" && currentMember.role === "OWNER" && (
          <>
            <p className="state-text">{t.sealedChannels.joiningAlone}</p>
            <Link className="btn btn-secondary btn-sm" href={`${pathTo(lang, "serverSettings", { id: serverId })}#restart-heading`}>
              {t.encryptionRestart.title}
            </Link>
          </>
        )}
      </div>
    );
  } else if (standing !== "ready") {
    gate = (
      <p className={`direct-sealed-state${standing === "failed" ? " inline-error" : ""}`} role={standing === "failed" ? "alert" : "status"}>
        {standing === "opening" ? t.sealedChannels.starting : t.sealedChannels.failed}
      </p>
    );
  }

  const sealed = useMemo<SealedServer>(() => {
    // Before the device is open nothing can be read or sent, and `gate` stands in the chat's place
    const device = client?.channels ?? null;
    const refuse = async (): Promise<never> => {
      throw new Error("The device is not ready");
    };
    return {
      gate,
      stopped,
      notice: (
        <>
          <DeviceWaitingNote waiting={devicesWaiting} />
          {refused && <RefusedChangeNote serverId={serverId} owner={currentMember.role === "OWNER"} />}
          {inside && standing === "ready" && <GroupPeopleNote view={{ viewerId, ...inside }} owner={currentMember.role === "OWNER"} />}
          {/* Which server this is, by its name on this device, comes before who is let into it */}
          {nameHolds && <ConfirmOwner applicant={ownerToConfirm} nameOf={userOf} onConfirm={confirmOwner} />}
          {nameHolds && <PeopleToLetIn applicants={toLetIn} nameOf={userOf} onLetIn={letIn} />}
          {namesClosed && standing === "ready" && <ClosedNamesNote serverId={serverId} />}
          <RestartNotes serverId={serverId} restarts={restarts} />
          {buildWarnings.length > 0 && <BuildWarnings warnings={buildWarnings} />}
        </>
      ),
      names: device
        ? {
            channels: async (list: SealedListed[]) => {
              const sealedOnes = list.filter((c) => c.nameSealed);
              sealedList.current = sealedOnes;
              const opened: Record<string, string | null> = {};
              if (sealedOnes.length === 0) return opened;
              for (const { channel, name } of await client!.names.channelNames(serverId, sealedOnes)) opened[channel.id] = name;
              // The note over the messages goes with the last name that is given again
              if (namesClosed) void checkNames();
              return opened;
            },
            search: async (list: SealedListed[], query: string) => (await client!.names.searchChannels(serverId, list, query)).map((c) => c.id),
          }
        : undefined,
      sealChannelName: serverNameSealed || sealedNow ? sealChannelName : undefined,
      sealNamesFirst: currentMember.role === "OWNER" ? sealNamesFirst : undefined,
      voice,
      // The functions in `channels` read refs only when they are called, not while the page draws
      // eslint-disable-next-line react-hooks/refs
      channels: channels ?? { send: refuse, edit: refuse, remove: refuse, react: refuse, older: refuse, upload: () => ({ promise: refuse(), abort: () => undefined }), openFile: refuse },
      page: async (channelId, around) => {
        if (!device) return { messages: [], hasOlder: false };
        const views = await device.messages(serverId, channelId, { limit: around ? 1_000_000 : PAGE + 1 });
        // What waits to be sent comes after the stored ones and is no part of the page's count
        const hasOlder = !around && views.filter((v) => !v.waiting).length > PAGE;
        return { messages: (hasOlder ? views.slice(1) : views).map(toClient), hasOlder };
      },
      unread: async () => (device ? (await device.unread(serverId, { readable: people.current.channels.map((c) => c.id), held: true })).channels : {}),
      markRead: async (channelId, upTo) => {
        if (device && upTo > 0) await serial(() => device.markRead(serverId, channelId, upTo).then(() => undefined));
      },
      search: async (state: SearchState, cursor) => {
        const query = state.q.trim();
        if (!device || query.length < MIN_QUERY_LENGTH) return { results: [], nextCursor: null };
        const readable = people.current.channels.map((c) => c.id);
        const found = await device.search(serverId, query, { ...(state.channel ? { channelId: state.channel } : {}), readable, limit: 10_000 });
        const after = state.after ? startOfDay(state.after) : null;
        const before = state.before ? startOfDay(state.before, 1) : null;
        const hits = found.filter(({ message }) => (!state.from || message.from === state.from) && (after === null || message.at >= after) && (before === null || message.at < before));
        const offset = Number(cursor ?? 0) || 0;
        const results: SearchHit[] = hits.slice(offset, offset + SEARCH_PAGE).map(({ message }) => ({
          message: toClient(message),
          channel: { id: message.channelId, name: people.current.channels.find((c) => c.id === message.channelId)?.name ?? "" },
          snippet: snippetOf(message.text, query),
        }));
        return { results, nextCursor: offset + SEARCH_PAGE < hits.length ? String(offset + SEARCH_PAGE) : null };
      },
      sync: (input) => {
        people.current = input;
      },
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
      // A name goes out readable only for a server this device knows of nothing else about
      ...(!serverNameSealed && (stopped || wasSealed !== false) && {
        sealChannelName: async () => {
          throw new Error(stopped ?? t.sealedChannels.nameNotChecked);
        },
      }),
    };
    // `gate` is rebuilt each render; what it shows only changes with the standing, the device and the phase
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels, client, serverId, serverNameSealed, sealedNow, sealChannelName, sealNamesFirst, toClient, serial, ready, standing, phase?.kind, buildWarnings, restarts, refused, currentMember.role, voice, stopped, wasSealed, inside, viewerId, toLetIn, ownerToConfirm, confirmOwner, userOf, letIn, nameHolds, devicesWaiting, namesClosed, checkNames]);

  return (
    <SealedServerName name={serverName}>
      <ServerWorkspace {...props} sealed={sealed} />
    </SealedServerName>
  );
}
