import { utf8 } from "./bytes";

/**
 * The state of a profile is kept encrypted: AES-256-GCM under a key the browser holds as a non-extractable CryptoKey (it can
 * be used by code of this origin, and cannot be read out as bytes), with the profile and the version of the record as
 * associated data, so a record copied to another profile or put back in an older version does not open. This protects the
 * stored bytes (a copied profile folder, a database export, a backup) and not a page whose own scripts have been taken over;
 * `KeyStore` is the place to put a key that needs a person (a passphrase, a passkey) later.
 */
export interface Sealed {
  version: number;
  iv: Uint8Array;
  data: Uint8Array;
}

export interface KeyStore {
  /** The profile's key, made on first use. */
  key(profile: string): Promise<CryptoKey>;
}

const aad = (profile: string, version: number) => utf8(`thecord-e2ee/v1|${profile}|${version}`);

export class Vault {
  constructor(
    private keys: KeyStore,
    private subtle: SubtleCrypto = crypto.subtle,
  ) {}

  async seal(profile: string, version: number, plaintext: Uint8Array): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.keys.key(profile);
    const data = new Uint8Array(await this.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(profile, version) as BufferSource }, key, plaintext as BufferSource));
    return { version, iv, data };
  }

  async open(profile: string, sealed: Sealed): Promise<Uint8Array> {
    const key = await this.keys.key(profile);
    const plain = await this.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv as BufferSource, additionalData: aad(profile, sealed.version) as BufferSource },
      key,
      sealed.data as BufferSource,
    );
    return new Uint8Array(plain);
  }
}

/** A key kept in memory: for tests, where nothing outlives the process. */
export class MemoryKeyStore implements KeyStore {
  private keys = new Map<string, Promise<CryptoKey>>();
  key(profile: string): Promise<CryptoKey> {
    let key = this.keys.get(profile);
    if (!key) {
      key = crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      this.keys.set(profile, key);
    }
    return key;
  }
}
