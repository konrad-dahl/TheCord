import { concat, putFrames, readFrames, text, utf8 } from "./bytes";
import { crockfordDecode, crockfordEncode, groupText } from "./crockford";
import { SEED_BYTES, sha256 } from "./identity";

/**
 * Recovery of a person's identity (audit 2.2.7, D-0417). Two secrets let a person get it back after every device is gone, and the
 * server holds neither:
 *
 *  - the recovery key: 32 random bytes the person writes down (shown in Crockford base32 with a two-byte check, so a typo is
 *    caught before anything is sent). It is the key of the secret-storage blob, which holds the identity seed;
 *  - a passkey of TheCord's own with the PRF extension: its 32-byte output for a fixed salt wraps the same recovery key, so the
 *    person unlocks with a fingerprint or a face and never types it.
 *
 * From each secret two independent values are derived (HKDF-SHA256): a key that encrypts, and a `proof`. The proof is what the
 * server is shown to release the blob; it keeps only SHA-256 of it, and counts every wrong one (ten lock the blob). Neither the
 * encryption key nor the recovery key ever leaves the browser.
 */
export class RecoveryError extends Error {
  constructor(
    public code: "malformed" | "checksum" | "cannot_open",
    message: string,
  ) {
    super(message);
    this.name = "RecoveryError";
  }
}

export const RECOVERY_KEY_BYTES = 32;
const CHECK_BYTES = 2;
const BLOB_MAGIC = "TCRB1";
const WRAP_MAGIC = "TCRW1";

/**
 * What a person is told wherever the recovery key is shown or asked for, and the one sentence the acknowledgement stands for.
 * The test of this package holds both languages to it.
 */
export const RECOVERY_LOSS_WARNING = {
  en: "If you lose every device and this key, your identity and your message history are gone. TheCord cannot recover them.",
  sv: "Om du förlorar alla dina enheter och den här nyckeln är din identitet och din meddelandehistorik borta. TheCord kan inte återställa dem.",
};

async function check(secret: Uint8Array): Promise<Uint8Array> {
  return (await sha256(utf8("thecord/recovery-key-check/v1"), secret)).subarray(0, CHECK_BYTES);
}

/** A new recovery key: the bytes, and the text the person copies (eleven groups of five characters). */
export async function newRecoveryKey(): Promise<{ secret: Uint8Array; text: string }> {
  const secret = crypto.getRandomValues(new Uint8Array(RECOVERY_KEY_BYTES));
  return { secret, text: await formatRecoveryKey(secret) };
}

export async function formatRecoveryKey(secret: Uint8Array): Promise<string> {
  return groupText(crockfordEncode(concat(secret, await check(secret))));
}

/** The bytes of a typed recovery key; a typo (a wrong character or a missing one) is `checksum` or `malformed`, found before the network is used. */
export async function parseRecoveryKey(typed: string): Promise<Uint8Array> {
  const bytes = crockfordDecode(typed, RECOVERY_KEY_BYTES + CHECK_BYTES);
  if (!bytes) throw new RecoveryError("malformed", "That is not a recovery key");
  const secret = bytes.slice(0, RECOVERY_KEY_BYTES);
  const sum = await check(secret);
  if (sum[0] !== bytes[RECOVERY_KEY_BYTES] || sum[1] !== bytes[RECOVERY_KEY_BYTES + 1]) throw new RecoveryError("checksum", "The recovery key has a typing mistake");
  return secret;
}

async function derive(secret: Uint8Array, info: string, bits = 256): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32) as BufferSource, info: utf8(info) as BufferSource }, base, bits));
}

const aesKey = (raw: Uint8Array) => crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);

async function encrypt(key: CryptoKey, plain: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource }, key, plain as BufferSource));
  return putFrames([iv, sealed]);
}

async function decrypt(key: CryptoKey, packed: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  try {
    const [iv, sealed] = readFrames(packed);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource }, key, sealed as BufferSource));
  } catch {
    throw new RecoveryError("cannot_open", "The recovery key does not open the stored secrets");
  }
}

/** What the server is shown for the recovery key (it is shown the same value again to release the blob). Base64url of 32 bytes. */
export async function recoveryProof(secret: Uint8Array): Promise<Uint8Array> {
  return derive(secret, "thecord/recovery/v1/proof");
}

export interface SecretStorage {
  identitySeed: Uint8Array;
}

/** The secret-storage blob: the identity seed, sealed under the recovery key and bound to the person it is for. */
export async function sealSecretStorage(secret: Uint8Array, userId: string, secrets: SecretStorage): Promise<Uint8Array> {
  const key = await aesKey(await derive(secret, "thecord/recovery/v1/blob"));
  const inner = await encrypt(key, putFrames([utf8(BLOB_MAGIC), secrets.identitySeed]), utf8(`thecord/recovery/v1|${userId}`));
  return putFrames([utf8(BLOB_MAGIC), inner]);
}

export async function openSecretStorage(secret: Uint8Array, userId: string, blob: Uint8Array): Promise<SecretStorage> {
  const [magic, inner] = readFrames(blob);
  if (!magic || text(magic) !== BLOB_MAGIC || !inner) throw new RecoveryError("cannot_open", "That is not a secret-storage blob of this version");
  const key = await aesKey(await derive(secret, "thecord/recovery/v1/blob"));
  const [m, seed] = readFrames(await decrypt(key, inner, utf8(`thecord/recovery/v1|${userId}`)));
  if (!m || text(m) !== BLOB_MAGIC || !seed || seed.length !== SEED_BYTES) throw new RecoveryError("cannot_open", "The stored secrets are not in the form expected");
  return { identitySeed: seed };
}

// ---- the passkey path ----

/** The salt the PRF extension is asked to evaluate: a constant, so the same passkey gives the same output on every device it is on. */
export async function prfSalt(): Promise<Uint8Array> {
  return sha256(utf8("thecord/recovery/v1/prf-salt"));
}

/** What the server keeps for one passkey: the recovery key wrapped under its PRF output, and the proof to release it. */
export async function wrapForPasskey(prfOutput: Uint8Array, userId: string, credentialId: string, secret: Uint8Array): Promise<{ wrap: Uint8Array; proof: Uint8Array }> {
  const key = await aesKey(await derive(prfOutput, "thecord/recovery/v1/passkey-wrap"));
  const wrap = await encrypt(key, putFrames([utf8(WRAP_MAGIC), secret]), utf8(`thecord/recovery/v1/passkey|${userId}|${credentialId}`));
  return { wrap, proof: await derive(prfOutput, "thecord/recovery/v1/passkey-proof") };
}

export async function passkeyProof(prfOutput: Uint8Array): Promise<Uint8Array> {
  return derive(prfOutput, "thecord/recovery/v1/passkey-proof");
}

export async function unwrapWithPasskey(prfOutput: Uint8Array, userId: string, credentialId: string, wrap: Uint8Array): Promise<Uint8Array> {
  const key = await aesKey(await derive(prfOutput, "thecord/recovery/v1/passkey-wrap"));
  const [magic, secret] = readFrames(await decrypt(key, wrap, utf8(`thecord/recovery/v1/passkey|${userId}|${credentialId}`)));
  if (!magic || text(magic) !== WRAP_MAGIC || !secret || secret.length !== RECOVERY_KEY_BYTES) throw new RecoveryError("cannot_open", "The wrapped recovery key is not in the form expected");
  return secret;
}
