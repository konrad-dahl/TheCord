import type { Sealed } from "./vault";

/** Where the sealed state of a profile is kept. */
export class StaleStateError extends Error {
  constructor() {
    super("The stored state changed under this writer");
    this.name = "StaleStateError";
  }
}

export interface StateStore {
  read(profile: string): Promise<Sealed | null>;
  /** Writes `next` only if the stored version is `expected` (0 for none): a second writer that skipped the lock fails here. */
  write(profile: string, expected: number, next: Sealed): Promise<void>;
  /** Removes the profile's state (a device that signs out). */
  clear(profile: string): Promise<void>;
}

export class MemoryStateStore implements StateStore {
  private records = new Map<string, Sealed>();
  async read(profile: string) {
    const r = this.records.get(profile);
    return r ? { version: r.version, iv: r.iv.slice(), data: r.data.slice() } : null;
  }
  async write(profile: string, expected: number, next: Sealed) {
    if ((this.records.get(profile)?.version ?? 0) !== expected) throw new StaleStateError();
    this.records.set(profile, { version: next.version, iv: next.iv.slice(), data: next.data.slice() });
  }
  async clear(profile: string) {
    this.records.delete(profile);
  }
}
