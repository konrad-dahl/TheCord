// @vitest-environment node
// The identity layer's bytes, with no server and no wasm: the identity key and what it certifies, the key log's rules, safety
// numbers and their QR text, the recovery key and what is sealed under it or under a passkey's PRF output, and the enrolment code.
import { describe, expect, it } from "vitest";
import { equalBytes, putFrames, toB64u, utf8 } from "@/lib/e2ee/bytes";
import { crockfordDecode, crockfordEncode } from "@/lib/e2ee/crockford";
import { decodeRequest, encodeRequest, madeWith, newCode, newEphemeral, normalizeCode, openAnswer, sealAnswer, EnrolmentAnswerError, EnrolmentError } from "@/lib/e2ee/enrol";
import {
  foldKeyLog,
  identityFromSeed,
  IdentityError,
  issueCertificate,
  LOG_KIND,
  LOG_START,
  matchesScanned,
  newIdentity,
  parseCertificate,
  safetyNumber,
  safetyQrPayload,
  sha256,
  signLogEntry,
  verifyCertificate,
  type Identity,
  type StoredLogEntry,
} from "@/lib/e2ee/identity";
import {
  formatRecoveryKey,
  newRecoveryKey,
  openSecretStorage,
  parseRecoveryKey,
  passkeyProof,
  prfSalt,
  RECOVERY_LOSS_WARNING,
  recoveryProof,
  RecoveryError,
  sealSecretStorage,
  unwrapWithPasskey,
  wrapForPasskey,
} from "@/lib/e2ee/recovery";
import { qrSvg } from "@/lib/second-factor/qr";

const dev = (n: number) => ({ deviceId: `00000000-0000-4000-8000-00000000000${n}`, deviceKey: new Uint8Array(32).fill(n) });

describe("the identity key and the certificates it signs", () => {
  it("is the same key for the same seed, which is how a restore reproduces an identity", async () => {
    const a = await newIdentity();
    const again = await identityFromSeed(a.seed);
    expect(equalBytes(a.publicKey, again.publicKey)).toBe(true);
    expect(equalBytes((await newIdentity()).publicKey, a.publicKey)).toBe(false);
  });

  it("certifies a device for a person, and a reader checks the person, the key and the device", async () => {
    const id = await newIdentity();
    const bytes = await issueCertificate(id, { userId: "u1", deviceId: "d1", deviceKey: new Uint8Array(32).fill(7), issuedAt: 1_800_000_000_000 });
    const cert = await verifyCertificate(bytes, { userId: "u1", identityKey: id.publicKey, deviceId: "d1" });
    expect(cert).toMatchObject({ userId: "u1", deviceId: "d1", issuedAt: 1_800_000_000_000 });
    expect(cert.deviceKey).toEqual(new Uint8Array(32).fill(7));
    await expect(verifyCertificate(bytes, { userId: "u2", identityKey: id.publicKey })).rejects.toThrow(/another person/);
    await expect(verifyCertificate(bytes, { userId: "u1", identityKey: (await newIdentity()).publicKey })).rejects.toThrow(/not signed by the person's identity key/);
    await expect(verifyCertificate(bytes, { userId: "u1", identityKey: id.publicKey, deviceId: "d2" })).rejects.toThrow(/another device/);
  });

  it("refuses a certificate with a changed byte, a swapped device key, a signature of another key and junk", async () => {
    const id = await newIdentity();
    const bytes = await issueCertificate(id, { userId: "u1", deviceId: "d1", deviceKey: new Uint8Array(32).fill(7), issuedAt: 5 });
    for (let at = 0; at < bytes.length; at += 7) {
      const bad = bytes.slice();
      bad[at] ^= 1;
      await expect(parseCertificate(bad), `byte ${at}`).rejects.toBeInstanceOf(IdentityError);
    }
    // a certificate the attacker signed with their own key is a valid certificate of the attacker's key, not of the person's
    const attacker = await newIdentity();
    const forged = await issueCertificate(attacker, { userId: "u1", deviceId: "d1", deviceKey: new Uint8Array(32).fill(9), issuedAt: 5 });
    await expect(verifyCertificate(forged, { userId: "u1", identityKey: id.publicKey })).rejects.toThrow(/not signed/);
    for (const junk of [new Uint8Array(0), utf8("hello"), putFrames([utf8("a"), utf8("b")]), new Uint8Array(400).fill(1)]) await expect(parseCertificate(junk)).rejects.toBeInstanceOf(IdentityError);
  });
});

/** The rows a server would hold for a list of entries. */
async function chain(entries: Uint8Array[], first = 1): Promise<StoredLogEntry[]> {
  const rows: StoredLogEntry[] = [];
  let prev = LOG_START;
  for (const [i, entry] of entries.entries()) {
    const hash = await sha256(prev, entry);
    rows.push({ seq: first + i, prevHash: toB64u(prev), entry: toB64u(entry), hash: toB64u(hash) });
    prev = hash;
  }
  return rows;
}
const entry = (id: Identity, kind: (typeof LOG_KIND)[keyof typeof LOG_KIND], version: number, devices = [dev(1)], userId = "u1") => signLogEntry(id, { kind, userId, version, devices, at: 1000 + version });

describe("the key log", () => {
  it("is read from its first entry to what it says now: the identity in force and the signed device list", async () => {
    const id = await newIdentity();
    const rows = await chain([await entry(id, LOG_KIND.genesis, 1), await entry(id, LOG_KIND.devices, 2, [dev(1), dev(2)]), await entry(id, LOG_KIND.devices, 3, [dev(2)])]);
    const state = await foldKeyLog("u1", rows);
    expect(state).toMatchObject({ userId: "u1", identityKey: toB64u(id.publicKey), generation: 0, version: 3, seq: 3 });
    expect(state.devices.map((d) => d.deviceId)).toEqual([dev(2).deviceId]);
    expect(state.head).toBe(rows[2].hash);
  });

  it("can be read in pieces: a reader keeps what it checked and continues from it", async () => {
    const id = await newIdentity();
    const rows = await chain([await entry(id, LOG_KIND.genesis, 1), await entry(id, LOG_KIND.devices, 2, [dev(1), dev(2)])]);
    const first = await foldKeyLog("u1", rows.slice(0, 1));
    expect(await foldKeyLog("u1", rows.slice(1), first)).toEqual(await foldKeyLog("u1", rows));
  });

  it("counts a reset as a new identity, signed by the new key", async () => {
    const old = await newIdentity();
    const fresh = await newIdentity();
    const rows = await chain([await entry(old, LOG_KIND.genesis, 1), await entry(fresh, LOG_KIND.reset, 2, [dev(3)])]);
    const state = await foldKeyLog("u1", rows);
    expect(state).toMatchObject({ identityKey: toB64u(fresh.publicKey), generation: 1 });
  });

  it("catches a server that shows another history than before (a fork)", async () => {
    const id = await newIdentity();
    const seen = await foldKeyLog("u1", await chain([await entry(id, LOG_KIND.genesis, 1)]));
    // another log that begins differently, offered as the continuation
    const other = await newIdentity();
    const rows = await chain([await entry(other, LOG_KIND.genesis, 1), await entry(other, LOG_KIND.devices, 2, [dev(5)])]);
    await expect(foldKeyLog("u1", rows.slice(1), seen)).rejects.toMatchObject({ code: "log_fork" });
    await expect(foldKeyLog("u1", rows, seen)).rejects.toMatchObject({ code: "log_fork" });
  });

  it("refuses every way an entry can be wrong", async () => {
    const id = await newIdentity();
    const attacker = await newIdentity();
    const genesis = await entry(id, LOG_KIND.genesis, 1);
    const bad: [string, Uint8Array[]][] = [
      ["a log that does not begin with a genesis", [await entry(id, LOG_KIND.devices, 1)]],
      ["a genesis at version 2", [await entry(id, LOG_KIND.genesis, 2)]],
      ["a second genesis", [genesis, await entry(id, LOG_KIND.genesis, 2)]],
      ["a version skipped", [genesis, await entry(id, LOG_KIND.devices, 3)]],
      ["a device list signed by a key that is not in force", [genesis, await entry(attacker, LOG_KIND.devices, 2)]],
      ["a reset to the identity already in force", [genesis, await entry(id, LOG_KIND.reset, 2)]],
      ["an entry for another person", [genesis, await entry(id, LOG_KIND.devices, 2, [dev(1)], "u2")]],
      ["one device listed twice", [genesis, await entry(id, LOG_KIND.devices, 2, [dev(1), dev(1)])]],
      ["more devices than a person may have", [genesis, await entry(id, LOG_KIND.devices, 2, Array.from({ length: 11 }, (_, i) => ({ deviceId: `d${i}`, deviceKey: new Uint8Array(32) })))]],
    ];
    for (const [what, list] of bad) await expect(foldKeyLog("u1", await chain(list)), what).rejects.toBeInstanceOf(IdentityError);
    // a changed byte in an entry (the hash no longer matches, and the signature would not)
    const rows = await chain([genesis]);
    const tampered = { ...rows[0], entry: toB64u(Object.assign(genesis.slice(), { 20: genesis[20] ^ 1 })) };
    await expect(foldKeyLog("u1", [tampered])).rejects.toBeInstanceOf(IdentityError);
    // an entry that is correctly chained and hashed but whose signature is not the key's
    const signed = await entry(id, LOG_KIND.genesis, 1);
    const resigned = signed.slice();
    resigned[resigned.length - 3] ^= 1;
    await expect(foldKeyLog("u1", await chain([resigned]))).rejects.toBeInstanceOf(IdentityError);
    // a hash the server computed wrongly, out-of-order numbers, and no log at all
    await expect(foldKeyLog("u1", [{ ...rows[0], hash: toB64u(new Uint8Array(32)) }])).rejects.toBeInstanceOf(IdentityError);
    await expect(foldKeyLog("u1", [])).rejects.toBeInstanceOf(IdentityError);
    const two = await chain([genesis, await entry(id, LOG_KIND.devices, 2)]);
    await expect(foldKeyLog("u1", [two[0], { ...two[1], seq: 1 }])).rejects.toBeInstanceOf(IdentityError);
  });
});

describe("safety numbers", () => {
  it("are sixty digits, the same for both people whoever asks, and different for any other key or person", async () => {
    const a = { userId: "u-anna", identityKey: (await newIdentity()).publicKey };
    const b = { userId: "u-bertil", identityKey: (await newIdentity()).publicKey };
    const n = await safetyNumber(a, b);
    expect(n).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(await safetyNumber(b, a)).toBe(n);
    expect(await safetyNumber(a, { ...b, identityKey: (await newIdentity()).publicKey })).not.toBe(n);
    expect(await safetyNumber(a, { ...b, userId: "u-bertil2" })).not.toBe(n);
  });

  it("have a QR text both phones make alike, that a QR encoder takes, and that matches only the same two keys", async () => {
    const a = { userId: "clx0abcdefghijklmnopqrstu", identityKey: (await newIdentity()).publicKey };
    const b = { userId: "clx9zyxwvutsrqponmlkjihgf", identityKey: (await newIdentity()).publicKey };
    const text = safetyQrPayload(a, b);
    expect(safetyQrPayload(b, a)).toBe(text);
    expect(qrSvg(text)).toContain("<svg");
    expect(matchesScanned(text, b, a)).toBe(true);
    expect(matchesScanned(text, a, { ...b, identityKey: (await newIdentity()).publicKey })).toBe(false);
  });
});

describe("the recovery key", () => {
  it("is shown in eleven groups of five, read back however it is typed, and checked for typing mistakes", async () => {
    const { secret, text } = await newRecoveryKey();
    expect(text).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){10}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(equalBytes(await parseRecoveryKey(text), secret)).toBe(true);
    expect(equalBytes(await parseRecoveryKey(text.toLowerCase().replace(/-/g, " ")), secret)).toBe(true);
    // one character wrong, a character missing, and text that is not a key
    const chars = text.split("");
    chars[3] = chars[3] === "A" ? "B" : "A";
    await expect(parseRecoveryKey(chars.join(""))).rejects.toMatchObject({ code: "checksum" });
    await expect(parseRecoveryKey(text.slice(0, -1))).rejects.toMatchObject({ code: "malformed" });
    await expect(parseRecoveryKey("hello")).rejects.toBeInstanceOf(RecoveryError);
    expect(await formatRecoveryKey(secret)).toBe(text);
  });

  it("seals the identity seed: only the key opens it, only for the person it was made for", async () => {
    const { secret } = await newRecoveryKey();
    const seed = (await newIdentity()).seed;
    const blob = await sealSecretStorage(secret, "u1", { identitySeed: seed });
    expect(blob.length).toBeLessThan(200);
    expect(Buffer.from(blob).includes(Buffer.from(seed))).toBe(false);
    expect(equalBytes((await openSecretStorage(secret, "u1", blob)).identitySeed, seed)).toBe(true);
    await expect(openSecretStorage((await newRecoveryKey()).secret, "u1", blob)).rejects.toMatchObject({ code: "cannot_open" });
    await expect(openSecretStorage(secret, "u2", blob)).rejects.toMatchObject({ code: "cannot_open" });
    const cut = blob.slice(0, blob.length - 1);
    await expect(openSecretStorage(secret, "u1", cut)).rejects.toBeInstanceOf(Error);
  });

  it("gives the server a proof that is not the key and not the encryption key, different for every key", async () => {
    const { secret } = await newRecoveryKey();
    const proof = await recoveryProof(secret);
    expect(proof).toHaveLength(32);
    expect(equalBytes(proof, secret)).toBe(false);
    expect(equalBytes(proof, await recoveryProof((await newRecoveryKey()).secret))).toBe(false);
    expect(equalBytes(proof, await recoveryProof(secret))).toBe(true);
  });

  it("is unlocked by a passkey's PRF output: the output opens the wrap, a proof of it releases the wrap, and no other output does either", async () => {
    const { secret } = await newRecoveryKey();
    const prf = crypto.getRandomValues(new Uint8Array(32));
    const { wrap, proof } = await wrapForPasskey(prf, "u1", "cred-1", secret);
    expect(equalBytes(await unwrapWithPasskey(prf, "u1", "cred-1", wrap), secret)).toBe(true);
    expect(equalBytes(proof, await passkeyProof(prf))).toBe(true);
    const other = crypto.getRandomValues(new Uint8Array(32));
    await expect(unwrapWithPasskey(other, "u1", "cred-1", wrap)).rejects.toMatchObject({ code: "cannot_open" });
    await expect(unwrapWithPasskey(prf, "u1", "cred-2", wrap)).rejects.toMatchObject({ code: "cannot_open" });
    await expect(unwrapWithPasskey(prf, "u2", "cred-1", wrap)).rejects.toMatchObject({ code: "cannot_open" });
    expect(equalBytes(proof, await recoveryProof(secret))).toBe(false);
    expect(await prfSalt()).toHaveLength(32);
  });

  it("says, in both languages, that losing every device and the key loses the history", () => {
    expect(RECOVERY_LOSS_WARNING.en).toMatch(/lose every device, your message history is gone\. If you lose this key as well/i);
    expect(RECOVERY_LOSS_WARNING.en).toMatch(/your identity is gone too/i);
    expect(RECOVERY_LOSS_WARNING.sv).toMatch(/förlorar du alla enheter är din meddelandehistorik borta/i);
    expect(RECOVERY_LOSS_WARNING.sv).toMatch(/förlorar du dessutom den här nyckeln är även din identitet borta/i);
  });
});

describe("Crockford base32", () => {
  it("round-trips bytes and folds the letters it folds", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(34));
    expect(crockfordDecode(crockfordEncode(bytes), 34)).toEqual(bytes);
    expect(crockfordDecode("O0-IL1".padEnd(0), 3)).toEqual(crockfordDecode("00-111", 3));
    expect(crockfordDecode("U0000", 3)).toBeNull();
  });
});

describe("the enrolment of a new device", () => {
  const make = async () => {
    const ephemeral = await newEphemeral();
    const code = newCode();
    const request = await encodeRequest({ deviceId: "d9", deviceKey: new Uint8Array(32).fill(4), ephemeralKey: ephemeral.publicKey, nonce: crypto.getRandomValues(new Uint8Array(16)), issuedAt: 1_000_000 }, code);
    return { ephemeral, request, code };
  };

  it("is made with a code of sixteen random characters that is not in it, and checks with no other once any byte is changed", async () => {
    const { request, code } = await make();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    expect(newCode()).not.toBe(code);
    expect(await madeWith(request, code)).toBe(true);
    expect(await madeWith(request, newCode())).toBe(false);
    expect(normalizeCode(code.toLowerCase().replaceAll("-", " "))).toBe(code);
    for (const form of [code, code.replaceAll("-", "")]) expect(Buffer.from(request).includes(Buffer.from(form))).toBe(false);
    for (let at = 0; at < request.length; at += 5) {
      const swapped = request.slice();
      swapped[at] ^= 1;
      expect(await madeWith(swapped, code), `byte ${at}`).toBe(false);
    }
  });

  it("answers with the seed and the certificate, sealed so that only the requesting device opens them", async () => {
    const { ephemeral, request, code } = await make();
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const certificate = crypto.getRandomValues(new Uint8Array(200));
    const answer = await sealAnswer(request, code, seed, certificate);
    expect(Buffer.from(answer).includes(Buffer.from(seed))).toBe(false);
    const opened = await openAnswer(request, code, ephemeral.privateKey, answer);
    expect(opened.seed).toEqual(seed);
    expect(opened.certificate).toEqual(certificate);
    // another device's private key, and an answer made for another request
    await expect(openAnswer(request, code, (await newEphemeral()).privateKey, answer)).rejects.toBeInstanceOf(EnrolmentError);
    const second = await make();
    await expect(openAnswer(second.request, second.code, second.ephemeral.privateKey, answer)).rejects.toBeInstanceOf(EnrolmentError);
    // whoever has the request and not the code can seal an answer, and the device takes none of it
    const guessed = await sealAnswer(request, newCode(), seed, certificate);
    await expect(openAnswer(request, code, ephemeral.privateKey, guessed)).rejects.toBeInstanceOf(EnrolmentAnswerError);
    expect(decodeRequest(request).deviceId).toBe("d9");
    expect(decodeRequest(request).issuedAt).toBe(1_000_000);
    expect(() => decodeRequest(putFrames([utf8("x")]))).toThrow(EnrolmentError);
  });
});

