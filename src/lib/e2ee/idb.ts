import { StaleStateError, type StateStore } from "./store";
import type { KeyStore, Sealed } from "./vault";

/**
 * The IndexedDB side: one database, two stores. `state` holds the sealed record of each profile; `keys` holds the profile's
 * non-extractable AES key (structured clone keeps a CryptoKey as an opaque handle).
 */
const DB_NAME = "thecord-e2ee";
const DB_VERSION = 1;

function wrap<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
  });
}

export function openDatabase(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
      if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IdbStateStore implements StateStore {
  constructor(private db: IDBDatabase) {}

  async read(profile: string): Promise<Sealed | null> {
    const tx = this.db.transaction("state", "readonly");
    const row = await wrap(tx.objectStore("state").get(profile));
    return row ? (row as Sealed) : null;
  }

  async write(profile: string, expected: number, next: Sealed): Promise<void> {
    const tx = this.db.transaction("state", "readwrite");
    const store = tx.objectStore("state");
    const current = (await wrap(store.get(profile))) as Sealed | undefined;
    if ((current?.version ?? 0) !== expected) {
      tx.abort();
      await done(tx).catch(() => undefined);
      throw new StaleStateError();
    }
    store.put({ version: next.version, iv: next.iv, data: next.data }, profile);
    await done(tx);
  }

  async clear(profile: string): Promise<void> {
    const tx = this.db.transaction(["state", "keys"], "readwrite");
    tx.objectStore("state").delete(profile);
    tx.objectStore("keys").delete(profile);
    await done(tx);
  }
}

export class IdbKeyStore implements KeyStore {
  private pending = new Map<string, Promise<CryptoKey>>();
  constructor(private db: IDBDatabase) {}

  key(profile: string): Promise<CryptoKey> {
    let p = this.pending.get(profile);
    if (!p) {
      p = this.load(profile).catch((error) => {
        this.pending.delete(profile);
        throw error;
      });
      this.pending.set(profile, p);
    }
    return p;
  }

  /** Reads the key, or makes it. The check and the write are one transaction, so two tabs cannot each keep a different key. */
  private async load(profile: string): Promise<CryptoKey> {
    const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const tx = this.db.transaction("keys", "readwrite");
    const store = tx.objectStore("keys");
    const existing = (await wrap(store.get(profile))) as CryptoKey | undefined;
    if (existing) {
      await done(tx);
      return existing;
    }
    store.put(fresh, profile);
    await done(tx);
    return fresh;
  }
}
