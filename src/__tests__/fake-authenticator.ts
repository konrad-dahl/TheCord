// A software WebAuthn authenticator for the tests: it builds the same bytes a browser hands a relying party (the
// attestation object, the authenticator data, the signature), with real keys, so the verification code runs for real.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

type Cbor = number | string | boolean | null | Uint8Array | Cbor[] | Map<Cbor, Cbor>;

export function encodeCbor(value: Cbor): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const text = Buffer.from(value);
    return Buffer.concat([head(3, text.length), text]);
  }
  if (typeof value === "boolean") return Buffer.from([value ? 0xf5 : 0xf4]);
  if (value === null) return Buffer.from([0xf6]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [encodeCbor(k), encodeCbor(v)])]);
}

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

export const FLAGS = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 };

export interface AuthenticatorOptions {
  rpId?: string;
  origin?: string;
  algorithm?: "ES256" | "RS256";
  /** Flags a ceremony reports; user presence and verification by default. */
  flags?: number;
  prf?: boolean;
}

export class FakeAuthenticator {
  readonly credentialId = randomBytes(32);
  counter = 0;
  private readonly privateKey: KeyObject;
  private readonly coseKey: Map<Cbor, Cbor>;

  constructor(private readonly options: AuthenticatorOptions = {}) {
    if (options.algorithm === "RS256") {
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const jwk = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.coseKey = new Map<Cbor, Cbor>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, "base64url")], [-2, Buffer.from(jwk.e!, "base64url")]]);
    } else {
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.coseKey = new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
    }
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  private get rpId() {
    return this.options.rpId ?? "localhost";
  }
  private get origin() {
    return this.options.origin ?? "http://localhost:3000";
  }
  private get flags() {
    return this.options.flags ?? FLAGS.UP | FLAGS.UV;
  }

  private authData(withCredential: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const parts = [sha256(this.rpId), Buffer.from([this.flags | (withCredential ? FLAGS.AT : 0)]), counter];
    if (withCredential) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), length, this.credentialId, encodeCbor(this.coseKey));
    }
    return Buffer.concat(parts);
  }

  private clientData(type: string, challenge: string, origin = this.origin): string {
    return b64u(Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false })));
  }

  /** What the browser sends to POST .../passkeys/register/verify as `credential`. */
  create(challenge: string, override: { origin?: string; type?: string } = {}) {
    const attestationObject = encodeCbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.authData(true)]]));
    return {
      id: this.id,
      clientDataJSON: this.clientData(override.type ?? "webauthn.create", challenge, override.origin),
      attestationObject: b64u(attestationObject),
      transports: ["internal", "hybrid"],
      extensions: { prf: { enabled: this.options.prf === true } },
    };
  }

  /** What the browser sends to POST .../verify as `credential` for a passkey check. */
  get(challenge: string, override: { origin?: string } = {}) {
    this.counter += 1;
    const authenticatorData = this.authData(false);
    const clientDataJSON = this.clientData("webauthn.get", challenge, override.origin);
    const signed = Buffer.concat([authenticatorData, sha256(Buffer.from(clientDataJSON, "base64url"))]);
    const signature = this.privateKey.asymmetricKeyType === "ec" ? sign("sha256", signed, { key: this.privateKey, dsaEncoding: "der" }) : sign("sha256", signed, this.privateKey);
    return { id: this.id, clientDataJSON, authenticatorData: b64u(authenticatorData), signature: b64u(signature) };
  }
}
