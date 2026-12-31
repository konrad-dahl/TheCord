import { fromB64u, putFrames, readFrames, text, utf8 } from "./bytes";
import { FILE_KEY_BYTES, MAX_FILE_BYTES } from "./files";

/**
 * What a direct message is, inside the encrypted message (audit 2.2.12): the server keeps the ciphertext and nothing of this.
 *
 * A message, an edit, a delete, a reaction and a read marker are all application messages of the group, one JSON object each,
 * signed with the sender's identity key (the person's, which every certified device holds) and padded to a size step. The
 * signature is how a receiver knows who sent it: the group's own framing does not tell the module that opens it, and an edit or
 * a delete is accepted from the message's author only. A hostile member can send anything, so `parseBody` rebuilds every field
 * it reads from scratch (nothing of the sender's object survives but the fields named here), cleans the text, and refuses what
 * is out of range.
 */
export const DM_DOMAIN = "thecord/direct-message/v1";
export const ENVELOPE_VERSION = 1;

/** The most characters of a message (as the plaintext conversations take) and of the excerpt a reply carries. */
export const MAX_TEXT_CHARS = 2000;
export const MAX_EXCERPT_CHARS = 140;
export const MAX_FILES = 5;
export const MAX_NAME_CHARS = 150;
export const MAX_EMOJI_CODEPOINTS = 16;
/** The envelope (before padding) must fit this: well under the 64 KiB the server takes of one ciphertext. */
export const MAX_ENVELOPE_BYTES = 40 * 1024;
/** Padded lengths: the next of these that holds the envelope, so the ciphertext's size says little of the message's. */
export const PAD_STEPS = [512, 1024, 2048, 4096, 8192, 16384, 32768, MAX_ENVELOPE_BYTES] as const;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

export interface FileRef {
  /** The id of the stored ciphertext (an attachment id). */
  id: string;
  name: string;
  type: string;
  /** The real size in bytes. */
  size: number;
  /** The key of the file, base64url (32 bytes). */
  key: string;
}
export interface Quote {
  id: string;
  excerpt: string;
}
/**
 * `ch` is the channel a message of a server's group is in (src/lib/e2ee/channels.ts): the group of a server carries all of its public
 * channels, so the channel is inside the signed body and the server never sees it. A direct message has none.
 */
export type Body =
  | { k: "msg"; id: string; ts: number; text: string; reply?: Quote; files?: FileRef[]; ch?: string }
  | { k: "edit"; id: string; ts: number; text: string; ch?: string }
  | { k: "del"; id: string; ts: number; ch?: string }
  | { k: "react"; id: string; ts: number; emoji: string; on: boolean; ch?: string }
  | { k: "read"; conv: string; seq: number; ts: number }
  // The transfer of history to a person's new device (dm-history.ts). They are sent in the group of the person's own devices only
  // and are ignored in a conversation: `hreq` is the new device asking, `hsend` the approving device's answer (the pieces and the
  // key that opens them, for one device), `hack` the new device saying it has taken them in.
  | { k: "hreq"; id: string; device: string; ts: number }
  | { k: "hsend"; id: string; to: string; key: string; blobs: HistoryPiece[]; ts: number }
  | { k: "hack"; id: string; ts: number }
  // The key that opens the sealed names of a server (names.ts), sent in the server's group by an owner or a moderator.
  | { k: "nkey"; server: string; v: number; key: string; ts: number }
  // The build a client runs (builds.ts): the sequence and hash of the manifest its service worker pinned and a hash of the key that
  // signed it, sent into a server's group so the other members' clients can compare it with their own.
  | { k: "build"; seq: number; hash: string; key: string; ts: number }
  // Who an owner or a moderator has let into a server's group (admission.ts): each person with the identity key it was decided for,
  // the epoch of the group it was decided in, and the mark of the group in that epoch, which no other group has (`mark` in engine.ts).
  | { k: "admit"; server: string; channel?: string; epoch: number; mark: string; people: AdmittedPerson[]; ts: number };

/**
 * A person, the identity key (base64url, 32 bytes) they were let in with, and the devices in the group that are theirs. `at` is when the
 * sender pressed for them on the device that says it, and is absent for whoever it only passes on: a word said again is no new press.
 */
export interface AdmittedPerson {
  user: string;
  key: string;
  devices?: string[];
  at?: number;
}
/** The people one `admit` message names; more go in further messages. With the devices of each it stays inside one envelope. */
export const MAX_ADMITTED = 80;
export const MAX_NAMED_DEVICES = 8;

/** One encrypted piece of a history bundle: the id of the blob that holds it and its size. */
export interface HistoryPiece {
  id: string;
  size: number;
}
/** Pieces in one bundle: 40 of at most 960 KiB, so a history of tens of megabytes before compression. */
export const MAX_HISTORY_PIECES = 40;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Control characters other than tab and line break, the direction overrides and isolates, and the byte order mark. */
const UNSAFE_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const INVISIBLE_ONLY = /^[\s\u00ad\u034f\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]*$/;
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\\/<>:"|?*]/g;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/i;

const chars = (value: string) => [...value].length;

/** A message's text as it is kept: line breaks are \n, unsafe characters are gone, the ends are trimmed. */
export function cleanText(raw: string): string {
  const cleaned = raw.replace(/\r\n?|\u2028|\u2029/g, "\n").replace(UNSAFE_TEXT, "").trim();
  return INVISIBLE_ONLY.test(cleaned) ? "" : cleaned;
}

/** A file name that is safe to show and to save under: no path, no direction marks, never empty. */
export function cleanName(raw: string): string {
  let name = String(raw).replace(/^[\s\S]*[\\/]/, "").normalize("NFC").replace(UNSAFE_NAME, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
  if (chars(name) > MAX_NAME_CHARS) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = [...name.slice(0, name.length)].slice(0, MAX_NAME_CHARS - extension.length).join("").trimEnd() + extension;
  }
  return /^[_ .]*$/.test(name) ? "file" : name;
}

/** The start of a text on one line, for the quote above a reply. */
export function excerptOf(value: string, max = MAX_EXCERPT_CHARS): string {
  const flat = value.replace(/\s+/g, " ").trim();
  const list = [...flat];
  return list.length <= max ? flat : `${list.slice(0, max).join("").trimEnd()}…`;
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fail = (what: string): never => {
  throw new ProtocolError(what);
};

export function uuid(value: unknown, what: string): string {
  if (typeof value !== "string" || !UUID.test(value)) fail(`${what} is not an id`);
  return value as string;
}
export function time(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2 ** 42) fail("a time out of range");
  return value as number;
}
export function plain(value: unknown, max: number, allowEmpty: boolean): string {
  if (typeof value !== "string") return fail("a text is not text");
  const cleaned = cleanText(value as string);
  if (chars(cleaned) > max) fail("a text is too long");
  if (!allowEmpty && cleaned === "") fail("a text is empty");
  return cleaned;
}
export function file(value: unknown): FileRef {
  if (!isObject(value)) return fail("a file is not an object");
  const key = typeof value.key === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.key) ? value.key : fail("a file key is not 32 bytes");
  if (fromB64u(key as string).length !== FILE_KEY_BYTES) fail("a file key is not 32 bytes");
  const size = value.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) fail("a file size is out of range");
  const type = typeof value.type === "string" && MEDIA_TYPE.test(value.type) ? (value.type as string).toLowerCase() : "application/octet-stream";
  return { id: uuid(value.id, "a file id"), name: cleanName(typeof value.name === "string" ? value.name : ""), type, size: size as number, key: key as string };
}
/** A subresource-integrity style hash, as the service worker writes it: `sha384-` and 64 base64 characters. */
function digest(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^sha384-[A-Za-z0-9+/]{64}$/.test(value)) return fail(`${what} is not a sha384 hash`);
  return value;
}
/** An id of a row on the server. */
function rowId(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return fail(`${what} is out of range`);
  return value;
}
function channelOf(value: unknown): { ch?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return fail("a channel id out of range");
  return { ch: value as string };
}
export function emoji(value: unknown): string {
  if (typeof value !== "string") return fail("an emoji is not text");
  const e = value as string;
  const n = chars(e);
  if (n < 1 || n > MAX_EMOJI_CODEPOINTS || /[\u0000-\u0020\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff<>&"'`\\]/.test(e) || /^[A-Za-z0-9]+$/.test(e)) fail("not an emoji");
  return e;
}

/** Reads a decoded JSON value as a body, building it field by field; throws `ProtocolError` for anything else. */
export function parseBody(value: unknown): Body {
  if (!isObject(value)) return fail("a body is not an object");
  switch (value.k) {
    case "msg": {
      const body: Body = { k: "msg", id: uuid(value.id, "a message id"), ts: time(value.ts), text: plain(value.text, MAX_TEXT_CHARS, true), ...channelOf(value.ch) };
      if (value.reply !== undefined) {
        if (!isObject(value.reply)) return fail("a reply is not an object");
        body.reply = { id: uuid(value.reply.id, "a reply target"), excerpt: plain(value.reply.excerpt, MAX_EXCERPT_CHARS + 1, true) };
      }
      if (value.files !== undefined) {
        if (!Array.isArray(value.files) || value.files.length > MAX_FILES) return fail("too many files");
        if (value.files.length > 0) body.files = value.files.map(file);
      }
      if (body.text === "" && !body.files) fail("a message with nothing in it");
      return body;
    }
    case "edit":
      return { k: "edit", id: uuid(value.id, "an edit target"), ts: time(value.ts), text: plain(value.text, MAX_TEXT_CHARS, false), ...channelOf(value.ch) };
    case "del":
      return { k: "del", id: uuid(value.id, "a delete target"), ts: time(value.ts), ...channelOf(value.ch) };
    case "react":
      return { k: "react", id: uuid(value.id, "a reaction target"), ts: time(value.ts), emoji: emoji(value.emoji), on: value.on === true, ...channelOf(value.ch) };
    case "read": {
      const seq = value.seq;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return fail("a read marker out of range");
      return { k: "read", conv: uuid(value.conv, "a conversation id"), seq: seq as number, ts: time(value.ts) };
    }
    case "hreq":
      return { k: "hreq", id: uuid(value.id, "a request id"), device: uuid(value.device, "a device id"), ts: time(value.ts) };
    case "hsend": {
      const key = typeof value.key === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.key) ? value.key : fail("a history key is not 32 bytes");
      if (fromB64u(key as string).length !== FILE_KEY_BYTES) fail("a history key is not 32 bytes");
      if (!Array.isArray(value.blobs) || value.blobs.length < 1 || value.blobs.length > MAX_HISTORY_PIECES) return fail("a history has no pieces or too many");
      const blobs = value.blobs.map((piece: unknown): HistoryPiece => {
        if (!isObject(piece)) return fail("a piece is not an object");
        const size = piece.size;
        if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > 960 * 1024) return fail("a piece size is out of range");
        return { id: uuid(piece.id, "a piece id"), size: size as number };
      });
      return { k: "hsend", id: uuid(value.id, "a request id"), to: uuid(value.to, "a device id"), key: key as string, blobs, ts: time(value.ts) };
    }
    case "hack":
      return { k: "hack", id: uuid(value.id, "a request id"), ts: time(value.ts) };
    case "nkey": {
      const key = typeof value.key === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.key) ? value.key : fail("a name key is not 32 bytes");
      if (fromB64u(key as string).length !== FILE_KEY_BYTES) fail("a name key is not 32 bytes");
      const v = value.v;
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > 1_000_000) return fail("a key version out of range");
      return { k: "nkey", server: uuid(value.server, "a server id"), v: v as number, key: key as string, ts: time(value.ts) };
    }
    case "build": {
      const seq = value.seq;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0 || seq > 2 ** 42) return fail("a build sequence out of range");
      return { k: "build", seq: seq as number, hash: digest(value.hash, "a build hash"), key: digest(value.key, "a build key hash"), ts: time(value.ts) };
    }
    case "admit": {
      const epoch = value.epoch;
      if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 0) return fail("an epoch out of range");
      if (!Array.isArray(value.people) || value.people.length < 1 || value.people.length > MAX_ADMITTED) return fail("nobody is let in, or too many at once");
      const people = value.people.map((person: unknown): AdmittedPerson => {
        if (!isObject(person)) return fail("a person is not an object");
        const key = person.key;
        if (typeof key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(key)) return fail("an identity key is not 32 bytes");
        const pressed = person.at === undefined ? {} : { at: time(person.at) };
        if (person.devices === undefined) return { user: rowId(person.user, "a person's id"), key, ...pressed };
        if (!Array.isArray(person.devices) || person.devices.length > MAX_NAMED_DEVICES) return fail("too many devices of one person");
        return { user: rowId(person.user, "a person's id"), key, devices: person.devices.map((id: unknown) => uuid(id, "a device id")), ...pressed };
      });
      const mark = typeof value.mark === "string" && /^[A-Za-z0-9_-]{22}$/.test(value.mark) ? value.mark : fail("a group's mark is not 16 bytes");
      return { k: "admit", server: rowId(value.server, "a server id"), ...(value.channel === undefined ? {} : { channel: rowId(value.channel, "a channel id") }), epoch, mark, people, ts: time(value.ts) };
    }
    default:
      return fail("an unknown kind of message");
  }
}

/** The bytes a body is signed as and sent as: its JSON text. Receivers sign-check these exact bytes, never a re-encoding. */
export const encodeBody = (body: Body): Uint8Array => utf8(JSON.stringify(body));

/** What is signed: the group the message is for (a signed message cannot be replayed into another group) and the body's bytes. */
export const signedBytes = (groupId: string, body: Uint8Array): Uint8Array => {
  const prefix = utf8(`${groupId}\0`);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
};

/** The length an envelope of `size` bytes is padded to. */
export function paddedLength(size: number): number {
  const step = PAD_STEPS.find((s) => s >= size);
  if (!step) throw new ProtocolError("The message is too large");
  return step;
}

/**
 * The envelope: the sender's id, the body's bytes, the signature, and zeros. Four frames after a version byte; the padding frame
 * makes the whole a step from `PAD_STEPS` long.
 */
export function sealEnvelope(userId: string, body: Uint8Array, signature: Uint8Array): Uint8Array {
  const head = [Uint8Array.of(ENVELOPE_VERSION), utf8(userId), body, signature];
  const bare = putFrames([...head, new Uint8Array(0)]).length;
  if (bare > MAX_ENVELOPE_BYTES) throw new ProtocolError("The message is too large");
  return putFrames([...head, new Uint8Array(paddedLength(bare) - bare)]);
}

/** Takes an envelope apart. Does not check the signature: the engine does, against the sender's identity key. */
export function openEnvelope(bytes: Uint8Array): { userId: string; body: Uint8Array; signature: Uint8Array } {
  if (bytes.length > MAX_ENVELOPE_BYTES) throw new ProtocolError("An envelope is larger than any this app makes");
  let frames: Uint8Array[];
  try {
    frames = readFrames(bytes);
  } catch {
    return fail("an envelope that is not framed");
  }
  if (frames.length !== 5 || frames[0].length !== 1 || frames[0][0] !== ENVELOPE_VERSION) return fail("an envelope of another version");
  const userId = text(frames[1]);
  if (userId.length === 0 || userId.length > 100) fail("a sender id out of range");
  return { userId, body: frames[2], signature: frames[3] };
}

/** The body inside an envelope's bytes, parsed and cleaned. */
export function decodeBody(bytes: Uint8Array): Body {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text(bytes));
  } catch {
    return fail("a body that is not JSON");
  }
  return parseBody(parsed);
}
