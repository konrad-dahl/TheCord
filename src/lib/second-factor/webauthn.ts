import { createHash, createPublicKey, randomBytes, verify as cryptoVerify, type KeyObject } from "node:crypto";
import { decodeCbor, type CborValue } from "./cbor";

/**
 * WebAuthn relying-party checks (W3C Web Authentication Level 2, sections 7.1 and 7.2) on node:crypto, for the two
 * things TheCord does with a passkey: register one, and have it sign a challenge. No attestation is asked for or trusted
 * (`attestation: "none"`): a passkey is checked by the signature it makes, not by who made the authenticator. Every
 * ceremony requires user verification (a PIN, a fingerprint or a face), because the passkey is a factor on its own and
 * not a bare "something you have". Keys: ES256 (-7) and RS256 (-257), the two every platform offers.
 */

export const COSE_ES256 = -7;
export const COSE_RS256 = -257;

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

export class WebAuthnError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = "WebAuthnError";
  }
}

export const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
export const fromB64u = (text: string): Buffer => Buffer.from(text, "base64url");
export const newChallenge = (): string => b64u(randomBytes(32));

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function parseClientData(clientDataJSON: string, type: "webauthn.create" | "webauthn.get", challenge: string, origins: string[]): Buffer {
  const raw = fromB64u(clientDataJSON);
  let data: ClientData;
  try {
    data = JSON.parse(raw.toString("utf8")) as ClientData;
  } catch {
    throw new WebAuthnError("client_data", "clientDataJSON is not JSON");
  }
  if (data.type !== type) throw new WebAuthnError("type", "Wrong ceremony type");
  if (typeof data.challenge !== "string" || data.challenge !== challenge) throw new WebAuthnError("challenge", "Wrong challenge");
  if (typeof data.origin !== "string" || !origins.includes(data.origin.toLowerCase())) throw new WebAuthnError("origin", "Wrong origin");
  if (data.crossOrigin === true) throw new WebAuthnError("origin", "Cross-origin ceremony");
  return raw;
}

interface AuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  credentialId?: Buffer;
  coseKey?: Map<CborValue, CborValue>;
}

function parseAuthenticatorData(data: Buffer, expectAttestedKey: boolean): AuthenticatorData {
  if (data.length < 37) throw new WebAuthnError("authenticator_data", "Authenticator data too short");
  const flags = data[32];
  const out: AuthenticatorData = { rpIdHash: data.subarray(0, 32), flags, counter: data.readUInt32BE(33) };
  if (expectAttestedKey) {
    if (!(flags & FLAG_AT)) throw new WebAuthnError("authenticator_data", "No credential in the response");
    let at = 37 + 16; // after the AAGUID
    if (data.length < at + 2) throw new WebAuthnError("authenticator_data", "Authenticator data too short");
    const idLength = data.readUInt16BE(at);
    at += 2;
    if (idLength < 16 || idLength > 1023 || data.length < at + idLength) throw new WebAuthnError("authenticator_data", "Bad credential id");
    out.credentialId = data.subarray(at, at + idLength);
    at += idLength;
    let decoded;
    try {
      decoded = decodeCbor(data.subarray(at));
    } catch {
      throw new WebAuthnError("public_key", "The public key is unreadable");
    }
    if (!(decoded.value instanceof Map)) throw new WebAuthnError("public_key", "The public key is not a COSE key");
    out.coseKey = decoded.value;
  }
  return out;
}

const rpIdHash = (rpId: string): Buffer => createHash("sha256").update(rpId).digest();

function checkFlags(auth: AuthenticatorData, rp: string): void {
  if (!auth.rpIdHash.equals(rpIdHash(rp))) throw new WebAuthnError("rp_id", "Signed for another site");
  if (!(auth.flags & FLAG_UP)) throw new WebAuthnError("user_present", "No user presence");
  if (!(auth.flags & FLAG_UV)) throw new WebAuthnError("user_verified", "No user verification");
  if (auth.flags & FLAG_BS && !(auth.flags & FLAG_BE)) throw new WebAuthnError("flags", "Backed up but not eligible");
}

/** The public key of a COSE key as an SPKI DER, with the algorithm it signs with. */
export function coseToSpki(key: Map<CborValue, CborValue>): { spki: Buffer; alg: number } {
  const alg = key.get(3);
  const b = (label: number): Buffer => {
    const value = key.get(label);
    if (!(value instanceof Uint8Array)) throw new WebAuthnError("public_key", "Key part missing");
    return Buffer.from(value);
  };
  if (key.get(1) === 2 && alg === COSE_ES256 && key.get(-1) === 1) {
    const x = b(-2);
    const y = b(-3);
    if (x.length !== 32 || y.length !== 32) throw new WebAuthnError("public_key", "Bad EC point");
    const jwk = { kty: "EC", crv: "P-256", x: b64u(x), y: b64u(y) };
    return { spki: createPublicKey({ key: jwk, format: "jwk" }).export({ type: "spki", format: "der" }), alg };
  }
  if (key.get(1) === 3 && alg === COSE_RS256) {
    const n = b(-1);
    if (n.length < 256) throw new WebAuthnError("public_key", "RSA key under 2048 bits");
    const jwk = { kty: "RSA", n: b64u(n), e: b64u(b(-2)) };
    return { spki: createPublicKey({ key: jwk, format: "jwk" }).export({ type: "spki", format: "der" }), alg };
  }
  throw new WebAuthnError("public_key", "Key type not supported");
}

export interface RegisteredCredential {
  credentialId: string;
  publicKey: Buffer;
  counter: number;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
  transports: string[];
  prfEnabled: boolean;
}

const TRANSPORTS = new Set(["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);

export interface RegistrationResponse {
  id: string;
  clientDataJSON: string;
  attestationObject: string;
  transports?: unknown;
  /** The result of `credential.getClientExtensionResults()`. */
  extensions?: unknown;
}

export function verifyRegistration(response: RegistrationResponse, expected: { challenge: string; origins: string[]; rpId: string }): RegisteredCredential {
  parseClientData(response.clientDataJSON, "webauthn.create", expected.challenge, expected.origins);
  let attestation;
  try {
    attestation = decodeCbor(fromB64u(response.attestationObject)).value;
  } catch {
    throw new WebAuthnError("attestation", "The attestation is unreadable");
  }
  const authData = attestation instanceof Map ? attestation.get("authData") : null;
  if (!(authData instanceof Uint8Array)) throw new WebAuthnError("attestation", "No authenticator data");
  const auth = parseAuthenticatorData(Buffer.from(authData), true);
  checkFlags(auth, expected.rpId);
  if (b64u(auth.credentialId!) !== response.id) throw new WebAuthnError("credential_id", "The credential id does not match");
  const { spki } = coseToSpki(auth.coseKey!);
  const prf = (response.extensions as { prf?: { enabled?: unknown } } | undefined)?.prf;
  const transports = Array.isArray(response.transports) ? [...new Set(response.transports.filter((t): t is string => typeof t === "string" && TRANSPORTS.has(t)))] : [];
  return {
    credentialId: response.id,
    publicKey: spki,
    counter: auth.counter,
    deviceType: auth.flags & FLAG_BE ? "multiDevice" : "singleDevice",
    backedUp: Boolean(auth.flags & FLAG_BS),
    transports,
    prfEnabled: prf?.enabled === true,
  };
}

export interface AssertionResponse {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface StoredCredential {
  publicKey: Uint8Array;
  counter: number;
}

export function verifyAssertion(
  response: AssertionResponse,
  stored: StoredCredential,
  expected: { challenge: string; origins: string[]; rpId: string },
): { counter: number; backedUp: boolean } {
  const clientData = parseClientData(response.clientDataJSON, "webauthn.get", expected.challenge, expected.origins);
  const authData = fromB64u(response.authenticatorData);
  const auth = parseAuthenticatorData(authData, false);
  checkFlags(auth, expected.rpId);
  const key: KeyObject = createPublicKey({ key: Buffer.from(stored.publicKey), format: "der", type: "spki" });
  const signed = Buffer.concat([authData, createHash("sha256").update(clientData).digest()]);
  const signature = fromB64u(response.signature);
  const good = key.asymmetricKeyType === "ec" ? cryptoVerify("sha256", signed, { key, dsaEncoding: "der" }, signature) : cryptoVerify("sha256", signed, key, signature);
  if (!good) throw new WebAuthnError("signature", "The signature does not match");
  // A counter that does not move forward, when either side counts at all, is a copied credential (section 7.2 step 21).
  if ((auth.counter !== 0 || stored.counter !== 0) && auth.counter <= stored.counter) throw new WebAuthnError("counter", "The signature counter went back");
  return { counter: auth.counter, backedUp: Boolean(auth.flags & FLAG_BS) };
}
