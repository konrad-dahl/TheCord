"use client";

import { useCallback, useRef, type ComponentProps } from "react";
import E2eeProvider, { useE2ee } from "@/components/e2ee/E2eeProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { SwitchNamesOnWire } from "@/lib/sealed-names";
import ServerEncryptionPanel, { SealRefused, type DeviceStanding } from "./ServerEncryptionPanel";

/** Opens the person's device for the profile (the user id); the chat client gives the loader of its lazy chunk. */
export type OpenDevice = (profile: string) => ReturnType<NonNullable<ComponentProps<typeof E2eeProvider>["open"]>>;

type PanelProps = Pick<ComponentProps<typeof ServerEncryptionPanel>, "serverId" | "status" | "legacy" | "backupWindowDays">;

/** What GET /api/servers/[id]/e2ee answers the owner of a server that is not switched yet: the names the switch has to seal. */
interface NamesToSeal {
  server: { id: string; name: string };
  channels: { id: string; name: string }[];
}

/**
 * The owner's switch of a server on the page that runs the encryption (the chat origin). The person's device is opened here, for
 * this panel alone, and closed again when the panel goes: the settings page of a moderator, and of a server that is already
 * switched, never start the worker. Once the device is open and its identity is set up the switch button is on, and the names it
 * sends are sealed on this device.
 */
export default function DeviceEncryptionPanel({ profile, openDevice, ...panel }: PanelProps & { profile: string; openDevice: OpenDevice }) {
  return (
    <E2eeProvider enabled profile={profile} open={() => openDevice(profile)}>
      <OpenedPanel {...panel} />
    </E2eeProvider>
  );
}

function OpenedPanel(panel: PanelProps) {
  const { t } = useI18n();
  const { serverId } = panel;
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const groupId = useRef<string | null>(null);

  /**
   * Gets everything the switch needs on this device, and sends nothing to the server's switch route until it is all in place:
   *  1. the device's identity is set up and it is in the server's group (the group is made here when the owner's device is the first to open it);
   *  2. the name key is made and sent into the group, so a member's device that reads the group later holds it, and the names are
   *     never sealed under a key that only this device knows;
   *  3. the names are read from the server at this moment (every channel the server has, private ones included: the route refuses
   *     the switch unless every channel is named) and sealed under that key.
   */
  const sealNames = useCallback(async (): Promise<SwitchNamesOnWire> => {
    if (!client || client.state !== "ready") throw new SealRefused(t.encryption.needsIdentity);
    const opened = await client.channels.open(serverId);
    if (!opened.groupId) throw new SealRefused(t.sealedChannels.failed);
    if (!opened.joined) throw new SealRefused(t.sealedChannels.joining);
    await client.names.createKey(serverId);
    await client.names.publishKey(opened.groupId, serverId);
    groupId.current = opened.groupId;

    const res = await fetch(`/api/servers/${serverId}/e2ee`, { credentials: "include", cache: "no-store" });
    const read = (await res.json().catch(() => null)) as { names?: NamesToSeal } | null;
    if (!res.ok || !read?.names) throw new Error("The names to seal could not be read");
    return client.names.switchNames(read.names.server, read.names.channels);
  }, [client, serverId, t]);

  /** The switch is made: the key goes into the group once more, for the devices that had the server open and took the first one before they knew it was sealed. */
  const afterSwitch = useCallback(async () => {
    if (client && groupId.current) await client.names.publishKey(groupId.current, serverId);
  }, [client, serverId]);

  const ready = client?.state === "ready";
  const device: DeviceStanding | undefined = ready ? undefined : phase?.kind === "failed" ? "failed" : !client ? "opening" : "setup";
  return <ServerEncryptionPanel {...panel} sealNames={ready ? sealNames : undefined} afterSwitch={ready ? afterSwitch : undefined} device={device} />;
}
