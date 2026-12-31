"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { E2eeClient } from "@/lib/e2ee/client";

/** Where the person's device stands: being opened, not openable in this browser, or open (its `state` says whether it is ready). */
export type E2eePhase = { kind: "starting" } | { kind: "failed"; error: unknown } | { kind: "open"; client: E2eeClient };

/** Opens the person's device for the profile (the user id); the chat client gives the loader of its lazy chunk. */
export type OpenDevice = (profile: string) => Promise<E2eeClient>;

const E2eeContext = createContext<E2eePhase | null>(null);

/** The device's client, or null on a page that is not under an `E2eeProvider` (the switch is off, so nothing was mounted). */
export function useE2ee(): E2eePhase | null {
  return useContext(E2eeContext);
}

/**
 * Opens the person's device once for the pages under it and closes it when they go. Only a page that was handed the server's switch
 * as `true` mounts it (a server component passes `e2eeEnabled()`), and the client refuses again on its own if `enabled` is false, so
 * with the switch off no worker is started, no database opened and no request made. `profile` is the user id: two people in one
 * browser never share a device record, and when the server names another person on a page that is open, everything under it starts over
 * with the device of that one: a page never shows one person's group as another's. `open` opens the device some other way than a worker.
 */
export default function E2eeProvider(props: { enabled: boolean; profile: string; open?: () => Promise<E2eeClient>; children: ReactNode }) {
  return <Device key={props.profile} {...props} />;
}

function Device({ enabled, profile, open, children }: { enabled: boolean; profile: string; open?: () => Promise<E2eeClient>; children: ReactNode }) {
  const [phase, setPhase] = useState<E2eePhase>({ kind: "starting" });
  const openRef = useRef(open);

  useEffect(() => {
    let cancelled = false;
    let opened: E2eeClient | null = null;
    // The client (its worker and its wasm) is loaded here, when a device is opened, and not with the page that mounts the provider
    (openRef.current ? openRef.current() : import("@/lib/e2ee/client").then(({ E2eeClient }) => E2eeClient.open({ enabled, profile }))).then(
      (client) => {
        // The page left before the device was open: close it again, and the next mount opens its own
        if (cancelled) return client.close();
        opened = client;
        setPhase({ kind: "open", client });
      },
      (error) => {
        if (!cancelled) setPhase({ kind: "failed", error });
      },
    );
    return () => {
      cancelled = true;
      opened?.close();
    };
  }, [enabled, profile]);

  const value = useMemo(() => phase, [phase]);
  return <E2eeContext.Provider value={value}>{children}</E2eeContext.Provider>;
}
