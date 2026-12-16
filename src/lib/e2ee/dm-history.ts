import { fromB64u, utf8 } from "./bytes";
import { file, isObject, MAX_EXCERPT_CHARS, MAX_FILES, MAX_HISTORY_PIECES, plain, time, uuid, emoji as emojiOf, ProtocolError, type FileRef, type Quote } from "./dm-protocol";
import { SearchIndex } from "./dm-search";
import type { ConversationState, StoredMessage } from "./dm-timeline";
import { FILE_KEY_BYTES } from "./files";

/**
 * The history of a person's direct messages moving from one of their devices to a new one (audit 2.2.14 and the cut-over card;
 * D-0417: a joiner reads nothing from before their join, but a person's own new device is the person).
 *
 * MLS gives a device added to a group no key of an earlier epoch, so a second device starts empty. History reaches it only by an
 * act of a device that holds it, after the person approved on that device (dm.ts: `approveHistory`), and only through the group of
 * the person's own devices, which nobody else is in:
 *
 *  1. the new device asks with a signed `hreq` message in that group;
 *  2. the approving device builds a bundle of every conversation it holds, compresses it, cuts it into pieces and seals each piece
 *     with AES-256-GCM under a key made for this one transfer (the piece's number and the request in the associated data, so a
 *     piece moved, dropped, repeated or taken from another transfer is refused), stores the pieces as blobs of that group and
 *     sends the key and the blob ids in a signed `hsend` message for that one device;
 *  3. the new device takes the pieces, opens them, checks every field it reads and merges the conversations into what it holds,
 *     then sends `hack`, on which the approving device deletes the blobs.
 *
 * Nothing here is another person's: a person in a conversation never sees the group of the other person's devices, the blobs are
 * readable only by its devices, and a `hsend` posted into a conversation by anyone is ignored there (only the own group is read for
 * these kinds, and only a message the person's own identity key signed counts).
 */

const DOMAIN = "thecord/history/v1";
const GZIP = 1;
const RAW = 0;
/** The most a piece holds before it is sealed: a blob is at most 960 KiB, and the nonce and the tag are the rest. */
export const PIECE_PLAIN_BYTES = 960 * 1024 - 12 - 16;
/** What an opened bundle may grow to (a guard against a bomb made by a compromised device of the person's own). */
export const MAX_BUNDLE_BYTES = 192 * 1024 * 1024;
const MAX_CONVERSATIONS = 2000;
const MAX_MESSAGES_PER_CONVERSATION = 200_000;

export class HistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HistoryError";
  }
}
export class HistoryTooLargeError extends HistoryError {
  constructor() {
    super("This device holds more history than one transfer carries");
    this.name = "HistoryTooLargeError";
  }
}

export interface HistoryConversation {
  conversationId: string;
  groupId: string;
  otherUserId: string;
  state: ConversationState;
}
export interface HistoryBundle {
  v: 1;
  /** Newest read number per conversation. */
  markers: Record<string, number>;
  conversations: HistoryConversation[];
}

// ---- compression ----

async function through(stream: CompressionStream | DecompressionStream, bytes: Uint8Array, limit: number): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  void writer.write(bytes as unknown as BufferSource).then(() => writer.close()).catch(() => undefined);
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new HistoryError("A history bundle is larger than any this app makes");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const withMarker = (marker: number, bytes: Uint8Array) => {
  const out = new Uint8Array(bytes.length + 1);
  out[0] = marker;
  out.set(bytes, 1);
  return out;
};

/** The bundle as bytes: JSON, gzipped where the platform has it (a flag byte says which). */
export async function encodeBundle(bundle: HistoryBundle): Promise<Uint8Array> {
  const json = utf8(JSON.stringify(bundle));
  if (typeof CompressionStream === "undefined") return withMarker(RAW, json);
  return withMarker(GZIP, await through(new CompressionStream("gzip"), json, MAX_BUNDLE_BYTES));
}

async function decodeBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length < 2) throw new HistoryError("A history bundle is empty");
  const body = bytes.subarray(1);
  if (bytes[0] === RAW) {
    if (body.length > MAX_BUNDLE_BYTES) throw new HistoryError("A history bundle is larger than any this app makes");
    return body;
  }
  if (bytes[0] !== GZIP) throw new HistoryError("A history bundle of another kind");
  if (typeof DecompressionStream === "undefined") throw new HistoryError("This browser cannot open the history: it has no decompression");
  return through(new DecompressionStream("gzip"), body, MAX_BUNDLE_BYTES);
}

// ---- sealing in pieces ----

const aad = (requestId: string, i: number, n: number) => utf8(`${DOMAIN}|${requestId}|${i}|${n}`);
const aesKey = (key: Uint8Array, usage: KeyUsage) => crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, [usage]);

/** Cuts bytes into pieces and seals each under a new key; answers the key and the pieces (a nonce, then ciphertext and tag). */
export async function sealPieces(bytes: Uint8Array, requestId: string): Promise<{ key: Uint8Array; pieces: Uint8Array[] }> {
  const n = Math.max(1, Math.ceil(bytes.length / PIECE_PLAIN_BYTES));
  if (n > MAX_HISTORY_PIECES) throw new HistoryTooLargeError();
  const key = crypto.getRandomValues(new Uint8Array(FILE_KEY_BYTES));
  const k = await aesKey(key, "encrypt");
  const pieces: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const part = bytes.subarray(i * PIECE_PLAIN_BYTES, (i + 1) * PIECE_PLAIN_BYTES);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(requestId, i, n) as BufferSource }, k, part as BufferSource));
    const piece = new Uint8Array(12 + sealed.length);
    piece.set(iv, 0);
    piece.set(sealed, 12);
    pieces.push(piece);
  }
  return { key, pieces };
}

/** Opens the pieces in order. Fails for a piece changed, moved, dropped, repeated or taken from another transfer. */
export async function openPieces(key: Uint8Array, requestId: string, pieces: Uint8Array[]): Promise<Uint8Array> {
  if (key.length !== FILE_KEY_BYTES || pieces.length < 1 || pieces.length > MAX_HISTORY_PIECES) throw new HistoryError("The history cannot be opened");
  const k = await aesKey(key, "decrypt");
  const parts: Uint8Array[] = [];
  try {
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.length < 12 + 16 + 1) throw new Error("short");
      parts.push(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: p.subarray(0, 12) as BufferSource, additionalData: aad(requestId, i, pieces.length) as BufferSource }, k, p.subarray(12) as BufferSource)));
    }
  } catch {
    throw new HistoryError("The history was changed after it was sent, or is not the one that was asked for");
  }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A bundle to its sealed pieces. */
export async function sealBundle(bundle: HistoryBundle, requestId: string) {
  return sealPieces(await encodeBundle(bundle), requestId);
}

// ---- reading a bundle: every field is rebuilt, nothing of the sender's object survives but what is named ----

const nonNegative = (value: unknown, what: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new HistoryError(`${what} is out of range`);
  return value;
};
const person = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 100) throw new HistoryError(`${what} is not a person`);
  return value;
};

function storedMessage(id: string, value: unknown, participants: [string, string]): StoredMessage {
  if (!isObject(value)) throw new HistoryError("a message is not an object");
  const from = person(value.from, "a sender");
  if (!participants.includes(from)) throw new HistoryError("a message from someone outside the conversation");
  const message: StoredMessage = { id: uuid(value.id, "a message id"), from, seq: nonNegative(value.seq, "a number"), ts: time(value.ts), text: plain(value.text, 2000, true), reactions: {} };
  if (message.id !== id) throw new HistoryError("a message under another id");
  if (value.reply !== undefined) {
    if (!isObject(value.reply)) throw new HistoryError("a reply is not an object");
    const reply: Quote = { id: uuid(value.reply.id, "a reply target"), excerpt: plain(value.reply.excerpt, MAX_EXCERPT_CHARS + 1, true) };
    message.reply = reply;
  }
  if (value.files !== undefined) {
    if (!Array.isArray(value.files) || value.files.length > MAX_FILES) throw new HistoryError("too many files");
    if (value.files.length > 0) message.files = value.files.map((f: unknown): FileRef => file(f));
  }
  if (value.editedAt !== undefined) message.editedAt = time(value.editedAt);
  if (value.proof !== undefined) {
    if (!isObject(value.proof) || typeof value.proof.content !== "string" || typeof value.proof.signature !== "string") throw new HistoryError("a proof is not a proof");
    // Both must be base64url of a sensible size: they are what a report carries
    fromB64u(value.proof.content);
    fromB64u(value.proof.signature);
    if (value.proof.content.length > 60_000 || value.proof.signature.length > 200) throw new HistoryError("a proof is too large");
    message.proof = { content: value.proof.content, signature: value.proof.signature };
  }
  if (!isObject(value.reactions)) throw new HistoryError("reactions are not an object");
  for (const [e, people] of Object.entries(value.reactions)) {
    if (!Array.isArray(people)) throw new HistoryError("a reaction is not a list");
    const who = [...new Set(people.map((p) => person(p, "a person who reacted")))].filter((p) => participants.includes(p));
    if (who.length > 0) message.reactions[emojiOf(e)] = who;
  }
  if (Object.keys(message.reactions).length > 20) throw new HistoryError("too many reactions");
  return message;
}

function conversationState(value: unknown): HistoryConversation {
  if (!isObject(value)) throw new HistoryError("a conversation is not an object");
  const conversationId = uuid(value.conversationId, "a conversation id");
  const groupId = uuid(value.groupId, "a group id");
  const otherUserId = person(value.otherUserId, "the other person");
  const s = value.state;
  if (!isObject(s) || s.v !== 1 || s.conversationId !== conversationId || s.groupId !== groupId) throw new HistoryError("a conversation state that does not match");
  if (!Array.isArray(s.participants) || s.participants.length !== 2) throw new HistoryError("a conversation has two people");
  const participants: [string, string] = [person(s.participants[0], "a participant"), person(s.participants[1], "a participant")];
  if (!isObject(s.messages) || !Array.isArray(s.deleted)) throw new HistoryError("a conversation holds no messages");
  const entries = Object.entries(s.messages);
  if (entries.length > MAX_MESSAGES_PER_CONVERSATION || s.deleted.length > MAX_MESSAGES_PER_CONVERSATION) throw new HistoryError("a conversation is too large");
  const messages: Record<string, StoredMessage> = {};
  for (const [id, m] of entries) messages[id] = storedMessage(id, m, participants);
  const deleted = [...new Set(s.deleted.map((d) => uuid(d, "a deleted id")))];
  const state: ConversationState = { v: 1, conversationId, groupId, participants, applied: nonNegative(s.applied, "a position"), lastSeq: nonNegative(s.lastSeq, "a position"), messages, deleted, index: { words: {} } };
  const index = new SearchIndex();
  for (const m of Object.values(messages)) index.add(m.id, m.text);
  state.index = index.toJSON();
  return { conversationId, groupId, otherUserId, state };
}

/** Reads the opened bytes of a bundle; throws `HistoryError` for anything that is not one. */
export async function decodeBundle(bytes: Uint8Array): Promise<HistoryBundle> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(await decodeBytes(bytes)));
  } catch (error) {
    if (error instanceof HistoryError) throw error;
    throw new HistoryError("A history bundle that is not JSON");
  }
  try {
    if (!isObject(value) || value.v !== 1 || !isObject(value.markers) || !Array.isArray(value.conversations)) throw new HistoryError("not a history bundle");
    if (value.conversations.length > MAX_CONVERSATIONS) throw new HistoryError("a history of too many conversations");
    const markers: Record<string, number> = {};
    for (const [conv, seq] of Object.entries(value.markers)) markers[uuid(conv, "a conversation id")] = nonNegative(seq, "a marker");
    const conversations = value.conversations.map(conversationState);
    if (new Set(conversations.map((c) => c.conversationId)).size !== conversations.length) throw new HistoryError("a conversation twice");
    return { v: 1, markers, conversations };
  } catch (error) {
    if (error instanceof HistoryError) throw error;
    if (error instanceof ProtocolError) throw new HistoryError(error.message);
    throw error;
  }
}

// ---- merging ----

/**
 * What a conversation holds after a bundle's copy of it comes in. A message this device already has is kept as it is (it came
 * through the group, signed and checked), one the bundle holds and this device does not is added, one the bundle says was deleted
 * is removed, and the position moves forward so the same group messages are not folded twice. The search index is rebuilt from
 * the messages, so it needs nothing from the sender.
 */
export function mergeConversation(local: ConversationState | undefined, incoming: ConversationState): ConversationState {
  const merged: ConversationState = local
    ? { ...local, messages: { ...local.messages }, deleted: [...local.deleted] }
    : { ...incoming, messages: {}, deleted: [], applied: 0, lastSeq: 0, index: { words: {} } };
  const deleted = new Set([...merged.deleted, ...incoming.deleted]);
  for (const m of Object.values(incoming.messages)) if (!merged.messages[m.id] && !deleted.has(m.id)) merged.messages[m.id] = m;
  for (const id of deleted) delete merged.messages[id];
  merged.deleted = [...deleted];
  merged.applied = Math.max(merged.applied, incoming.applied);
  merged.lastSeq = Math.max(merged.lastSeq, incoming.lastSeq, merged.applied);
  const index = new SearchIndex();
  for (const m of Object.values(merged.messages)) index.add(m.id, m.text);
  merged.index = index.toJSON();
  return merged;
}
