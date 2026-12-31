import { isStorageRefusal, type E2eeApi } from "./api";
import { bare, fromB64u, parseKept, toB64u, utf8 } from "./bytes";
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
  type HistoryPiece,
} from "./dm-protocol";
import { decodeBundle, mergeConversation, openPieces, sealBundle, HistoryError, type HistoryBundle } from "./dm-history";
import { SearchIndex } from "./dm-search";
import { apply, newConversation, ordered, unread, type ConversationState, type StoredMessage } from "./dm-timeline";
import type { Delivered, E2eeEngine } from "./engine";
import { KeyChangedError, PostRefusedError } from "./errors";
import { decryptFile, encryptFile } from "./files";

/**
 * Direct messages on top of the engine (audit 2.2.12; D-0417, D-0423). Everything here runs where the keys are, in the worker,
 * and the server is told only what it already holds: ciphertext, a group's number for a message, who is in a group.
 *
 *  - A conversation is an MLS group of the two people's devices, bound to the conversation on the server (`PUT /api/e2ee/direct`).
 *  - A message, edit, delete, reaction and read marker are signed application messages (dm-protocol.ts); `receive` checks each
 *    signature against the sender's identity key before it changes anything (dm-timeline.ts holds the rules).
 *  - The messages are kept on this device only, sealed, one record per conversation with its search index; a read marker goes to
 *    the person's own group (only their devices are in it) so a second device shows what the first has read.
 *  - A file is encrypted here (files.ts) and the ciphertext uploaded; the key, name and type travel in the message.
 *  - A device that joins a conversation sees nothing from before it joined (D-0417): history is not copied to it by the server or by
 *    the other person. A person's own new device may ask their approving device for it, and only through the group of their own
 *    devices (dm-history.ts): `requestHistory`, `approveHistory`, `receiveHistory`.
 */

export interface FileTransport {
  /** Uploads ciphertext to the conversation (the attachment route); answers the stored file's id. */
  upload(conversationId: string, ciphertext: Uint8Array): Promise<string>;
  /** Uploads ciphertext to a channel of a server (the channel's attachment route); answers the stored file's id. */
  uploadToChannel?(serverId: string, channelId: string, ciphertext: Uint8Array): Promise<string>;
  download(attachmentId: string): Promise<Uint8Array>;
  /** Says the message naming the file has been stored: from then on the other person may read it. */
  sent(attachmentId: string): Promise<void>;
  /** Deletes the ciphertext (the uploader's). */
  remove(attachmentId: string): Promise<void>;
}

export class ConversationUnavailableError extends Error {
  constructor(message = "This device is not in the conversation's group yet: another device of yours or of theirs has to add it") {
    super(message);
    this.name = "ConversationUnavailableError";
  }
}
export class DirectMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DirectMessageError";
  }
}

/** The server names another person, or another group, for a conversation this device already holds. */
export class ConversationChangedError extends Error {
  constructor() {
    super("The server says this conversation is with somebody else than it is on this device");
    this.name = "ConversationChangedError";
  }
}

interface IndexRecord {
  v: 1;
  /** Newest read number per conversation, as far as this device knows (its own and its person's other devices'). */
  markers: Record<string, number>;
  /** The group of the person's own devices, when this device knows it. */
  selfGroupId: string | null;
  /** The conversations this device has seen, so it can open each without asking. */
  conversations: Record<string, { groupId: string; otherUserId: string }>;
  /** The group the server gave for a conversation that turned out not to be one (`open`): a new one was made for it, once. */
  turnedDown?: Record<string, string>;
  /** Markers kept here whose message to the person's own group has not gone out yet (a page can be left in between): sent again at the next read of that group. */
  unsent?: Record<string, number>;
  /** The transfer of history between this person's devices: what was asked, offered and sent (dm-history.ts). */
  history?: HistoryState;
}
interface HistoryState {
  /** This device's own request, while it waits. */
  asked?: { id: string; at: number };
  /** The answer to it: the pieces and the key, until they are taken in. */
  offer?: { id: string; key: string; blobs: HistoryPiece[] };
  /** Requests of the person's other devices that this device has not answered. */
  requests: Record<string, { device: string; at: number }>;
  /** The blobs this device stored for a request, until the new device says it has them. */
  sent: Record<string, string[]>;
}
const history = (index: IndexRecord): HistoryState => (index.history ??= { requests: bare(), sent: bare() });
const emptyIndex = (): IndexRecord => ({ v: 1, markers: bare(), selfGroupId: null, conversations: bare() });
/** Extra to a conversation's state: the numbers of this device's own messages that its cursor has not passed. */
type Local = ConversationState & { own?: number[] };

const INDEX = "dm:index";
/** The server would not take a message that the device sends by itself: nothing the person did has failed. */
const notPosted = (error: unknown): void => {
  if (!(error instanceof PostRefusedError)) throw error;
};
const record = (conversationId: string) => `dm:c:${conversationId}`;
const encode = (value: unknown) => utf8(JSON.stringify(value));
const decode = <T>(bytes: Uint8Array | null): T | null => (bytes ? (parseKept(bytes) as T) : null);

export interface MessageView {
  id: string;
  from: string;
  mine: boolean;
  seq: number;
  at: number;
  text: string;
  edited: boolean;
  replyTo: { id: string; excerpt: string } | null;
  files: { index: number; name: string; type: string; size: number }[];
  reactions: { emoji: string; count: number; mine: boolean }[];
}
export interface ConversationView {
  conversationId: string;
  groupId: string;
  otherUserId: string | null;
  /** The newest number the server holds for the group: all it can say. */
  lastSeq: number;
  unread: { exact: number; pending: number; total: number };
  /** The start of the newest message this device holds, if it holds one. */
  last: { text: string; at: number; mine: boolean } | null;
  /** Whether this device is in the conversation's group (a new device is not until another adds it). */
  joined: boolean;
}
export interface SearchHit {
  conversationId: string;
  message: MessageView;
}
/**
 * What a report of the other person's message carries (`POST /api/reports` with kind `e2eeMessage`, see
 * src/lib/e2ee-server/report-evidence.ts): the message as they signed it, and their key log from its first entry, which the server
 * checks against its own. It is the one place a device hands the server a message's content, and only for a message the person
 * chose to report.
 */
export interface ReportEvidence {
  groupId: string;
  senderId: string;
  content: string;
  signature: string;
  keyLog: { seq: number; prevHash: string; entry: string; hash: string }[];
}
export interface ExportDocument {
  format: "thecord-direct-messages/1";
  exportedAt: string;
  userId: string;
  note: string;
  conversations: {
    conversationId: string;
    with: string;
    messages: { id: string; from: string; at: string; seq: number; text: string; replyTo?: { id: string; excerpt: string }; editedAt?: string; reactions: Record<string, string[]>; files: { name: string; type: string; size: number }[] }[];
  }[];
}

export class DirectMessages {
  constructor(
    private engine: E2eeEngine,
    private api: E2eeApi,
    private files: FileTransport | null,
    private clock: { now?: () => number; randomUUID?: () => string },
  ) {}

  private now() {
    return this.clock.now?.() ?? Date.now();
  }
  private uuid() {
    return (this.clock.randomUUID ?? (() => crypto.randomUUID()))();
  }

  // ---- what is kept ----

  private async index(): Promise<IndexRecord> {
    return decode<IndexRecord>(await this.engine.localRead(INDEX)) ?? emptyIndex();
  }
  private updateIndex<T>(change: (index: IndexRecord) => T): Promise<T> {
    return this.engine.localUpdate(INDEX, (current) => {
      const index = decode<IndexRecord>(current) ?? emptyIndex();
      const result = change(index);
      return { data: encode(index), result };
    });
  }
  private async local(conversationId: string): Promise<Local> {
    const state = decode<Local>(await this.engine.localRead(record(conversationId)));
    if (!state) throw new DirectMessageError("This conversation is not known to this device: open it first");
    return state;
  }
  /** Reads a conversation's record, changes it and writes it, under the lock. `change` must be pure (it may run on a state another tab just wrote). */
  private updateLocal<T>(conversationId: string, change: (state: Local, index: SearchIndex) => T): Promise<T> {
    return this.engine.localUpdate(record(conversationId), (current) => {
      const state = decode<Local>(current);
      if (!state) throw new DirectMessageError("This conversation is not known to this device: open it first");
      const index = SearchIndex.from(state.index);
      const result = change(state, index);
      state.index = index.toJSON();
      return { data: encode(state), result };
    });
  }

  // ---- opening a conversation, and the devices in it ----

  /**
   * Makes the conversation encrypted, or joins it. With no group bound yet, this device makes one, binds it (the server keeps the
   * first bind) and adds the other person's devices and this person's other ones. With one bound, it takes the welcomes waiting for
   * it and adds whatever device of the two people is missing; the other person's only where the group is known to be this
   * conversation (`conversationWith`). `joined` is false when this device is not in the group and has to
   * wait for another device to add it (a second device of the person, or the other person's, who made the group first).
   */
  async open(conversationId: string, otherUserId: string): Promise<{ groupId: string; joined: boolean }> {
    const me = await this.engine.whoami();
    const list = await this.api.directList();
    let groupId = list.conversations.find((c) => c.conversationId === conversationId)?.groupId ?? null;
    // Who a conversation is with, and its group, are settled once: another answer later would let a stranger's device into it
    const known = (await this.index()).conversations[conversationId];
    if (known) {
      if (known.otherUserId !== otherUserId || (groupId && known.groupId !== groupId)) throw new ConversationChangedError();
      groupId = known.groupId;
    }
    let made = false;
    if (!groupId) {
      const created = await this.engine.createGroup(null);
      const bound = await this.api.bindDirect(conversationId, created.groupId, me.deviceId);
      groupId = bound.ok ? created.groupId : bound.groupId;
      made = bound.ok;
      if (!groupId) throw new DirectMessageError("The conversation could not be bound to a group");
    }
    await this.engine.joinWelcomesNow();
    const holds = async (id: string) => (await this.engine.groups()).some((g) => g.groupId === id && !g.removed);
    let joined = await holds(groupId);
    // The person's own group holds their devices and is nobody's conversation, whatever the server says
    let standing = joined && (known || (await this.index()).selfGroupId !== groupId) ? await this.engine.conversationWith(groupId, otherUserId, !!known) : "no";
    if (joined && standing === "no" && !known) {
      // The server gives a group this device was let into for something else, a server's group say, or one the other person is not in: they
      // are not added to it, and it gets no message. A new one is made, once for each group given; an honest server keeps the one that
      // stands, and then the device waits, as one that is not in the group does
      joined = false;
      if ((await this.index()).turnedDown?.[conversationId] !== groupId) {
        const given = groupId;
        await this.updateIndex((index) => void (index.turnedDown = { ...index.turnedDown, [conversationId]: given }));
        const created = await this.engine.createGroup(null);
        if ((await this.api.bindDirect(conversationId, created.groupId, me.deviceId)).ok) {
          groupId = created.groupId;
          made = joined = true;
          standing = "yes";
        }
      }
      if (!joined) return { groupId, joined };
    }
    if (joined) {
      // Adds the devices that are missing; with none missing this is a few reads and no commit
      try {
        if (standing === "yes") await this.engine.addDevices(groupId, otherUserId);
        if (made || me.userId) await this.engine.addDevices(groupId, me.userId);
      } catch (error) {
        // No room for more devices: they are added at a later open, and what is here can be read. Not with none of the other person's in
        // it, or a message could go to nobody
        const both = isStorageRefusal(error) && (await this.api.group(groupId)).devices.some((d) => d.userId === otherUserId);
        if (!both) throw error;
      }
      // A device its person revoked (a lost phone, a start over with a new key) is still a leaf of the group's tree, and would read
      // what is sent until a commit takes it out; no message goes to the group while it is there
      await this.engine.applyRemovals(groupId);
    }
    const group = groupId;
    await this.updateIndex((index) => {
      index.conversations[conversationId] = { groupId: group, otherUserId };
    });
    await this.engine.localUpdate(record(conversationId), (current) => {
      if (current) return { data: null, result: undefined };
      return { data: encode(newConversation(conversationId, group, [me.userId, otherUserId])), result: undefined };
    });
    return { groupId, joined };
  }

  /**
   * After a device of this person was certified (or another person's device appeared): adds every device the signed key logs
   * list to each conversation's group and to the person's own group, and, when a device joined the own group, publishes the read
   * markers again so the new device starts with them. Safe to run again; with nothing to add it makes no commit.
   */
  async syncDevices(): Promise<{ added: string[] }> {
    const me = await this.engine.whoami();
    await this.engine.joinWelcomesNow();
    const inGroups = new Set((await this.engine.groups()).filter((g) => !g.removed).map((g) => g.groupId));
    const index = await this.index();
    const added: string[] = [];
    try {
      const self = await this.ensureSelfGroup(me);
      if (self && inGroups.has(self)) {
        const result = await this.engine.addDevices(self, me.userId);
        added.push(...result.added);
        // Without the markers the new device counts more as unread than it should, until the next one is sent
        if (result.added.length > 0) await this.publishMarkers(self).catch(notPosted);
      }
      for (const [conversationId, c] of Object.entries(index.conversations)) {
        if (!inGroups.has(c.groupId)) continue;
        // Where nothing shows yet that the group is this conversation, the other person's own devices add their further ones
        if ((await this.engine.conversationWith(c.groupId, c.otherUserId, true)) === "yes") added.push(...(await this.engine.addDevices(c.groupId, c.otherUserId)).added);
        added.push(...(await this.engine.addDevices(c.groupId, me.userId)).added);
        void conversationId;
      }
    } catch (error) {
      // The server has no room for more devices now: the rest are added the next time this runs
      if (!isStorageRefusal(error)) throw error;
    }
    return { added };
  }

  private selfGroupAsked: Promise<string | null> | null = null;
  /**
   * The person's own group: found on the server, or made and bound here. Null when it exists but this device is not in it yet. Callers
   * at the same moment share one look, or each would make a group and all but one would be left over.
   */
  private ensureSelfGroup(me: { userId: string; deviceId: string }): Promise<string | null> {
    return (this.selfGroupAsked ??= this.findSelfGroup(me).finally(() => {
      this.selfGroupAsked = null;
    }));
  }
  private async findSelfGroup(me: { userId: string; deviceId: string }): Promise<string | null> {
    const index = await this.index();
    let groupId = index.selfGroupId ?? (await this.api.selfGroup());
    if (!groupId) {
      const created = await this.engine.createGroup(null);
      const bound = await this.api.bindSelfGroup(created.groupId, me.deviceId);
      groupId = bound.ok ? created.groupId : bound.groupId;
    }
    if (!groupId) return null;
    const own = groupId;
    if (index.selfGroupId !== own) await this.updateIndex((i) => void (i.selfGroupId = own));
    await this.engine.joinWelcomesNow();
    return (await this.engine.groups()).some((g) => g.groupId === own && !g.removed) ? own : null;
  }

  // ---- the list ----

  /**
   * The person's encrypted conversations: from the server, what it holds (the group and the newest number); from this device,
   * what it has opened. A conversation this device has not opened yet is listed with no last message. Nothing here decrypts.
   */
  async conversations(): Promise<ConversationView[]> {
    const me = await this.engine.whoami();
    const [list, index, groups] = await Promise.all([this.api.directList(), this.index(), this.engine.groups()]);
    const views: ConversationView[] = [];
    for (const c of list.conversations) {
      const state = decode<Local>(await this.engine.localRead(record(c.conversationId)));
      const group = groups.find((g) => g.groupId === c.groupId && !g.removed);
      if (state) {
        state.lastSeq = Math.max(state.lastSeq, c.lastSeq);
        state.applied = Math.max(state.applied, group?.cursor ?? 0);
      }
      const base = state ?? { ...newConversation(c.conversationId, c.groupId, [me.userId, c.otherUserId ?? ""]), lastSeq: c.lastSeq };
      const sorted = ordered(base);
      const lastMessage = sorted[sorted.length - 1];
      const own = (state?.own ?? []).filter((n) => n > base.applied && n <= c.lastSeq).length;
      const counts = unread(base, me.userId, index.markers[c.conversationId] ?? 0);
      const pending = Math.max(0, counts.pending - own);
      views.push({
        conversationId: c.conversationId,
        groupId: c.groupId,
        otherUserId: c.otherUserId,
        lastSeq: c.lastSeq,
        unread: { exact: counts.exact, pending, total: counts.exact + pending },
        last: lastMessage ? { text: excerptOf(lastMessage.text), at: lastMessage.ts, mine: lastMessage.from === me.userId } : null,
        joined: !!group,
      });
    }
    return views;
  }

  // ---- receiving ----

  /**
   * Catches up with a conversation: fetches what the group holds, opens it, checks every signature, folds what is valid into the
   * conversation (a message, an edit, a delete, a reaction) and drops the rest. Returns what changed. Calling it twice, or from
   * two tabs, folds nothing twice.
   */
  async receive(conversationId: string): Promise<{ messages: MessageView[]; changes: number; rejected: number }> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    const groups = await this.engine.groups();
    if (!groups.some((g) => g.groupId === conv.groupId && !g.removed)) throw new ConversationUnavailableError();
    await this.engine.receive(conv.groupId);
    // How far the device has come is read before the messages it holds: another tab may take one in between, and `applied` must
    // not pass a message that was not read here
    const cursor = (await this.engine.groups()).find((g) => g.groupId === conv.groupId)?.cursor ?? 0;
    const received = await this.engine.held(conv.groupId);
    const parsed: { seq: number; at?: number; from: string; content: Uint8Array; signature: Uint8Array; body: Body | null }[] = [];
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
        parsed.push({ seq: r.seq, at: r.at, from: env.userId, content: env.body, signature: env.signature, body: null });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        rejected++;
      }
    }
    const verdicts = parsed.length ? await this.engine.checkAttestations(conv.groupId, parsed.map((p) => ({ userId: p.from, content: p.content, signature: p.signature }))) : [];
    const valid: { seq: number; at?: number; from: string; body: Body; proof: { content: string; signature: string } }[] = [];
    parsed.forEach((p, i) => {
      if (!verdicts[i]) return void rejected++;
      try {
        valid.push({ seq: p.seq, at: p.at, from: p.from, body: decodeBody(p.content), proof: { content: toB64u(p.content), signature: toB64u(p.signature) } });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        rejected++;
      }
    });
    const changes = await this.updateLocal(conversationId, (state, index) => {
      let n = 0;
      for (const v of valid) {
        if (v.seq <= state.applied) continue;
        // Only the other person's messages keep their signed bytes: they are what a report of one carries
        if (apply(state, v.from, v.seq, v.body, index, v.from === me.userId ? undefined : v.proof, v.at) !== "ignored") n++;
      }
      state.applied = Math.max(state.applied, cursor, top);
      state.lastSeq = Math.max(state.lastSeq, state.applied);
      state.own = (state.own ?? []).filter((s) => s > state.applied);
      return n;
    });
    if (top > 0) await this.engine.ack(conv.groupId, top);
    const state = await this.local(conversationId);
    return { messages: ordered(state).map((m) => this.view(m, me.userId)), changes, rejected };
  }

  /**
   * Opens the person's own group and folds in what the person's devices said in it: read markers, and the three messages of a
   * transfer of history (a request from another device, an answer meant for this one, a device saying it took the pieces in; the
   * blobs of a transfer that was taken in are deleted here). Only a message the person's own identity key signed counts.
   */
  async receiveMarkers(options: { held?: boolean } = {}): Promise<{ markers: Record<string, number> }> {
    const me = await this.engine.whoami();
    const own = options.held ? (await this.index()).selfGroupId : await this.ensureSelfGroup(me);
    if (!own) return { markers: (await this.index()).markers };
    // A marker kept before the last page was left goes out first
    await this.sendUnsent(own).catch(() => undefined);
    const received = options.held ? await this.engine.held(own) : await this.engine.receive(own);
    let top = 0;
    const items: { seq: number; content: Uint8Array; signature: Uint8Array; userId: string }[] = [];
    for (const r of received) {
      top = Math.max(top, r.seq);
      if (!r.plaintext) continue;
      try {
        const env = openEnvelope(r.plaintext);
        items.push({ seq: r.seq, content: env.body, signature: env.signature, userId: env.userId });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
      }
    }
    const verdicts = items.length ? await this.engine.checkAttestations(own, items.map(({ userId, content, signature }) => ({ userId, content, signature })), options) : [];
    const bodies: Body[] = [];
    items.forEach((item, i) => {
      // Only this person's own devices are in the group, and only their signature counts: a marker or a transfer is the person's own
      if (!verdicts[i] || item.userId !== me.userId) return;
      try {
        bodies.push(decodeBody(item.content));
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
      }
    });
    const { markers, taken } = await this.updateIndex((index) => {
      const h = history(index);
      const taken: string[] = [];
      for (const body of bodies) {
        switch (body.k) {
          case "read":
            index.markers[body.conv] = Math.max(index.markers[body.conv] ?? 0, body.seq);
            break;
          case "hreq":
            // A request is another device's; this device's own was made to be answered elsewhere
            if (body.device !== me.deviceId && !(body.id in h.sent)) h.requests[body.id] = { device: body.device, at: body.ts };
            break;
          case "hsend":
            if (body.to === me.deviceId && h.asked?.id === body.id) h.offer = { id: body.id, key: body.key, blobs: body.blobs };
            break;
          case "hack":
            delete h.requests[body.id];
            if (h.sent[body.id]) taken.push(body.id);
            break;
        }
      }
      return { markers: { ...index.markers }, taken: taken.map((id) => ({ id, blobs: [...(h.sent[id] ?? [])] })) };
    });
    for (const { id, blobs } of taken) {
      // The new device has the pieces: they are not kept. One that cannot be deleted now stays on the list for the next time.
      const left: string[] = [];
      for (const blob of blobs) if (!(await this.api.deleteBlob(blob).then(() => true, () => false))) left.push(blob);
      await this.updateIndex((index) => {
        const h = history(index);
        if (left.length > 0) h.sent[id] = left;
        else delete h.sent[id];
      });
    }
    if (top > 0) await this.engine.ack(own, top);
    return { markers };
  }

  /**
   * A message the live stream carried: when it is of the group of this person's own devices, it is taken in and read, with no
   * request while the device is up to date. Answers whether it was of that group.
   */
  async deliverMarkers(message: Delivered): Promise<boolean> {
    if ((await this.index()).selfGroupId !== message.groupId) return false;
    await this.receiveMarkers({ held: await this.engine.deliver(message) });
    return true;
  }

  // ---- history to a new device of the same person ----

  /**
   * This device (a new one of the person's, already added to the group of their own devices) asks their other devices for the
   * history. Nothing is sent until the person approves on a device that holds it (`approveHistory`). Asking again replaces the
   * earlier request.
   */
  async requestHistory(): Promise<{ id: string }> {
    const me = await this.engine.whoami();
    const own = await this.ensureSelfGroup(me);
    if (!own) throw new DirectMessageError("This device is not in the group of your own devices yet: another device of yours has to add it first");
    const id = this.uuid();
    const at = this.now();
    await this.post(own, { k: "hreq", id, device: me.deviceId, ts: at });
    await this.updateIndex((index) => {
      const h = history(index);
      h.asked = { id, at };
      delete h.offer;
    });
    return { id };
  }

  /** The requests of the person's other devices that wait for an answer: the ones to show with the question "send my history to this device?". */
  async historyRequests(): Promise<{ id: string; deviceId: string; at: number }[]> {
    const me = await this.engine.whoami();
    await this.receiveMarkers();
    const live = new Set((await this.api.ownDevices()).filter((d) => !d.revokedAt).map((d) => d.deviceId));
    const { requests } = history(await this.index());
    return Object.entries(requests)
      .filter(([, r]) => r.device !== me.deviceId && live.has(r.device))
      .map(([id, r]) => ({ id, deviceId: r.device, at: r.at }))
      .sort((a, b) => a.at - b.at);
  }

  /**
   * The person approved one request on this device: it takes in what the group holds, builds a bundle of every conversation it
   * holds (messages, edits, reactions, deletions, the signed bytes a report needs, the read markers), seals it in pieces under a key
   * made for this transfer, stores the pieces in the group of the person's own devices and sends the key and the pieces' ids to
   * the asking device. A request from a device that is not one of the person's live devices is refused.
   */
  async approveHistory(requestId: string): Promise<{ conversations: number; messages: number; pieces: number }> {
    const me = await this.engine.whoami();
    const own = await this.ensureSelfGroup(me);
    if (!own) throw new DirectMessageError("This device is not in the group of your own devices");
    await this.receiveMarkers();
    const request = history(await this.index()).requests[requestId];
    if (!request) throw new DirectMessageError("No request with that id is waiting");
    const live = (await this.api.ownDevices()).find((d) => d.deviceId === request.device && !d.revokedAt);
    if (!live || request.device === me.deviceId) throw new DirectMessageError("That request is not from another device of yours");

    // The newest of every conversation this device is in, so the copy is as current as this device
    for (const conversationId of Object.keys((await this.index()).conversations)) {
      try {
        await this.receive(conversationId);
      } catch (error) {
        if (!(error instanceof ConversationUnavailableError)) throw error;
      }
    }
    const bundle = await this.bundle();
    const { key, pieces } = await sealBundle(bundle, requestId);
    const stored: HistoryPiece[] = [];
    try {
      for (const piece of pieces) {
        const blob = await this.api.uploadBlob(own, me.deviceId, piece);
        stored.push({ id: blob.id, size: blob.size });
      }
      await this.updateIndex((index) => void (history(index).sent[requestId] = stored.map((p) => p.id)));
      await this.post(own, { k: "hsend", id: requestId, to: request.device, key: toB64u(key), blobs: stored, ts: this.now() });
    } catch (error) {
      for (const piece of stored) await this.api.deleteBlob(piece.id).catch(() => undefined);
      await this.updateIndex((index) => void delete history(index).sent[requestId]);
      throw error;
    }
    await this.updateIndex((index) => void delete history(index).requests[requestId]);
    return { conversations: bundle.conversations.length, messages: bundle.conversations.reduce((n, c) => n + Object.keys(c.state.messages).length, 0), pieces: stored.length };
  }

  private async bundle(): Promise<HistoryBundle> {
    const index = await this.index();
    const conversations: HistoryBundle["conversations"] = [];
    for (const [conversationId, c] of Object.entries(index.conversations)) {
      const state = decode<Local>(await this.engine.localRead(record(conversationId)));
      if (!state) continue;
      // Neither this device's list of its own numbers nor its search index travels: the other device builds its own
      const { own: _own, index: _index, ...rest } = state;
      void _own;
      void _index;
      conversations.push({ conversationId, groupId: c.groupId, otherUserId: c.otherUserId, state: { ...rest, index: { words: {} } } });
    }
    return { v: 1, markers: { ...index.markers }, conversations };
  }

  /**
   * On the new device: takes in the answer to its request, if one came. Downloads the pieces, opens them (a piece changed, moved or
   * from another transfer fails), checks every field, merges each conversation into what this device holds (what it already has is
   * kept, a deleted message is removed, its search index is rebuilt), moves the read markers forward and tells the approving
   * device, which then deletes the pieces. Answers `imported: false` when no answer has come, and does nothing.
   */
  async receiveHistory(): Promise<{ imported: boolean; conversations: number; messages: number }> {
    const me = await this.engine.whoami();
    await this.receiveMarkers();
    const h = history(await this.index());
    const offer = h.offer;
    if (!offer || h.asked?.id !== offer.id) return { imported: false, conversations: 0, messages: 0 };
    let bundle: HistoryBundle;
    try {
      const pieces: Uint8Array[] = [];
      for (const piece of offer.blobs) {
        const bytes = await this.api.downloadBlob(piece.id);
        if (bytes.length !== piece.size) throw new HistoryError("A piece of the history is not the size that was sent");
        pieces.push(bytes);
      }
      bundle = await decodeBundle(await openPieces(fromB64u(offer.key), offer.id, pieces));
    } catch (error) {
      // An answer that cannot be opened never will be: the person asks again
      if (error instanceof HistoryError) await this.updateIndex((index) => void delete history(index).offer);
      throw error;
    }
    let messages = 0;
    for (const c of bundle.conversations) {
      messages += await this.engine.localUpdate(record(c.conversationId), (current) => {
        const merged: Local = mergeConversation(decode<Local>(current) ?? undefined, c.state);
        const before = decode<Local>(current);
        if (before?.own) merged.own = before.own;
        return { data: encode(merged), result: Object.keys(merged.messages).length };
      });
    }
    await this.updateIndex((index) => {
      for (const c of bundle.conversations) index.conversations[c.conversationId] ??= { groupId: c.groupId, otherUserId: c.otherUserId };
      for (const [conv, seq] of Object.entries(bundle.markers)) index.markers[conv] = Math.max(index.markers[conv] ?? 0, seq);
      const state = history(index);
      delete state.offer;
      delete state.asked;
    });
    const own = await this.ensureSelfGroup(me);
    if (own) await this.post(own, { k: "hack", id: offer.id, ts: this.now() });
    return { imported: true, conversations: bundle.conversations.length, messages };
  }

  // ---- sending ----

  private view(m: StoredMessage, me: string): MessageView {
    return {
      id: m.id,
      from: m.from,
      mine: m.from === me,
      seq: m.seq,
      at: m.ts,
      text: m.text,
      edited: m.editedAt !== undefined,
      replyTo: m.reply ?? null,
      files: (m.files ?? []).map((f, index) => ({ index, name: f.name, type: f.type, size: f.size })),
      reactions: Object.entries(m.reactions).map(([emoji, people]) => ({ emoji, count: people.length, mine: people.includes(me) })),
    };
  }

  /**
   * Refuses to write into a conversation whose other person has a key that is not the one this device first saw (or was told to
   * accept). The group still holds the devices of the old key, so without this a message would go on to them unannounced.
   */
  private async requireKey(conversationId: string): Promise<void> {
    const other = (await this.index()).conversations[conversationId]?.otherUserId;
    if (!other || other === (await this.engine.whoami()).userId) return;
    if ((await this.engine.contact(other)).status === "changed") throw new KeyChangedError(other);
  }

  /** The two people of a conversation: a message goes to their devices, and to no group that holds anybody else's. */
  private async pair(conversationId: string): Promise<string[]> {
    const other = (await this.index()).conversations[conversationId]?.otherUserId;
    return [(await this.engine.whoami()).userId, ...(other ? [other] : [])];
  }

  /**
   * Signs, pads and sends a body to a group; answers its number and when the server stored it. `people` are whose devices may be in the
   * group: the two of a conversation, and for the person's own group (when it is left out) the person alone.
   */
  private async post(groupId: string, body: Body, notify: string[] = [], people?: string[]): Promise<{ seq: number; at?: number }> {
    // The same checks a receiver makes: a body this device would not take is never sent
    const checked = parseBody(JSON.parse(JSON.stringify(body)));
    const bytes = encodeBody(checked);
    const { userId, signature } = await this.engine.attest(groupId, bytes);
    const { seq, at } = await this.engine.send(groupId, sealEnvelope(userId, bytes, signature), notify, people ?? [userId]);
    return { seq, at };
  }

  /** Sends a message; `files` are the references `attach` made. Answers the message as it now reads. */
  async send(conversationId: string, input: { text: string; replyTo?: string; files?: FileRef[] }): Promise<MessageView> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    await this.requireKey(conversationId);
    const content = cleanText(input.text);
    const files = input.files ?? [];
    if (files.length > MAX_FILES) throw new DirectMessageError(`A message holds at most ${MAX_FILES} files`);
    const target = input.replyTo ? conv.messages[input.replyTo] : undefined;
    if (input.replyTo && !target) throw new DirectMessageError("The message replied to is not in this conversation");
    const body: Body = {
      k: "msg",
      id: this.uuid(),
      ts: this.now(),
      text: content,
      ...(target ? { reply: { id: target.id, excerpt: excerptOf(target.text) } } : {}),
      ...(files.length ? { files } : {}),
    };
    // A new message alerts the other person's closed browsers (Web Push, content-free); an edit, a reaction or a delete alerts nobody
    const other = (await this.index()).conversations[conversationId]?.otherUserId;
    const { seq, at } = await this.post(conv.groupId, body, other && other !== me.userId ? [other] : [], await this.pair(conversationId));
    for (const f of files) await this.files?.sent(f.id);
    await this.updateLocal(conversationId, (state, index) => {
      apply(state, me.userId, seq, body, index, undefined, at);
      state.own = [...(state.own ?? []), seq];
    });
    await this.markRead(conversationId, seq);
    return this.view((await this.local(conversationId)).messages[body.k === "msg" ? body.id : ""], me.userId);
  }

  /** Changes a message of this person's own. */
  async edit(conversationId: string, messageId: string, newText: string): Promise<void> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    const message = conv.messages[messageId];
    if (message?.from !== me.userId) throw new DirectMessageError("Only the sender edits a message");
    await this.requireKey(conversationId);
    // Newer than the edit it replaces, even where this device's clock is behind the one that made that edit
    const ts = Math.max(this.now(), (message.editedAt ?? 0) + 1);
    const body: Body = { k: "edit", id: messageId, ts, text: cleanText(newText) };
    const { seq } = await this.post(conv.groupId, body, [], await this.pair(conversationId));
    await this.updateLocal(conversationId, (state, index) => {
      apply(state, me.userId, seq, body, index);
      state.own = [...(state.own ?? []), seq];
    });
  }

  /** Deletes a message of this person's own, here and, as a signed message, on the other person's devices; its files' ciphertext is removed. */
  async remove(conversationId: string, messageId: string): Promise<void> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    const message = conv.messages[messageId];
    if (message?.from !== me.userId) throw new DirectMessageError("Only the sender deletes a message");
    await this.requireKey(conversationId);
    const body: Body = { k: "del", id: messageId, ts: this.now() };
    const { seq } = await this.post(conv.groupId, body, [], await this.pair(conversationId));
    await this.updateLocal(conversationId, (state, index) => {
      apply(state, me.userId, seq, body, index);
      state.own = [...(state.own ?? []), seq];
    });
    for (const f of message.files ?? []) await this.files?.remove(f.id).catch(() => undefined);
  }

  /** Puts a reaction on a message, or takes this person's off. */
  async react(conversationId: string, messageId: string, emoji: string, on = true): Promise<void> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    if (!conv.messages[messageId]) throw new DirectMessageError("That message is not in this conversation");
    await this.requireKey(conversationId);
    const body: Body = { k: "react", id: messageId, ts: this.now(), emoji, on };
    const { seq } = await this.post(conv.groupId, body, [], await this.pair(conversationId));
    await this.updateLocal(conversationId, (state, index) => {
      apply(state, me.userId, seq, body, index);
      state.own = [...(state.own ?? []), seq];
    });
  }

  // ---- files ----

  /** Encrypts a file here and uploads the ciphertext; answers the reference to put in the message (with the key). */
  async attach(conversationId: string, name: string, type: string, data: Uint8Array): Promise<FileRef> {
    if (!this.files) throw new DirectMessageError("This device has no way to upload a file");
    await this.local(conversationId);
    const { ciphertext, key } = await encryptFile(data);
    const id = await this.files.upload(conversationId, ciphertext);
    return { id, name: cleanName(name), type: type || "application/octet-stream", size: data.length, key: toB64u(key) };
  }

  /** Fetches and opens a file of a message. Throws `FileIntegrityError` when the stored bytes are not the ones that were sent. */
  async download(conversationId: string, messageId: string, index: number): Promise<{ name: string; type: string; data: Uint8Array }> {
    if (!this.files) throw new DirectMessageError("This device has no way to download a file");
    const file = (await this.local(conversationId)).messages[messageId]?.files?.[index];
    if (!file) throw new DirectMessageError("That file is not on this message");
    const data = await decryptFile(await this.files.download(file.id), fromB64u(file.key), file.size);
    return { name: file.name, type: file.type, data };
  }

  // ---- reading ----

  /** The messages of a conversation held on this device, oldest first; `before` (a message id) and `limit` page backwards from the newest. */
  async messages(conversationId: string, options: { before?: string; limit?: number } = {}): Promise<MessageView[]> {
    const me = await this.engine.whoami();
    let list = ordered(await this.local(conversationId));
    if (options.before) {
      const at = list.findIndex((m) => m.id === options.before);
      if (at >= 0) list = list.slice(0, at);
    }
    return list.slice(-(options.limit ?? 50)).map((m) => this.view(m, me.userId));
  }

  /**
   * This person has read the conversation up to `seq` (the newest number this device holds, when not given). The marker only
   * moves forward, is kept here and sent to the person's own group as a signed message, which their other devices fold in.
   */
  async markRead(conversationId: string, seq?: number): Promise<number> {
    const conv = await this.local(conversationId);
    const upTo = seq ?? Math.max(conv.applied, ...(conv.own ?? [0]));
    await this.mark(conversationId, upTo);
    return upTo;
  }

  /**
   * The marker under `key` (a conversation's id, or a channel's: the server's group is read through channels.ts) moves forward to
   * `seq`: kept here and sent to the person's own group. True when it moved. A marker that does not move sends nothing.
   */
  async mark(key: string, seq: number): Promise<boolean> {
    const me = await this.engine.whoami();
    // The marker and the note that it is still to be sent are written together: a page left before the send finds the note on the next read
    const moved = await this.updateIndex((index) => {
      if (seq <= (index.markers[key] ?? 0)) return false;
      index.markers[key] = seq;
      (index.unsent ??= bare())[key] = seq;
      return true;
    });
    if (moved) {
      const own = await this.ensureSelfGroup(me).catch(() => null);
      if (own) {
        const sent = await this.post(own, { k: "read", conv: key, seq, ts: this.now() }).then(() => true, () => false);
        if (sent) await this.settleUnsent({ [key]: seq });
      }
    }
    return moved;
  }

  /** The markers that were kept but not sent (the page was left first): sent now, each once. */
  private async sendUnsent(groupId: string): Promise<void> {
    const pending = (await this.index()).unsent ?? {};
    const sent: Record<string, number> = {};
    for (const [conv, seq] of Object.entries(pending)) {
      if (await this.post(groupId, { k: "read", conv, seq, ts: this.now() }).then(() => true, () => false)) sent[conv] = seq;
    }
    if (Object.keys(sent).length > 0) await this.settleUnsent(sent);
  }

  /** What went out is no longer to be sent, unless the marker moved on since (the newer one is still to go). */
  private async settleUnsent(sent: Record<string, number>): Promise<void> {
    await this.updateIndex((index) => {
      for (const [conv, seq] of Object.entries(sent)) if (index.unsent?.[conv] === seq) delete index.unsent[conv];
    });
  }

  private async publishMarkers(groupId: string): Promise<void> {
    for (const [conv, seq] of Object.entries((await this.index()).markers)) await this.post(groupId, { k: "read", conv, seq, ts: this.now() });
  }

  /** The read marker of each conversation, as this device knows it. */
  async markers(): Promise<Record<string, number>> {
    return (await this.index()).markers;
  }

  // ---- search and export, on this device ----

  /**
   * Finds messages that hold every word of the query (the last as the start of a word) in the conversations this device has opened,
   * newest first. Nothing is asked of the server. A device finds only what it has received.
   */
  async search(query: string, options: { conversationId?: string; limit?: number } = {}): Promise<SearchHit[]> {
    const me = await this.engine.whoami();
    const ids = options.conversationId ? [options.conversationId] : Object.keys((await this.index()).conversations);
    const hits: (SearchHit & { seq: number })[] = [];
    for (const id of ids) {
      const state = decode<Local>(await this.engine.localRead(record(id)));
      if (!state) continue;
      for (const messageId of SearchIndex.from(state.index).search(query)) {
        const m = state.messages[messageId];
        if (m) hits.push({ conversationId: id, seq: m.ts, message: this.view(m, me.userId) });
      }
    }
    return hits.sort((a, b) => b.seq - a.seq).slice(0, options.limit ?? 50).map(({ conversationId, message }) => ({ conversationId, message }));
  }

  /**
   * Everything this device can read, as one JSON document the person can save: the server holds only ciphertext, so the readable
   * export is made here (the server's own export lists its metadata and the ciphertext index). No key is in it.
   */
  /**
   * The evidence for a report of the other person's message: its signed bytes (kept when the message was received) and their key
   * log. Refused for a message of this person's own, for one this device never kept the signed bytes of (folded in by an earlier
   * version), and for one that is gone from this device (deleted by its sender): a report is made from a message on the screen.
   * The key log is read from the server and checked on this device first, against the identity key it has pinned for the person.
   */
  async reportEvidence(conversationId: string, messageId: string): Promise<ReportEvidence> {
    const me = await this.engine.whoami();
    const conv = await this.local(conversationId);
    const message = conv.messages[messageId];
    if (!message) throw new DirectMessageError("That message is not in this conversation");
    if (message.from === me.userId) throw new DirectMessageError("A person does not report their own message");
    if (!message.proof) throw new DirectMessageError("This device did not keep the signed message, so it cannot be reported from here");
    return { groupId: conv.groupId, senderId: message.from, content: message.proof.content, signature: message.proof.signature, keyLog: await this.engine.signedKeyLog(message.from) };
  }

  async exportAll(): Promise<ExportDocument> {
    const me = await this.engine.whoami();
    const index = await this.index();
    const conversations: ExportDocument["conversations"] = [];
    for (const id of Object.keys(index.conversations)) {
      const state = decode<Local>(await this.engine.localRead(record(id)));
      if (!state) continue;
      conversations.push({
        conversationId: id,
        with: index.conversations[id].otherUserId,
        messages: ordered(state).map((m) => ({
          id: m.id,
          from: m.from,
          at: new Date(m.ts).toISOString(),
          seq: m.seq,
          text: m.text,
          ...(m.reply ? { replyTo: m.reply } : {}),
          ...(m.editedAt !== undefined ? { editedAt: new Date(m.editedAt).toISOString() } : {}),
          reactions: m.reactions,
          files: (m.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })),
        })),
      });
    }
    return {
      format: "thecord-direct-messages/1",
      exportedAt: new Date(this.now()).toISOString(),
      userId: me.userId,
      note: "The messages this device could read. The server keeps only ciphertext, so a message sent before this device joined a conversation is not here.",
      conversations,
    };
  }
}
