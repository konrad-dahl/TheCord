import { ENROLMENT_TTL_MS } from "@/lib/e2ee-server/sizes";
import { equalBytes, putFrames, readFrames, text, utf8 } from "./bytes";
import { crockfordEncode, groupText } from "./crockford";
import { KEY_BYTES, SEED_BYTES, sha256 } from "./identity";

/**
 * A new device joins a person who already has an identity: the new device asks, a device that holds the identity answers, and
 * the person ties the two together with a short code read from one screen and typed on the other.
 *
 *  1. The new device makes its keys, an ephemeral ECDH key (P-256) and the code, which is random. It posts a request: its id, its
 *     signature key, the ephemeral public key, a nonce, the time by its own clock, and a check of all that made with the code. The code
 *     is on its screen and is never sent.
 *  2. The person types that code on a device they already use. That device takes the requests the server lists and answers only
 *     the one whose check was made with the typed code, and only while the time in it is at most ten minutes old. A server that changed
 *     any byte of the request (to put its own key or a later time in) cannot make the check again, so the approver finds no request
 *     and approves nothing.
 *  3. The approver certifies the new device, appends the new device list to the key log and sends the identity seed and the
 *     certificate, sealed under the request's ephemeral key and the code together. The new device opens them with its private half and
 *     the code: that is how it knows that the answer is from the device the person typed it on. The server has the request and could seal
 *     an answer to it with an identity of its own making; it does not have the code.
 *
 * The code is 80 bits (sixteen characters of Crockford base32). Finding it from the check in a request takes 2^80 hashes, which nobody
 * can do, in ten minutes or in years. The ten minutes are the approver's own to hold: the server, which keeps the request, is not
 * asked how old it is.
 */
const REQUEST_MAGIC = "TCER3";
const ANSWER_MAGIC = "TCEA2";
export const CODE_CHARS = 16;
const CODE_GROUP = 4;
/** How far the clocks of the two devices may be apart. */
export const ENROLMENT_CLOCK_SKEW_MS = 2 * 60_000;
export const REQUEST_NONCE_BYTES = 16;
const P256_PUBLIC_BYTES = 65;

export interface EnrolmentRequest {
  deviceId: string;
  deviceKey: Uint8Array;
  ephemeralKey: Uint8Array;
  nonce: Uint8Array;
  /** When the new device made the request, in milliseconds by its own clock. */
  issuedAt: number;
}

export class EnrolmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnrolmentError";
  }
}

/** What came back for this device's request is not from a device that the code was typed on. */
export class EnrolmentAnswerError extends EnrolmentError {
  constructor() {
    super("The answer to the enrolment is not from a device that was told the code");
    this.name = "EnrolmentAnswerError";
  }
}

/** The request is older than it may be (or dated ahead of this device's clock). */
export class EnrolmentExpiredError extends EnrolmentError {
  constructor() {
    super("That code is more than ten minutes old, or the clocks of the two devices differ");
    this.name = "EnrolmentExpiredError";
  }
}

const requestFrames = (r: EnrolmentRequest): Uint8Array[] => [utf8(REQUEST_MAGIC), utf8(r.deviceId), r.deviceKey, r.ephemeralKey, r.nonce, utf8(String(r.issuedAt))];

/** The check of a request, which only who has the code can make. */
async function checkOf(frames: Uint8Array[], code: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", putFrames([utf8("thecord/enrol-check/v3"), utf8(code)]) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, putFrames(frames) as BufferSource));
}

export async function encodeRequest(r: EnrolmentRequest, code: string): Promise<Uint8Array> {
  const frames = requestFrames(r);
  return putFrames([...frames, await checkOf(frames, code)]);
}

export function decodeRequest(bytes: Uint8Array): EnrolmentRequest {
  const p = readFrames(bytes);
  if (p.length !== 7 || text(p[0]) !== REQUEST_MAGIC || !/^\d{1,15}$/.test(text(p[5]))) throw new EnrolmentError("Not an enrolment request");
  const request = { deviceId: text(p[1]), deviceKey: p[2], ephemeralKey: p[3], nonce: p[4], issuedAt: Number(text(p[5])) };
  if (request.deviceKey.length !== KEY_BYTES || request.ephemeralKey.length !== P256_PUBLIC_BYTES || request.nonce.length !== REQUEST_NONCE_BYTES) throw new EnrolmentError("An enrolment request has a key of the wrong size");
  return request;
}

/** Throws unless the request is inside its ten minutes at `now`, by the clock of the device that asks. */
export function requireFresh(request: EnrolmentRequest, now: number): void {
  const age = now - request.issuedAt;
  if (age > ENROLMENT_TTL_MS + ENROLMENT_CLOCK_SKEW_MS || age < -ENROLMENT_CLOCK_SKEW_MS) throw new EnrolmentExpiredError();
}

/** A new code: sixteen characters at random, in groups of four. */
export const newCode = (): string => groupText(crockfordEncode(crypto.getRandomValues(new Uint8Array((CODE_CHARS * 5) / 8))), CODE_GROUP);

/** Whether a request was made with this code (as `normalizeCode` gives it), byte for byte as it is. */
export async function madeWith(request: Uint8Array, code: string): Promise<boolean> {
  let frames: Uint8Array[];
  try {
    decodeRequest(request);
    frames = readFrames(request);
  } catch {
    return false;
  }
  return equalBytes(frames[6], await checkOf(frames.slice(0, 6), code));
}

/** What a person typed, as the sixteen characters it stands for (case, dashes and spaces do not matter). */
export const normalizeCode = (typed: string): string => {
  const clean = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return groupText(clean, CODE_GROUP);
};

export interface EphemeralKeys {
  /** PKCS#8 of the private half, for the sealed state until the answer comes. */
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

export async function newEphemeral(): Promise<EphemeralKeys> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    privateKey: new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  };
}

async function sealingKey(privatePkcs8: Uint8Array, otherPublic: Uint8Array, code: string, requestHash: Uint8Array): Promise<CryptoKey> {
  const priv = await crypto.subtle.importKey("pkcs8", privatePkcs8 as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const pub = await crypto.subtle.importKey("raw", otherPublic as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
  const base = await crypto.subtle.importKey("raw", putFrames([shared, utf8(code)]) as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: requestHash as BufferSource, info: utf8("thecord/enrol/v2") as BufferSource },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** The approver's answer: its own ephemeral key, and the seed and the certificate sealed under what the two keys share and the code. */
export async function sealAnswer(request: Uint8Array, code: string, seed: Uint8Array, certificate: Uint8Array): Promise<Uint8Array> {
  const parsed = decodeRequest(request);
  const mine = await newEphemeral();
  const requestHash = await sha256(request);
  const key = await sealingKey(mine.privateKey, parsed.ephemeralKey, code, requestHash);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: requestHash as BufferSource }, key, putFrames([seed, certificate]) as BufferSource));
  return putFrames([utf8(ANSWER_MAGIC), mine.publicKey, iv, sealed]);
}

/** Opens the answer to this device's request with the private half and the code it kept. Fails for one made for another request or without the code. */
export async function openAnswer(request: Uint8Array, code: string, privateKey: Uint8Array, answer: Uint8Array): Promise<{ seed: Uint8Array; certificate: Uint8Array }> {
  try {
    const [magic, theirKey, iv, sealed] = readFrames(answer);
    if (!magic || text(magic) !== ANSWER_MAGIC || theirKey.length !== P256_PUBLIC_BYTES) throw new Error("not an answer");
    const requestHash = await sha256(request);
    const key = await sealingKey(privateKey, theirKey, code, requestHash);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: requestHash as BufferSource }, key, sealed as BufferSource));
    const [seed, certificate] = readFrames(plain);
    if (!seed || seed.length !== SEED_BYTES || !certificate) throw new Error("not an answer");
    return { seed, certificate };
  } catch {
    throw new EnrolmentAnswerError();
  }
}
