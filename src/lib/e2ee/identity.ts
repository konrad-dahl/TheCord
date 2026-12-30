import { concat, equalBytes, fromB64u, putFrames, readFrames, readU32, readU64, text, toB64u, u32, u64, utf8 } from "./bytes";

/**
 * A person's cryptographic identity (D-0417, audit 2.2.2, 2.2.6, 2.2.8): one Ed25519 key, held by the person's own devices and
 * by nobody else, that certifies each of their devices and signs every change to the list of devices. What the server stores
 * of it is public: the certificates and the key log. A reader of either never takes the server's word for it: a certificate
 * is checked against the identity key, and the identity key against the signed log and the key the reader saw first.
 *
 * Everything here is Web Crypto (Ed25519, SHA-256, HKDF) and plain bytes: no state, no network.
 */
export class IdentityError extends Error {
  constructor(
    public code: "bad_certificate" | "bad_log" | "log_fork" | "unknown_format",
    message: string,
  ) {
    super(message);
    this.name = "IdentityError";
  }
}

const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

export const SEED_BYTES = 32;
export const KEY_BYTES = 32;
export const SIGNATURE_BYTES = 64;
/** The most devices a signed list may name (the server's own limit, src/lib/e2ee-server/limits.ts). */
export const MAX_LISTED_DEVICES = 10;
/** The first `prevHash` of a log: 32 zero bytes. */
export const LOG_START = new Uint8Array(32);

export async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts) as BufferSource));
}

export interface Identity {
  /** The 32-byte secret of the key. It is what the recovery key protects. */
  seed: Uint8Array;
  publicKey: Uint8Array;
}

async function privateKey(seed: Uint8Array): Promise<CryptoKey> {
  if (seed.length !== SEED_BYTES) throw new IdentityError("unknown_format", "An identity seed is 32 bytes");
  return crypto.subtle.importKey("pkcs8", concat(PKCS8_PREFIX, seed) as BufferSource, { name: "Ed25519" }, true, ["sign"]);
}

/** The identity of a seed: the same seed always gives the same key, which is how a restore reproduces it. */
export async function identityFromSeed(seed: Uint8Array): Promise<Identity> {
  const jwk = await crypto.subtle.exportKey("jwk", await privateKey(seed));
  return { seed: seed.slice(), publicKey: fromB64u(jwk.x as string) };
}

export async function newIdentity(): Promise<Identity> {
  return identityFromSeed(crypto.getRandomValues(new Uint8Array(SEED_BYTES)));
}

/** A signature of the identity key over `message`, bound to a named `domain` so it means nothing in any other. */
export async function sign(identity: Identity, domain: string, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, await privateKey(identity.seed), concat(utf8(`${domain}\0`), message) as BufferSource));
}

export async function verify(publicKey: Uint8Array, domain: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (publicKey.length !== KEY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature as BufferSource, concat(utf8(`${domain}\0`), message) as BufferSource);
  } catch {
    return false;
  }
}

// ---- device certificates ----

const CERT_MAGIC = "TCDC1";
const CERT_DOMAIN = "thecord/device-certificate/v1";

export interface DeviceCertificate {
  userId: string;
  deviceId: string;
  /** The device's MLS signature key: the one in its key packages. */
  deviceKey: Uint8Array;
  issuedAt: number;
  /** The identity key that signed it. */
  identityKey: Uint8Array;
}

const certBody = (c: Omit<DeviceCertificate, "identityKey">, identityKey: Uint8Array) =>
  putFrames([utf8(CERT_MAGIC), utf8(c.userId), utf8(c.deviceId), c.deviceKey, u64(c.issuedAt), identityKey]);

/** The certificate the server stores for a device: the fields, then the identity key's signature over them. */
export async function issueCertificate(identity: Identity, cert: Omit<DeviceCertificate, "identityKey">): Promise<Uint8Array> {
  const body = certBody(cert, identity.publicKey);
  return putFrames([body, await sign(identity, CERT_DOMAIN, body)]);
}

/**
 * Reads a certificate and checks its signature against the key it names. That the key is the person's is a separate question
 * (`verifyCertificate`): this answers only "is it what its fields say".
 */
export async function parseCertificate(bytes: Uint8Array): Promise<DeviceCertificate> {
  try {
    const [body, signature] = readFrames(bytes);
    const parts = readFrames(body);
    if (parts.length !== 6 || text(parts[0]) !== CERT_MAGIC) throw new Error("not a certificate of this version");
    const cert: DeviceCertificate = { userId: text(parts[1]), deviceId: text(parts[2]), deviceKey: parts[3], issuedAt: readU64(parts[4]), identityKey: parts[5] };
    if (cert.deviceKey.length !== KEY_BYTES || cert.identityKey.length !== KEY_BYTES) throw new Error("a key of the wrong size");
    if (!(await verify(cert.identityKey, CERT_DOMAIN, body, signature))) throw new Error("the signature does not match");
    return cert;
  } catch (error) {
    throw new IdentityError("bad_certificate", `A device certificate is not valid: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A certificate that belongs to this person and was signed by this person's identity key, for this device. */
export async function verifyCertificate(bytes: Uint8Array, expect: { userId: string; identityKey: Uint8Array; deviceId?: string }): Promise<DeviceCertificate> {
  const cert = await parseCertificate(bytes);
  if (cert.userId !== expect.userId) throw new IdentityError("bad_certificate", "A device certificate is for another person");
  if (!equalBytes(cert.identityKey, expect.identityKey)) throw new IdentityError("bad_certificate", "A device certificate was not signed by the person's identity key");
  if (expect.deviceId !== undefined && cert.deviceId !== expect.deviceId) throw new IdentityError("bad_certificate", "A device certificate is for another device");
  return cert;
}

// ---- the key log ----

const LOG_MAGIC = "TCKL0";
const LOG_DOMAIN = "thecord/key-log/v0";

/** What an entry is: the first (it makes the identity), a new list of devices under the same identity, or a new identity. */
export const LOG_KIND = { genesis: 1, devices: 2, reset: 3 } as const;
type LogKind = (typeof LOG_KIND)[keyof typeof LOG_KIND];

export interface ListedDevice {
  deviceId: string;
  deviceKey: Uint8Array;
}

export interface LogEntry {
  kind: LogKind;
  userId: string;
  version: number;
  /** The key that signed it: for a genesis or a reset the new identity, otherwise the identity already in force. */
  identityKey: Uint8Array;
  devices: ListedDevice[];
  at: number;
}

const encodeDevices = (devices: ListedDevice[]) => putFrames(devices.map((d) => putFrames([utf8(d.deviceId), d.deviceKey])));
const decodeDevices = (bytes: Uint8Array): ListedDevice[] =>
  readFrames(bytes).map((frame) => {
    const [id, key] = readFrames(frame);
    if (!id || !key || key.length !== KEY_BYTES) throw new Error("a listed device is malformed");
    return { deviceId: text(id), deviceKey: key };
  });

const logBody = (e: LogEntry) => putFrames([utf8(LOG_MAGIC), Uint8Array.of(e.kind), utf8(e.userId), u32(e.version), e.identityKey, encodeDevices(e.devices), u64(e.at)]);

/** One entry of a person's key log: a signed device list. `identity` is the key that signs (the new one for a genesis or a reset). */
export async function signLogEntry(identity: Identity, entry: Omit<LogEntry, "identityKey">): Promise<Uint8Array> {
  const body = logBody({ ...entry, identityKey: identity.publicKey });
  return putFrames([body, await sign(identity, LOG_DOMAIN, body)]);
}

export async function parseLogEntry(bytes: Uint8Array): Promise<LogEntry> {
  try {
    const [body, signature] = readFrames(bytes);
    const p = readFrames(body);
    if (p.length !== 7 || text(p[0]) !== LOG_MAGIC) throw new Error("not an entry of this version");
    if (p[1].length !== 1 || ![1, 2, 3].includes(p[1][0])) throw new Error("an entry of an unknown kind");
    const entry: LogEntry = { kind: p[1][0] as LogKind, userId: text(p[2]), version: readU32(p[3]), identityKey: p[4], devices: decodeDevices(p[5]), at: readU64(p[6]) };
    if (entry.identityKey.length !== KEY_BYTES) throw new Error("a key of the wrong size");
    if (!(await verify(entry.identityKey, LOG_DOMAIN, body, signature))) throw new Error("the signature does not match");
    return entry;
  } catch (error) {
    throw new IdentityError("bad_log", `A key log entry is not valid: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What a person's key log says now, after it has been checked from its first entry. It is plain data: a client keeps it. */
export interface PersonKeys {
  userId: string;
  identityKey: string;
  /** How many times the identity was replaced (0 for the one the log began with). */
  generation: number;
  version: number;
  devices: { deviceId: string; deviceKey: string }[];
  /** The hash of the last entry (base64url), and its number on the server. */
  head: string;
  seq: number;
}

export interface StoredLogEntry {
  seq: number;
  prevHash: string;
  entry: string;
  hash: string;
}

/**
 * Checks a person's key log and answers what it says. `from` is what this reader had already checked: the entries must follow
 * it exactly (the first one's `prevHash` is its head), so a server that shows a different history than it showed before is
 * caught as a fork. Every entry is checked on its own too: the chain (`hash = SHA-256(prevHash || entry)`), the signature, the
 * person it names, its version (one more than the one before) and its kind (a genesis only first; a device list only under the
 * identity in force; a reset under a different one).
 */
export async function foldKeyLog(userId: string, entries: StoredLogEntry[], from: PersonKeys | null = null): Promise<PersonKeys> {
  let state = from;
  if (state && state.userId !== userId) throw new IdentityError("bad_log", "A key log state is for another person");
  let prev = state ? fromB64u(state.head) : LOG_START;
  let lastSeq = state?.seq ?? 0;
  for (const stored of entries) {
    const bytes = fromB64u(stored.entry);
    if (!equalBytes(fromB64u(stored.prevHash), prev)) throw new IdentityError("log_fork", "The key log does not continue from where it was last seen");
    const hash = await sha256(prev, bytes);
    if (!equalBytes(fromB64u(stored.hash), hash)) throw new IdentityError("bad_log", "A key log entry does not match its hash");
    if (stored.seq <= lastSeq) throw new IdentityError("bad_log", "The key log is out of order");
    const entry = await parseLogEntry(bytes);
    if (entry.userId !== userId) throw new IdentityError("bad_log", "A key log entry is for another person");
    if (entry.devices.length > MAX_LISTED_DEVICES || new Set(entry.devices.map((d) => d.deviceId)).size !== entry.devices.length) throw new IdentityError("bad_log", "A device list is not valid");
    const identity = toB64u(entry.identityKey);
    if (!state) {
      if (entry.kind !== LOG_KIND.genesis || entry.version !== 1) throw new IdentityError("bad_log", "A key log must begin with a genesis entry");
      state = { userId, identityKey: identity, generation: 0, version: 1, devices: [], head: "", seq: 0 };
    } else {
      if (entry.version !== state.version + 1) throw new IdentityError("bad_log", "A key log entry skips a version");
      if (entry.kind === LOG_KIND.genesis) throw new IdentityError("bad_log", "A genesis entry only begins a log");
      if (entry.kind === LOG_KIND.devices && identity !== state.identityKey) throw new IdentityError("bad_log", "A device list was signed by a key that is not the identity in force");
      if (entry.kind === LOG_KIND.reset && identity === state.identityKey) throw new IdentityError("bad_log", "A reset must name a new identity");
      state = { ...state, identityKey: identity, generation: state.generation + (entry.kind === LOG_KIND.reset ? 1 : 0), version: entry.version };
    }
    state = { ...state, devices: entry.devices.map((d) => ({ deviceId: d.deviceId, deviceKey: toB64u(d.deviceKey) })), head: toB64u(hash), seq: stored.seq };
    prev = hash;
    lastSeq = stored.seq;
  }
  if (!state) throw new IdentityError("bad_log", "There is no key log");
  return state;
}

// ---- safety numbers ----

const SAFETY_ROUNDS = 5200;

/** Thirty digits for one person: SHA-256 of their id and key, hashed on with the key 5200 times (it costs a guesser, not a person). */
async function fingerprint(userId: string, key: Uint8Array): Promise<string> {
  let hash = await sha256(utf8("thecord/safety-number/v1"), utf8(userId), key);
  for (let i = 0; i < SAFETY_ROUNDS; i++) hash = await sha256(hash, key);
  let digits = "";
  for (let i = 0; i < 6; i++) {
    const chunk = hash.subarray(i * 5, i * 5 + 5);
    const value = chunk.reduce((n, byte) => n * 256 + byte, 0);
    digits += String(value % 100000).padStart(5, "0");
  }
  return digits;
}

/** The sixty digits two people compare to be sure each holds the other's key: the same for both, whoever asks. */
export async function safetyNumber(a: { userId: string; identityKey: Uint8Array }, b: { userId: string; identityKey: Uint8Array }): Promise<string> {
  const [first, second] = await Promise.all([fingerprint(a.userId, a.identityKey), fingerprint(b.userId, b.identityKey)]);
  const ordered = first < second ? first + second : second + first;
  return ordered.match(/.{5}/g)!.join(" ");
}

/**
 * The short form of one person's identity: the first twenty of their thirty digits. It is the same whoever asks, so a person reads
 * their own to whoever is about to let them into a server. Finding another key with the same twenty digits takes some 2^66 tries of
 * 5200 hashes each.
 */
export async function shortIdentity(userId: string, identityKey: Uint8Array): Promise<string> {
  return (await fingerprint(userId, identityKey)).slice(0, 20).match(/.{5}/g)!.join(" ");
}

const QR_PREFIX = "TC-SN1:";

/** What the QR code of a safety number holds: both identities, in an order both phones agree on. About 180 bytes, which the encoder takes. */
export function safetyQrPayload(a: { userId: string; identityKey: Uint8Array }, b: { userId: string; identityKey: Uint8Array }): string {
  const [x, y] = a.userId < b.userId ? [a, b] : [b, a];
  return QR_PREFIX + toB64u(putFrames([utf8(x.userId), x.identityKey, utf8(y.userId), y.identityKey]));
}

/** Whether a scanned code says the same as what this device holds for the two people. */
export function matchesScanned(payload: string, a: { userId: string; identityKey: Uint8Array }, b: { userId: string; identityKey: Uint8Array }): boolean {
  return payload === safetyQrPayload(a, b);
}
