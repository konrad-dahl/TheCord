// The page of the two-browser check (e2e/e2ee-browsers.mjs): it only hands the package's client to the script that drives it.
import { E2eeClient } from "../../src/lib/e2ee/client";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let client: E2eeClient | null = null;

const api = {
  /** Opens the profile's device; the answer is its id. */
  async open(profile: string, enabled = true): Promise<string> {
    client = await E2eeClient.open({ enabled, profile });
    return client.deviceId;
  },
  /** The first device of a person: makes the identity and its recovery key, then finishes the set-up (the device registers). */
  async setUp(): Promise<string> {
    await client!.beginSetup();
    return (await client!.completeSetup(true)).deviceId;
  },
  async groups() {
    return client!.groups();
  },
  async joinWelcomes() {
    return client!.joinWelcomes();
  },
  async createGroup(serverId: string) {
    return client!.createGroup(serverId);
  },
  /** The press of an owner or a moderator, and the addition it allows. */
  async addDevices(groupId: string, userId: string) {
    const found = await client!.applicant(groupId, userId);
    if (found) await client!.approvePerson(groupId, userId, found.key);
    return client!.addDevices(groupId, userId);
  },
  async removeDevices(groupId: string, deviceIds: string[]) {
    return client!.removeDevices(groupId, deviceIds);
  },
  async commit(groupId: string) {
    return client!.commit(groupId);
  },
  async send(groupId: string, text: string) {
    return client!.send(groupId, encoder.encode(text));
  },
  /** The messages not yet acknowledged, as text; they are acknowledged. */
  async receive(groupId: string): Promise<string[]> {
    const got = await client!.receive(groupId);
    if (got.length) await client!.ack(groupId, got[got.length - 1].seq);
    return got.map((m) => (m.plaintext ? decoder.decode(m.plaintext) : `(unreadable: ${m.error})`));
  },
  /** What the page can see of the stored state: the record's size, whether the key is extractable, and whether `needle` is in the bytes. */
  async inspect(profile: string, needles: string[]) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("thecord-e2ee");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = <T>(store: string) =>
      new Promise<T>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).get(profile);
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => reject(request.error);
      });
    const record = await read<{ version: number; iv: Uint8Array; data: Uint8Array }>("state");
    const key = await read<CryptoKey>("keys");
    const latin = Array.from(record.data, (b) => String.fromCharCode(b)).join("");
    db.close();
    return {
      version: record.version,
      bytes: record.data.length,
      keyIsCryptoKey: key instanceof CryptoKey,
      keyExtractable: key.extractable,
      keyAlgorithm: key.algorithm.name,
      containsNeedle: needles.some((n) => latin.includes(n)),
    };
  },
  async databases() {
    return (await indexedDB.databases()).map((d) => d.name);
  },
};

declare global {
  interface Window {
    e2ee: typeof api;
    workersMade: number;
  }
}

// Counts the workers the page starts, for the check that a switch that is off starts none.
window.workersMade = 0;
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    window.workersMade += 1;
  }
};
window.e2ee = api;
