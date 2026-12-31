import { ApiError, isStorageRefusal, type E2eeApi, type Restarted } from "./api";
import { bare, fromB64u, parseKept, toB64u, utf8 } from "./bytes";
import type { DirectMessages, FileTransport } from "./dm";
import {
  cleanName,
  cleanText,
  decodeBody,
  encodeBody,
  excerptOf,
  MAX_FILES,
  openEnvelope,
  parseBody,
  ProtocolError,
  sealEnvelope,
  type Body,
  type FileRef,
  type Quote,
} from "./dm-protocol";
import { SearchIndex, type SearchIndexData } from "./dm-search";
import type { E2eeEngine } from "./engine";
import { decryptFile, encryptFile } from "./files";
import { DeviceNotCertifiedError, IdentityReplacedError, KeyChangedError, NotApprovedError, RefusedChangeError, SetupRequiredError } from "./errors";
import { IdentityError } from "./identity";
import { MAX_MENTIONS, tokenIds } from "@/lib/mentions";
import { outranks } from "@/lib/moderation";
import type { MemberRole } from "@prisma/client";

/**
 * The messages of a server's channels, end to end (audit 2.2.12, D-0417, D-0423). A server has one group, made of the devices of all
 * its members (`E2eeGroup` with a server and no channel), and every public channel of it is carried by that group: a message,
 * an edit, a delete, a reaction is an application message of the group whose signed body names its channel (`ch`). The server
 * keeps the ciphertext and the number the group gave it, and knows neither the channel, the sender nor the kind. Everything below
 * runs where the keys are, in the worker.
 *
 *  - Whoever may commit in the group (an owner or a moderator of the server) makes it and adds the members' devices; a member's
 *    device asks to be added and is admitted by theirs. With no admin's device in the group, another device of the same person adds it.
 *  - A person who joins a server reads nothing from before: the keys of earlier epochs are never given to a joiner.
 *  - Messages are kept on this device only, sealed, one record per server with its search index. Search and mentions are computed
 *    from the decrypted text here; the server never sees a word of either.
 *  - A delete is the author's, or follows the moderation ladder (moderation.ts): an owner takes away a moderator's or a guest's,
 *    a moderator a guest's. Who may at all is the server's list of the group's admins, read when a delete is received; which of
 *    them is the owner is the page's member list. An edit is the author's only. A reaction is anyone's own.
 *  - A message that had to wait (engine.ts, `queued`) is listed as waiting, on this device only, until the group takes it.
 *  - A file is encrypted here (files.ts), the ciphertext uploaded to the channel, and the key, name and type travel in the message.
 *  - For now the pages have no group for a private channel: what writes into one through the server's group is dropped on the way
 *    in, and search, unread and mentions answer only from the channels the page says it may read.
 *  - A read marker per channel goes to the person's own group through the direct messages' `mark`, so a second device shows what the
 *    first has read.
 */

export class ServerGroupUnavailableError extends Error {
  constructor(message = "This device is not in the server's group yet: an owner or a moderator has to add it") {
    super(message);
    this.name = "ServerGroupUnavailableError";
  }
}
export class ChannelMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelMessageError";
  }
}

export interface ChannelMessage {
  id: string;
  /** The channel the message is in, as its sender signed it. */
  ch: string;
  from: string;
  seq: number;
  /** When the server stored it (the sender's clock for one that has not been stored yet). */
  ts: number;
  text: string;
  reply?: Quote;
  files?: FileRef[];
  editedAt?: number;
  /** The people the text mentions with a `<@id>` token (at most MAX_MENTIONS), read from the decrypted text. */
  mentions: string[];
  reactions: Record<string, string[]>;
}

export interface ServerState {
  v: 1;
  serverId: string;
  groupId: string;
  /** The owners and moderators in the group, as the server last said: who may delete another person's message. */
  admins: string[];
  /** The members' roles by user id, as the page last gave them: whose message an admin may delete. */
  roles?: Record<string, string>;
  /** The group's messages up to this number have been taken in (or were not for this device). */
  applied: number;
  lastSeq: number;
  messages: Record<string, ChannelMessage>;
  deleted: string[];
  index: SearchIndexData;
  /** The numbers of this device's own messages that its cursor has not passed. */
  own?: number[];
  /** The private channels as the last read of the group named them. */
  closed?: string[];
  /** The group this device read from before the server's owner restarted it: messages that waited for it are still to go. */
  previous?: string;
}

export type ChannelEffect = "message" | "edit" | "delete" | "reaction" | "ignored";

const mentionsOf = (value: string) => tokenIds(value).slice(0, MAX_MENTIONS);

/** The bodies that name a channel: a message, an edit, a delete and a reaction. Read markers, history transfer and name keys travel in the same group and name none. */
function carriesChannel(body: Body): body is Extract<Body, { k: "msg" | "edit" | "del" | "react" }> {
  return body.k === "msg" || body.k === "edit" || body.k === "del" || body.k === "react";
}

/** Whether a body puts something into one of these channels. Taking away (a delete, a reaction taken back) does not. */
function writesInto(body: Body, closed: readonly string[]): boolean {
  if (!carriesChannel(body) || !body.ch || !closed.includes(body.ch)) return false;
  return body.k === "msg" || body.k === "edit" || (body.k === "react" && body.on);
}

/** Whether a message is in one of the channels asked for; every channel when none are named. */
const within = (message: ChannelMessage, channelIds: readonly string[] | undefined) => !channelIds || channelIds.includes(message.ch);

/**
 * The ladder for a delete. Being an admin at all is the server's word; a role the page has not given counts as the lowest the
 * server's list allows (a moderator for someone on it, a guest for anyone else), so a list that is behind lets nobody take away
 * more.
 */
function mayDelete(state: ServerState, actor: string, author: string): boolean {
  if (actor === author) return true;
  if (!state.admins.includes(actor)) return false;
  const actorRole = state.roles?.[actor] === "OWNER" ? "OWNER" : "MODERATOR";
  const authorRole = state.roles?.[author] ?? (state.admins.includes(author) ? "MODERATOR" : "GUEST");
  return outranks(actorRole, authorRole as MemberRole);
}

/**
 * Applies one signed, parsed message of a server's group. `from` is the person whose signature was checked. The rules a hostile member
 * meets: a message names its channel; an edit, a delete and a reaction act only on a message of the channel they name; an edit is
 * its author's; a delete is its author's or an admin's who is above the author; a message the device has seen, or has seen deleted, is not made again.
 * `at` is when the server stored it: a new message is shown with that time, not with the sender's clock.
 */
export function applyChannel(state: ServerState, from: string, seq: number, body: Body, index: SearchIndex, at?: number): ChannelEffect {
  if (!carriesChannel(body)) return "ignored";
  const ch = body.ch;
  if (!ch) return "ignored";
  switch (body.k) {
    case "msg": {
      if (state.messages[body.id] || state.deleted.includes(body.id)) return "ignored";
      state.messages[body.id] = {
        id: body.id,
        ch,
        from,
        seq,
        ts: at ?? body.ts,
        text: body.text,
        ...(body.reply ? { reply: body.reply } : {}),
        ...(body.files ? { files: body.files } : {}),
        mentions: mentionsOf(body.text),
        reactions: {},
      };
      index.add(body.id, body.text);
      return "message";
    }
    case "edit": {
      const target = state.messages[body.id];
      if (!target || target.ch !== ch || target.from !== from) return "ignored";
      // An edit no newer than the one the message has is an old one sent again: it does not take the text back
      if (target.editedAt !== undefined && body.ts <= target.editedAt) return "ignored";
      index.remove(target.id, target.text);
      target.text = body.text;
      target.editedAt = body.ts;
      target.mentions = mentionsOf(body.text);
      index.add(target.id, target.text);
      return "edit";
    }
    case "del": {
      const target = state.messages[body.id];
      if (!target || target.ch !== ch) return "ignored";
      if (!mayDelete(state, from, target.from)) return "ignored";
      index.remove(target.id, target.text);
      delete state.messages[body.id];
      state.deleted.push(body.id);
      return "delete";
    }
    case "react": {
      const target = state.messages[body.id];
      if (!target || target.ch !== ch) return "ignored";
      const people = target.reactions[body.emoji] ?? [];
      if (body.on === people.includes(from)) return "ignored";
      const next = body.on ? [...people, from] : people.filter((p) => p !== from);
      if (next.length === 0) delete target.reactions[body.emoji];
      else target.reactions[body.emoji] = next;
      return "reaction";
    }
  }
}

export interface ChannelMessageView {
  id: string;
  channelId: string;
  from: string;
  mine: boolean;
  seq: number;
  at: number;
  text: string;
  edited: boolean;
  replyTo: Quote | null;
  files: { index: number; name: string; type: string; size: number }[];
  /** `people` are the ids of those who reacted, in the order they did. */
  reactions: { emoji: string; count: number; mine: boolean; people: string[] }[];
  /** The text mentions this person (someone else's message). */
  mentionsMe: boolean;
  /** This person's own message that has not reached the group yet: it is on this device only. */
  waiting?: true;
}

export interface ServerUnread {
  /** Opened messages from other people after the channel's read marker, by channel. */
  channels: Record<string, { count: number; mentions: number; replies: number }>;
  /** Numbers the server holds in the group that this device has not opened: messages, edits and reactions, of any channel. */
  pending: number;
}

export interface ChannelSearchHit {
  message: ChannelMessageView;
}

export interface OpenResult {
  /** The server's group, or null when it has none yet and this person may not make it. */
  groupId: string | null;
  /** Whether this device is in the group (a new one is not until it is admitted). */
  joined: boolean;
  /** This call made the group. */
  made: boolean;
  /** Members this device did not add (nobody approved them for this group, no device, a key that changed, a device no signed list stands behind). */
  skipped: string[];
  /** No member has signed yet for which server the group is of: this device adds nobody, and nobody can be let in from it. */
  unnamed?: true;
  /** The devices that had asked to join and were added by this call. */
  admitted?: string[];
  /** The restarts by the server's owner that this person was there for. */
  restarted?: Restarted[];
  /** The group this device reads from now takes the place of one that was restarted. */
  replaced?: true;
}

/** The messages of a server's channels, on top of the engine. */
export class ChannelMessages {
  constructor(
    private engine: E2eeEngine,
    private api: E2eeApi,
    private files: FileTransport | null,
    private dm: DirectMessages,
    private clock: { now?: () => number; randomUUID?: () => string },
  ) {}

  private now() {
    return this.clock.now?.() ?? Date.now();
  }
  private uuid() {
    return (this.clock.randomUUID ?? (() => crypto.randomUUID()))();
  }

  // ---- what is kept ----

  private record = (serverId: string) => `ch:s:${serverId}`;
  private encode = (value: unknown) => utf8(JSON.stringify(value));
  private decode = <T>(bytes: Uint8Array | null): T | null => (bytes ? (parseKept(bytes) as T) : null);

  private async local(serverId: string): Promise<ServerState> {
    const state = this.decode<ServerState>(await this.engine.localRead(this.record(serverId)));
    if (!state) throw new ChannelMessageError("This server is not known to this device: open it first");
    return state;
  }
  /** Reads the server's record, changes it and writes it, under the lock. `change` must be pure (it may run on a state another tab just wrote). */
  private updateLocal<T>(serverId: string, change: (state: ServerState, index: SearchIndex) => T): Promise<T> {
    return this.engine.localUpdate(this.record(serverId), (current) => {
      const state = this.decode<ServerState>(current);
      if (!state) throw new ChannelMessageError("This server is not known to this device: open it first");
      const index = SearchIndex.from(state.index);
      const result = change(state, index);
      state.index = index.toJSON();
      return { data: this.encode(state), result };
    });
  }

  /** The group this device reads the server from. */
  async groupOf(serverId: string): Promise<string> {
    return (await this.local(serverId)).groupId;
  }

  // ---- opening a server, and the devices in its group ----

  private async inGroup(groupId: string, serverId: string): Promise<boolean> {
    await this.engine.joinWelcomesNow();
    if (!(await this.engine.groups()).some((g) => g.groupId === groupId && !g.removed)) return false;
    // A server that gives one server's group for another's would have what is written in the one read in the other
    if (!(await this.engine.belongsTo(groupId, serverId))) throw new ChannelMessageError("The server gave the group of another server");
    return true;
  }

  private static benign(error: unknown): boolean {
    return (
      error instanceof NotApprovedError ||
      error instanceof SetupRequiredError ||
      error instanceof DeviceNotCertifiedError ||
      error instanceof KeyChangedError ||
      error instanceof IdentityReplacedError ||
      error instanceof IdentityError ||
      (error instanceof ApiError && (error.status === 404 || error.status === 409))
    );
  }

  /**
   * Opens a server's channels on this device. With no group yet, an owner or a moderator's device makes it (the server refuses anyone
   * else) and adds the members' devices; anyone else is told there is none (`groupId: null`) and opens it again when an admin has
   * made it. A group that was made and never stored (a page closed half way) is finished, or replaced, by a device of the account
   * that made it. With a group this device is not in, it asks to be added (the admins are told; nothing polls) and takes its welcome
   * when it arrives. A device in the group that may commit (an owner's or a moderator's) adds the devices of members that are not in
   * it yet and were approved (admission.ts), makes the commit for whoever has left and admits the devices that asked while no page of an admin's was open
   * (`admitted`); any other device adds nothing, unless no admin has a device in the group: then the other devices of its own
   * person. `members` are the server's members' ids
   * (the page has the list). Where the group this device read from has been restarted, what it still holds is read first
   * (`closed` as in `receive`), and messages that waited for it go to the new one. `made` says that this person made the server on
   * this device just now, so that a group with somebody else in it is not the server's.
   */
  async open(serverId: string, options: { members?: string[]; closed?: string[]; made?: boolean } = {}): Promise<OpenResult> {
    if (options.made) await this.engine.madeServer(serverId);
    const me = await this.engine.whoami();
    const { groups, restarted } = await this.api.serverState(serverId, me.deviceId);
    const standing = groups.find((g) => !g.channelId);
    const told = restarted.length ? { restarted } : {};
    await this.readReplaced(serverId, standing?.groupId ?? null, me.userId, options.closed);
    let groupId = standing?.groupId ?? null;
    let made = false;
    if (!standing || (standing.unfinished && !(await this.inGroup(standing.groupId, serverId)))) {
      try {
        groupId = (await this.engine.createGroup(serverId, null, standing?.groupId)).groupId;
        made = true;
      } catch (error) {
        if (!(error instanceof ApiError) || (error.status !== 403 && error.status !== 409)) throw error;
        // 403: a member who may not make it, waits for an admin. 409: another admin's device made it first
        groupId = typeof error.body.groupId === "string" ? error.body.groupId : (await this.api.serverGroups(serverId)).find((g) => !g.channelId)?.groupId ?? null;
      }
    }
    if (!groupId) return { groupId: null, joined: false, made: false, skipped: [], ...told };
    const joined = await this.inGroup(groupId, serverId);
    if (!joined) {
      try {
        await this.engine.requestJoin(groupId);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
      }
      return { groupId, joined: false, made, skipped: [], ...told };
    }
    const kept = this.decode<ServerState>(await this.engine.localRead(this.record(serverId)));
    await this.engine.moveTo(serverId, groupId, kept?.groupId);
    // A change this device refuses stops it from committing, not from reading what it holds: `receive` says that it was refused
    const unlessRefused = <T,>(error: unknown, otherwise: T): T => {
      if (error instanceof RefusedChangeError) return otherwise;
      throw error;
    };
    if (options.members) await this.engine.forgetAbsent(groupId, options.members);
    const skipped = await this.addMissing(groupId, me.userId, options.members ?? [], false).catch((error) => unlessRefused(error, [] as string[]));
    // Catching up can have shown a member's signed word that the group is another server's
    if (!(await this.engine.belongsTo(groupId, serverId))) throw new ChannelMessageError("The server gave the group of another server");
    const state = await this.api.group(groupId);
    if ((state.pendingRemovals?.length ?? 0) > 0 && (state.admins ?? []).includes(me.userId)) await this.engine.applyRemovals(groupId).catch((error) => unlessRefused(error, null));
    const admins = state.admins ?? [];
    // A request to join that came while no page of an admin's was listening is answered now. Opening does not fail with it
    let admitted: string[] = [];
    if (admins.includes(me.userId)) {
      try {
        admitted = (await this.engine.admitPending(groupId)).added;
      } catch (error) {
        if (!(error instanceof ApiError || error instanceof RefusedChangeError)) throw error;
        console.error("Failed to admit the devices that asked to join:", error);
      }
    }
    // 0, or where the restarted group before this one stopped
    const from = state.firstSeq ?? 0;
    const { previous, followed } = await this.engine.localUpdate<{ previous?: string; followed?: boolean }>(this.record(serverId), (current) => {
      const kept = this.decode<ServerState>(current);
      if (!kept) {
        const fresh: ServerState = { v: 1, serverId, groupId: groupId!, admins, applied: from, lastSeq: from, messages: bare(), deleted: [], index: { words: {} } };
        return { data: this.encode(fresh), result: {} };
      }
      if (kept.groupId === groupId) return { data: null, result: { previous: kept.previous } };
      // A record of a group that was replaced follows the new one, with everything it holds
      return { data: this.encode({ ...kept, groupId: groupId!, admins, applied: from, lastSeq: from, own: [], previous: kept.groupId }), result: { previous: kept.groupId, followed: true } };
    });
    if (followed) await this.engine.names.groupReplaced(serverId);
    if (admins.includes(me.userId)) await this.engine.people.tell(serverId, groupId).catch((error) => unlessRefused(error, undefined));
    if (previous) await this.moveWaiting(serverId, previous, groupId, me.userId, options.closed);
    return { groupId, joined: true, made, skipped, ...((await this.engine.boundTo(groupId)) ? {} : { unnamed: true as const }), ...told, ...(admitted.length ? { admitted } : {}), ...(from ? { replaced: true as const } : {}) };
  }

  /** Whether the group this device reads the server from is no longer the standing one. */
  async replaced(serverId: string): Promise<boolean> {
    const kept = this.decode<ServerState>(await this.engine.localRead(this.record(serverId)));
    if (!kept) return false;
    return (await this.api.serverGroups(serverId)).find((g) => !g.channelId)?.groupId !== kept.groupId;
  }

  /**
   * Before the record leaves a group that is no longer the standing one: the messages, edits, deletes and reactions that group
   * still holds for this device, and the name key, are read into what the device keeps. A failure that may pass (no network,
   * a server error) is thrown, so nothing is left behind for it; what cannot be opened at all is what the restart is for.
   */
  private async readReplaced(serverId: string, standing: string | null, me: string, closed: string[] | undefined): Promise<void> {
    const kept = this.decode<ServerState>(await this.engine.localRead(this.record(serverId)));
    if (!kept || kept.groupId === standing) return;
    if (!(await this.engine.groups()).some((g) => g.groupId === kept.groupId && !g.removed)) return;
    try {
      await this.engine.readClosed(kept.groupId);
      await this.engine.names.receiveKeys(kept.groupId, serverId, { held: true });
      await this.fold(serverId, kept, me, { closed: closed ?? kept.closed });
    } catch (error) {
      const passing = error instanceof TypeError || (error instanceof ApiError && (error.status === 429 || error.status >= 500));
      if (passing) throw error;
      console.error("Failed to read what the restarted group held:", error);
    }
  }

  /** Messages that waited for the replaced group (engine.ts, `queued`) were never stored: they are sealed again for the new one. */
  private async moveWaiting(serverId: string, from: string, to: string, me: string, closed: string[] | undefined): Promise<void> {
    const waiting = await this.engine.waiting(from);
    if (waiting.length === 0) return;
    const private_ = closed ?? (await this.local(serverId)).closed ?? [];
    for (const item of waiting) {
      const body = decodeBody(openEnvelope(item.plaintext).body);
      if (carriesChannel(body) && !writesInto(body, private_)) {
        try {
          await this.took(serverId, me, body, await this.post(serverId, to, body));
        } catch (error) {
          // It stays waiting and is tried at the next open. Should it have gone after all, its id makes the second copy nothing
          console.error("Failed to move a waiting message to the server's new group:", error);
          continue;
        }
      }
      await this.engine.dropWaiting(from, [item.clientId]);
    }
  }

  /**
   * Adds the devices of people to the group: for an admin's device, every member named that is not in it (or, with `all`, every one
   * whose devices may be missing) and this person's own; for another device, this person's own, and only when no admin has a
   * device in the group (with one there, the device asks and is admitted). Answers the people it could not add.
   */
  private async addMissing(groupId: string, myUserId: string, members: string[], all: boolean): Promise<string[]> {
    const state = await this.api.group(groupId);
    const admins = state.admins ?? [];
    const admin = admins.includes(myUserId);
    const have = new Set(state.devices.map((d) => d.userId));
    const wanted = admin ? members.filter((id) => id !== myUserId && (all || !have.has(id))) : [];
    const skipped: string[] = [];
    for (const userId of admin || admins.length === 0 ? [...wanted, myUserId] : []) {
      try {
        await this.engine.addDevices(groupId, userId);
      } catch (error) {
        // The server takes no more for now: whoever is left is added when their device asks, or at the next open
        if (isStorageRefusal(error) || (error instanceof ApiError && error.status === 429)) break;
        if (!ChannelMessages.benign(error)) throw error;
        // Somebody in the group whose further devices are not this one's to add is not left out
        if (userId !== myUserId && !have.has(userId)) skipped.push(userId);
      }
    }
    return skipped;
  }

  /**
   * An owner's or a moderator's device admits the devices that asked to join the group (call it on `e2ee.join.requested`, and
   * after `open`). Answers the devices added; a device that is not an admin's adds none.
   */
  async admit(serverId: string): Promise<{ added: string[] }> {
    const conv = await this.local(serverId);
    if (!(await this.inGroup(conv.groupId, serverId))) throw new ServerGroupUnavailableError();
    const admitted = await this.engine.admitPending(conv.groupId);
    if (admitted.added.length > 0) await this.engine.people.tell(serverId, conv.groupId);
    return admitted;
  }

  /**
   * After a device was certified, or a member joined: adds what is missing (see `open`; this looks at every member's devices and not
   * only at the people who are not in the group at all) and makes the commit for devices that are owed a removal.
   */
  async syncDevices(serverId: string, members: string[]): Promise<{ skipped: string[] }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    if (!(await this.inGroup(conv.groupId, serverId))) throw new ServerGroupUnavailableError();
    const skipped = await this.addMissing(conv.groupId, me.userId, members, true);
    const state = await this.api.group(conv.groupId);
    if ((state.pendingRemovals?.length ?? 0) > 0 && (state.admins ?? []).includes(me.userId)) await this.engine.applyRemovals(conv.groupId);
    if ((state.admins ?? []).includes(me.userId)) await this.engine.people.tell(serverId, conv.groupId);
    return { skipped };
  }

  // ---- receiving ----

  /**
   * Catches up with the server's group: fetches what it holds, opens it, checks every signature, folds what is valid into the
   * channels (a message, an edit, a delete, a reaction) and drops the rest. Answers the channels that changed. Calling it twice,
   * or from two tabs, folds nothing twice. A file of this person's that someone else deleted is removed from the server.
   * `closed` names the private channels: the server's group carries the public ones only, so a message, an edit or a new
   * reaction that names one of these is dropped for good.
   *
   * With `held`, what the device already took from the live stream is read and the group is not fetched; the server is asked only
   * what a delete needs. `closed` is then the page's own list, which may be old, so a message it would drop is not dropped:
   * the answer is `behind`, and the caller reads again with a fresh list.
   *
   * With `keep`, nothing is acknowledged: something else that reads the group has not had its turn at these messages yet.
   *
   * What is acknowledged is never read again, so a name key is taken before it is, also one that came after the caller last looked
   * for keys: the answer then says `keys`, and the caller draws the names again. When it cannot be taken, nothing is acknowledged.
   *
   * `roles` are the members' roles as the page has them now, for the ladder a delete follows.
   */
  async receive(serverId: string, options: { closed?: string[]; held?: boolean; keep?: boolean; roles?: Record<string, string> } = {}): Promise<{ channels: string[]; changes: number; rejected: number; behind?: boolean; keys?: boolean }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    if (!(await this.engine.groups()).some((g) => g.groupId === conv.groupId && !g.removed)) throw new ServerGroupUnavailableError();
    if (!options.held) {
      try {
        await this.engine.receive(conv.groupId);
      } catch (error) {
        // What came before the refused change is read all the same
        if (error instanceof RefusedChangeError) await this.fold(serverId, conv, me.userId, options);
        throw error;
      }
    }
    return this.fold(serverId, conv, me.userId, options);
  }

  /** `receive`, past the fetching: what the device holds of `conv`'s group is folded into the channels. */
  private async fold(serverId: string, conv: ServerState, userId: string, options: { closed?: string[]; held?: boolean; keep?: boolean; roles?: Record<string, string> }): Promise<{ channels: string[]; changes: number; rejected: number; behind?: boolean; keys?: boolean }> {
    const me = { userId };
    const { held } = options;
    const late = await this.takeLate(serverId, conv.groupId, me.userId);
    // How far the device has come is read before the messages it holds: another tab may take one in between, and `applied` must
    // not pass a message that was not read here
    const cursor = (await this.engine.groups()).find((g) => g.groupId === conv.groupId)?.cursor ?? 0;
    const received = await this.engine.held(conv.groupId);
    const parsed: { seq: number; at?: number; from: string; content: Uint8Array; signature: Uint8Array }[] = [];
    let top = 0;
    let rejected = 0;
    for (const r of received) {
      top = Math.max(top, r.seq);
      if (r.seq <= conv.applied || !r.plaintext) {
        if (!r.plaintext) rejected++;
        continue;
      }
      try {
        const env = openEnvelope(r.plaintext);
        parsed.push({ seq: r.seq, at: r.at, from: env.userId, content: env.body, signature: env.signature });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        rejected++;
      }
    }
    const verdicts = parsed.length ? await this.engine.checkAttestations(conv.groupId, parsed.map(({ from, content, signature }) => ({ userId: from, content, signature })), { held }) : [];
    const valid: { seq: number; at?: number; from: string; body: Body }[] = [];
    let behind = false;
    parsed.forEach((p, i) => {
      if (!verdicts[i]) return void rejected++;
      try {
        const body = decodeBody(p.content);
        if (writesInto(body, options.closed ?? [])) {
          if (held) behind = true;
          return void rejected++;
        }
        valid.push({ seq: p.seq, at: p.at, from: p.from, body });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        rejected++;
      }
    });
    if (behind) return { channels: late, changes: late.length, rejected: 0, behind };
    // Who may delete whose message is read from the server's list as it is now. With `held`, a list that cannot be read leaves
    // the messages for the next read: judged by the old list, a delete could be dropped for good
    const ask = !held || valid.some((v) => v.body.k === "del" && conv.messages[v.body.id]?.from !== v.from);
    const state = ask ? this.api.group(conv.groupId) : null;
    const admins = (await (held ? state : state?.catch(() => null)))?.admins;
    // The builds the members' clients report are theirs to keep, whatever the channels do with the rest
    await this.engine.builds.take(
      serverId,
      valid.flatMap((v) => (v.body.k === "build" ? [{ userId: v.from, body: v.body }] : [])),
    );
    const touched = new Set<string>(late);
    const orphans: string[] = [];
    const changes = await this.updateLocal(serverId, (state, index) => {
      orphans.length = 0;
      if (admins) state.admins = admins;
      if (options.roles) state.roles = options.roles;
      if (!held && options.closed) state.closed = options.closed;
      let n = late.length;
      for (const v of valid) {
        if (v.seq <= state.applied) continue;
        const target = "id" in v.body ? state.messages[v.body.id] : undefined;
        const effect = applyChannel(state, v.from, v.seq, v.body, index, v.at);
        if (effect === "ignored") continue;
        n++;
        if (carriesChannel(v.body) && v.body.ch) touched.add(v.body.ch);
        // A file this person uploaded for a message that is now gone is theirs to delete from the server
        if (effect === "delete" && target?.from === me.userId) orphans.push(...(target.files ?? []).map((f) => f.id));
      }
      state.applied = Math.max(state.applied, cursor, top);
      state.lastSeq = Math.max(state.lastSeq, state.applied);
      state.own = (state.own ?? []).filter((s) => s > state.applied);
      return n;
    });
    let keys = false;
    if (top > 0 && !options.keep) {
      try {
        keys = (await this.engine.names.receiveKeys(conv.groupId, serverId, { held: true })).versions.length > 0;
        await this.engine.ack(conv.groupId, top);
      } catch (error) {
        // The messages stay on the device, so the next read finds the key
        console.error("Failed to take the name key before acknowledging the group's messages:", error);
      }
    }
    for (const id of orphans) await this.files?.remove(id).catch(() => undefined);
    return { channels: [...touched], changes, rejected, keys };
  }

  // ---- sending ----

  /**
   * Records what had to wait and has gone out since: a device cannot open its own message from the group, so the engine keeps
   * the copy for this. Answers the channel of each one recorded.
   */
  private async takeLate(serverId: string, groupId: string, me: string): Promise<string[]> {
    const late = await this.engine.sentLate(groupId);
    if (late.length === 0) return [];
    const orphans: string[] = [];
    const channels = await this.updateLocal(serverId, (state, index) => {
      orphans.length = 0;
      const touched: string[] = [];
      for (const item of late) {
        const body = decodeBody(openEnvelope(item.plaintext).body);
        state.own = [...(state.own ?? []), item.seq];
        if (!carriesChannel(body) || !body.ch) continue;
        const target = "id" in body ? state.messages[body.id] : undefined;
        if (applyChannel(state, me, item.seq, body, index, item.at) === "ignored") continue;
        touched.push(body.ch);
        if (body.k === "del" && target?.from === me) orphans.push(...(target.files ?? []).map((f) => f.id));
      }
      return touched;
    });
    await this.engine.ackLate(groupId, late.map((l) => l.clientId));
    for (const id of orphans) await this.files?.remove(id).catch(() => undefined);
    return channels;
  }

  /** This person's messages that are still waiting to go, as they will read. */
  private async waitingMessages(groupId: string, me: string): Promise<ChannelMessage[]> {
    const out: ChannelMessage[] = [];
    for (const item of await this.engine.waiting(groupId)) {
      const body = decodeBody(openEnvelope(item.plaintext).body);
      if (body.k !== "msg" || !body.ch) continue;
      out.push({ id: body.id, ch: body.ch, from: me, seq: 0, ts: body.ts, text: body.text, ...(body.reply ? { reply: body.reply } : {}), ...(body.files ? { files: body.files } : {}), mentions: mentionsOf(body.text), reactions: {} });
    }
    return out;
  }

  /** Those of one channel, marked as waiting. */
  private async waitingIn(groupId: string, channelId: string, me: string): Promise<ChannelMessageView[]> {
    return (await this.waitingMessages(groupId, me)).filter((m) => m.ch === channelId).map((m) => ({ ...this.view(m, me), waiting: true as const }));
  }

  private view(m: ChannelMessage, me: string): ChannelMessageView {
    return {
      id: m.id,
      channelId: m.ch,
      from: m.from,
      mine: m.from === me,
      seq: m.seq,
      at: m.ts,
      text: m.text,
      edited: m.editedAt !== undefined,
      replyTo: m.reply ?? null,
      files: (m.files ?? []).map((f, index) => ({ index, name: f.name, type: f.type, size: f.size })),
      reactions: Object.entries(m.reactions).map(([emoji, people]) => ({ emoji, count: people.length, mine: people.includes(me), people: [...people] })),
      mentionsMe: m.from !== me && m.mentions.includes(me),
    };
  }

  /** Signs, pads and sends a body to the server's group; answers its number, or 0 when it waits for an admin's commit. */
  private async post(serverId: string, groupId: string, body: Body, notify: string[] = []): Promise<{ seq: number; at?: number; queued: boolean }> {
    // The same checks a receiver makes: a body this device would not take is never sent
    const checked = parseBody(JSON.parse(JSON.stringify(body)));
    const bytes = encodeBody(checked);
    const { userId, signature } = await this.engine.attest(groupId, bytes);
    const sent = await this.engine.send(groupId, sealEnvelope(userId, bytes, signature), notify, undefined, serverId);
    return { seq: sent.seq, at: sent.at, queued: sent.queued === true };
  }

  /** Records a body this device sent, when it was stored (a send that waits for an admin is read back from the group instead). */
  private async took(serverId: string, me: string, body: Body, sent: { seq: number; at?: number; queued: boolean }): Promise<void> {
    if (sent.queued) return;
    // What had waited went out ahead of this one
    await this.takeLate(serverId, (await this.local(serverId)).groupId, me);
    await this.updateLocal(serverId, (state, index) => {
      applyChannel(state, me, sent.seq, body, index, sent.at);
      state.own = [...(state.own ?? []), sent.seq];
    });
  }

  /**
   * Sends a message to a channel; `files` are the references `attach` made. Answers the message as it now reads. `queued` says
   * it has not gone: a removal is owed that could not be made (engine.ts), so it waits on this device and goes with a later send
   * or read. Throws `PostRefusedError` when the server's rules refuse this person.
   */
  async send(serverId: string, channelId: string, input: { text: string; replyTo?: string; files?: FileRef[] }): Promise<{ message: ChannelMessageView | null; queued: boolean }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    const content = cleanText(input.text);
    const files = input.files ?? [];
    if (files.length > MAX_FILES) throw new ChannelMessageError(`A message holds at most ${MAX_FILES} files`);
    const target = input.replyTo ? conv.messages[input.replyTo] : undefined;
    if (input.replyTo && (!target || target.ch !== channelId)) throw new ChannelMessageError("The message replied to is not in this channel");
    const id = this.uuid();
    const body: Body = {
      k: "msg",
      id,
      ts: this.now(),
      ch: channelId,
      text: content,
      ...(target ? { reply: { id: target.id, excerpt: excerptOf(target.text) } } : {}),
      ...(files.length ? { files } : {}),
    };
    // Who a closed browser is alerted for: the people the text mentions and the author of the message replied to (the server learns
    // who, to send one content-free push, and nothing of the text)
    const notify = [...new Set([...mentionsOf(content), ...(target ? [target.from] : [])])].filter((id) => id !== me.userId);
    const sent = await this.post(serverId, conv.groupId, body, notify);
    for (const f of files) await this.files?.sent(f.id);
    await this.took(serverId, me.userId, body, sent);
    if (sent.queued) return { message: (await this.waitingIn(conv.groupId, channelId, me.userId)).find((m) => m.id === id) ?? null, queued: true };
    await this.markRead(serverId, channelId, sent.seq);
    const stored = (await this.local(serverId)).messages[id];
    return { message: stored ? this.view(stored, me.userId) : null, queued: false };
  }

  /** Changes a message of this person's own. `queued`: the change waits, as a message would (`send`). */
  async edit(serverId: string, channelId: string, messageId: string, newText: string): Promise<{ queued: boolean }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    const message = conv.messages[messageId];
    if (message?.ch !== channelId || message.from !== me.userId) throw new ChannelMessageError("Only the sender edits a message");
    // Newer than the edit it replaces, even where this device's clock is behind the one that made that edit
    const ts = Math.max(this.now(), (message.editedAt ?? 0) + 1);
    const body: Body = { k: "edit", id: messageId, ts, ch: channelId, text: cleanText(newText) };
    const sent = await this.post(serverId, conv.groupId, body);
    await this.took(serverId, me.userId, body, sent);
    return { queued: sent.queued };
  }

  /**
   * Deletes a message, here and, as a signed message, on every member's device: the sender's own, or by the ladder for an owner
   * or a moderator (`roles` as in `receive`). The ciphertext of its files is removed when they are this person's to remove.
   */
  async remove(serverId: string, channelId: string, messageId: string, roles?: Record<string, string>): Promise<{ queued: boolean }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    const message = conv.messages[messageId];
    if (message?.ch !== channelId) throw new ChannelMessageError("That message is not in this channel");
    if (message.from !== me.userId) {
      // The role is asked for now: the list kept here is as old as the last full read of the group
      const admins = (await this.api.group(conv.groupId)).admins ?? [];
      const allowed = await this.updateLocal(serverId, (state) => {
        state.admins = admins;
        if (roles) state.roles = roles;
        return mayDelete(state, me.userId, message.from);
      });
      if (!allowed) throw new ChannelMessageError("Only the sender, or an owner or a moderator above the sender, deletes a message");
    }
    const body: Body = { k: "del", id: messageId, ts: this.now(), ch: channelId };
    const sent = await this.post(serverId, conv.groupId, body);
    await this.took(serverId, me.userId, body, sent);
    // While the delete waits the others still read the message, so its files stay until it goes (`takeLate`)
    if (!sent.queued && message.from === me.userId) for (const f of message.files ?? []) await this.files?.remove(f.id).catch(() => undefined);
    return { queued: sent.queued };
  }

  /** Puts a reaction on a message, or takes this person's off. */
  async react(serverId: string, channelId: string, messageId: string, emoji: string, on = true): Promise<{ queued: boolean }> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    const message = conv.messages[messageId];
    if (message?.ch !== channelId) throw new ChannelMessageError("That message is not in this channel");
    const body: Body = { k: "react", id: messageId, ts: this.now(), ch: channelId, emoji, on };
    const sent = await this.post(serverId, conv.groupId, body);
    await this.took(serverId, me.userId, body, sent);
    return { queued: sent.queued };
  }

  // ---- files ----

  /** Encrypts a file here and uploads the ciphertext to the channel; answers the reference to put in the message (with the key). */
  async attach(serverId: string, channelId: string, name: string, type: string, data: Uint8Array): Promise<FileRef> {
    if (!this.files?.uploadToChannel) throw new ChannelMessageError("This device has no way to upload a file");
    await this.local(serverId);
    const { ciphertext, key } = await encryptFile(data);
    const id = await this.files.uploadToChannel(serverId, channelId, ciphertext);
    return { id, name: cleanName(name), type: type || "application/octet-stream", size: data.length, key: toB64u(key) };
  }

  /** Fetches and opens a file of a message. Throws `FileIntegrityError` when the stored bytes are not the ones that were sent. */
  async download(serverId: string, messageId: string, index: number): Promise<{ name: string; type: string; data: Uint8Array }> {
    if (!this.files) throw new ChannelMessageError("This device has no way to download a file");
    const state = await this.local(serverId);
    // A message that waits to be sent is on this device only, and its files open from there too
    const message = state.messages[messageId] ?? (await this.waitingMessages(state.groupId, (await this.engine.whoami()).userId)).find((m) => m.id === messageId);
    const file = message?.files?.[index];
    if (!file) throw new ChannelMessageError("That file is not on this message");
    const data = await decryptFile(await this.files.download(file.id), fromB64u(file.key), file.size);
    return { name: file.name, type: file.type, data };
  }

  // ---- reading ----

  /**
   * The messages of a channel held on this device, oldest first; `before` (a message id) and `limit` page backwards from the
   * newest. The newest page ends with this person's messages that are still waiting to go.
   */
  async messages(serverId: string, channelId: string, options: { before?: string; limit?: number } = {}): Promise<ChannelMessageView[]> {
    const me = await this.engine.whoami();
    let list = Object.values((await this.local(serverId)).messages)
      .filter((m) => m.ch === channelId)
      .sort((a, b) => a.seq - b.seq);
    if (options.before) {
      const at = list.findIndex((m) => m.id === options.before);
      if (at >= 0) list = list.slice(0, at);
    }
    const waiting = options.before ? [] : await this.waitingIn((await this.local(serverId)).groupId, channelId, me.userId);
    return [...list.slice(-(options.limit ?? 50)).map((m) => this.view(m, me.userId)), ...waiting];
  }

  /**
   * What is unread, from this device's own opened messages and read markers: per channel the messages of other people after the
   * channel's marker, and how many of them mention this person. `pending` is what the server holds that this device has not opened.
   * `readable` are the channels the person may read: no other is counted. With `held` the server is not asked what it holds, and
   * `pending` counts only what this device has heard of.
   */
  async unread(serverId: string, options: { readable?: string[]; held?: boolean } = {}): Promise<ServerUnread> {
    const me = await this.engine.whoami();
    const conv = await this.local(serverId);
    const markers = await this.dm.markers();
    const channels: ServerUnread["channels"] = bare();
    for (const m of Object.values(conv.messages)) {
      if (!within(m, options.readable) || m.from === me.userId || m.seq <= (markers[m.ch] ?? 0)) continue;
      const entry = (channels[m.ch] ??= { count: 0, mentions: 0, replies: 0 });
      entry.count++;
      if (m.mentions.includes(me.userId)) entry.mentions++;
      // An answer to one of this person's own messages (the original is still held)
      if (m.reply && conv.messages[m.reply.id]?.from === me.userId) entry.replies++;
    }
    const lastSeq = Math.max(conv.lastSeq, options.held ? 0 : ((await this.api.group(conv.groupId).catch(() => null))?.lastSeq ?? 0));
    const own = (conv.own ?? []).filter((n) => n > conv.applied && n <= lastSeq).length;
    return { channels, pending: Math.max(0, lastSeq - conv.applied - own) };
  }

  /** This person has read a channel up to `seq` (its newest message on this device when not given); the marker moves forward only. */
  async markRead(serverId: string, channelId: string, seq?: number): Promise<number> {
    const conv = await this.local(serverId);
    const newest = Math.max(0, ...Object.values(conv.messages).filter((m) => m.ch === channelId).map((m) => m.seq), ...(conv.own ?? []).filter((n) => n <= conv.applied));
    const upTo = seq ?? newest;
    await this.dm.mark(channelId, upTo);
    return upTo;
  }

  // ---- search and mentions, on this device ----

  /**
   * Finds messages that hold every word of the query (the last as the start of a word) in the server's channels, or in one,
   * newest first. Nothing is asked of the server. A device finds only what it has received. `readable` are the channels the
   * person may read: a message of any other is not found, though the device holds it.
   */
  async search(serverId: string, query: string, options: { channelId?: string; readable?: string[]; limit?: number } = {}): Promise<ChannelSearchHit[]> {
    const me = await this.engine.whoami();
    const state = await this.local(serverId);
    const found = SearchIndex.from(state.index).search(query).map((id) => state.messages[id]).filter((m): m is ChannelMessage => !!m && (!options.channelId || m.ch === options.channelId) && within(m, options.readable));
    return found
      .sort((a, b) => b.ts - a.ts || b.seq - a.seq)
      .slice(0, options.limit ?? 50)
      .map((m) => ({ message: this.view(m, me.userId) }));
  }

  /** The messages of the server that mention this person, newest first (someone else's, read from the decrypted text). */
  async mentions(serverId: string, options: { channelId?: string; readable?: string[]; limit?: number } = {}): Promise<ChannelMessageView[]> {
    const me = await this.engine.whoami();
    const state = await this.local(serverId);
    return Object.values(state.messages)
      .filter((m) => m.from !== me.userId && m.mentions.includes(me.userId) && (!options.channelId || m.ch === options.channelId) && within(m, options.readable))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, options.limit ?? 50)
      .map((m) => this.view(m, me.userId));
  }
}
