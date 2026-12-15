/**
 * One tab writes at a time. A profile's state lives in one IndexedDB record that every tab of the origin can reach, so every
 * change to it is made inside a lock of the Web Locks API with the profile's name: another tab (and another worker) waits for
 * the lock, then reads what the first one wrote. A read that does not change anything takes the lock in `shared` mode.
 */
export type LockMode = "exclusive" | "shared";

export interface LockProvider {
  request<T>(name: string, mode: LockMode, fn: () => Promise<T>): Promise<T>;
}

export class LocksUnavailableError extends Error {
  constructor() {
    super("This browser has no Web Locks, so the encryption state cannot be shared between tabs safely");
    this.name = "LocksUnavailableError";
  }
}

export const lockName = (profile: string) => `thecord-e2ee:${profile}`;

/** The browser's locks (`navigator.locks`). Refuses to run without them rather than run unlocked. */
export function webLocks(): LockProvider {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) throw new LocksUnavailableError();
  return { request: (name, mode, fn) => locks.request(name, { mode }, fn) as Promise<never> };
}
