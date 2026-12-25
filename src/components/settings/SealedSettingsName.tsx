"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { rememberServerName, SealedServerName } from "@/components/chat/SealedNames";
import E2eeProvider, { useE2ee } from "@/components/e2ee/E2eeProvider";

/** Opens the person's device for the profile (the user id); the chat client gives the loader of its lazy chunk. */
type OpenDevice = (profile: string) => ReturnType<NonNullable<ComponentProps<typeof E2eeProvider>["open"]>>;

/**
 * The settings page of a server on end-to-end encryption, on the page that runs the encryption: the person's device is opened for
 * the page, and the server's name is whatever it opens with the name key it holds (`names.serverName`). Where it holds none yet, or the
 * device cannot be opened, the page keeps its placeholder: the row's own id, which the database holds as the name, is never drawn.
 */
export default function SealedSettingsName({ serverId, nameSealed, profile, openDevice, children }: { serverId: string; nameSealed: string; profile: string; openDevice: OpenDevice; children: ReactNode }) {
  return (
    <E2eeProvider enabled profile={profile} open={() => openDevice(profile)}>
      <Opened serverId={serverId} nameSealed={nameSealed}>
        {children}
      </Opened>
    </E2eeProvider>
  );
}

function Opened({ serverId, nameSealed, children }: { serverId: string; nameSealed: string; children: ReactNode }) {
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    if (!client) return;
    let current = true;
    // The name is opened by the device, an external system: a state set after the await
    client.names.serverName(serverId, nameSealed).then(
      (opened) => {
        if (opened) rememberServerName(serverId, nameSealed, opened);
        if (current) setName(opened);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client, serverId, nameSealed]);

  return <SealedServerName name={name}>{children}</SealedServerName>;
}
