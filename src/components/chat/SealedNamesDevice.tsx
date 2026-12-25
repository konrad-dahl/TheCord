"use client";

import type { ComponentProps, ReactNode } from "react";
import E2eeProvider from "@/components/e2ee/E2eeProvider";

/** Opens the person's device for the profile (the user id); the chat client gives the loader of its lazy chunk. */
type OpenDevice = (profile: string) => ReturnType<NonNullable<ComponentProps<typeof E2eeProvider>["open"]>>;

/**
 * One device for a page that lists servers (the servers list), so the sealed names in it are opened on the device: the device is opened
 * only when a server of the list is sealed, so a person with no switched server starts no worker and loads no wasm. Where no loader is
 * given (the main origin does not run the encryption) the names stay closed.
 */
export default function SealedNamesDevice({ needed, profile, openDevice, children }: { needed: boolean; profile: string; openDevice?: OpenDevice; children: ReactNode }) {
  if (!needed || !openDevice) return <>{children}</>;
  return (
    <E2eeProvider enabled profile={profile} open={() => openDevice(profile)}>
      {children}
    </E2eeProvider>
  );
}
