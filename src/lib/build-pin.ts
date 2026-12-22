"use client";

import { useSyncExternalStore } from "react";

/** The sequence of the pinned manifest, the sha384 of its bytes and the sha384 of the key that signed it (the shape src/lib/e2ee/builds.ts sends). */
export interface BuildPin {
  sequence: number;
  hash: string;
  key: string;
  /** The commit the manifest names and the key text that signed it, for BuildInfo to show; the groups compare only the three above. */
  commit?: string;
  publicKey?: string;
}

/**
 * The build the service worker pinned, as the chat page holds it: BuildGuard sets it from the worker's message, and whatever tells
 * a server's group which build this client runs reads it (EncryptedServerWorkspace). Null until the worker has pinned a
 * signed build, and while it has not (the signature could not be checked): a client with no pin says nothing and compares nothing.
 */
let current: BuildPin | null = null;
const listeners = new Set<() => void>();

/** Reads the worker's message; a message that carries no complete pin clears it. */
export function setBuildPinFrom(data: { sequence?: unknown; hash?: unknown; key?: unknown; commit?: unknown; publicKey?: unknown } | null | undefined) {
  const next: BuildPin | null =
    data && typeof data.sequence === "number" && typeof data.hash === "string" && typeof data.key === "string"
      ? {
          sequence: data.sequence,
          hash: data.hash,
          key: data.key,
          ...(typeof data.commit === "string" ? { commit: data.commit } : {}),
          ...(typeof data.publicKey === "string" ? { publicKey: data.publicKey } : {}),
        }
      : null;
  if (current && next && current.sequence === next.sequence && current.hash === next.hash && current.key === next.key && current.commit === next.commit && current.publicKey === next.publicKey) return;
  if (!current && !next) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function getBuildPin(): BuildPin | null {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBuildPin(): BuildPin | null {
  return useSyncExternalStore(subscribe, getBuildPin, () => null);
}
