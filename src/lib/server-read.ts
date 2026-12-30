import type { Delivered } from "@/lib/e2ee/engine";

/**
 * What an open page of an encrypted server does when its group may hold something new. The page calls it
 * (EncryptedServerWorkspace), and so does the test that counts what one message costs.
 *
 * With the message the live stream carried (`delivered`) and a device that is up to date, nothing here asks the server anything.
 * Otherwise (the page opened or reconnected, a message was missed, the epoch moved) the device catches up with the group, and on
 * an open or a reconnect with the read markers of the person's other devices, whose own messages the stream also carries
 * (`dm.deliverMarkers`).
 */

/** The parts of the device this uses: `E2eeClient` on the page, `E2eeEngine` where there is no worker. */
export interface ServerPageDevice {
  deliver(message: Delivered): Promise<boolean>;
  dm: { receiveMarkers(): Promise<unknown> };
  channels: { receive(serverId: string, options: { closed: string[]; held?: boolean; keep?: boolean; roles?: Record<string, string> }): Promise<{ behind?: boolean; keys?: boolean }> };
}

export interface ServerRead {
  device: ServerPageDevice;
  serverId: string;
  delivered?: Delivered;
  /** Takes the name key the group's admins sent and draws the server's name; false when the key could not be taken. */
  takeNames(held: boolean): Promise<boolean>;
  /** The private channels as the page's own list has them. */
  privateChannels(): string[];
  /** The private channels, asked of the server: what names one of them is dropped. */
  closedChannels(): Promise<string[]>;
  /** The owner's page keeps the names under a key nobody who left holds. */
  renewNames(held: boolean): Promise<void>;
  checkBuilds(): Promise<void>;
  /** The members' roles as the page has them: a delete follows the moderation ladder with them. */
  roles?(): Record<string, string>;
}

export async function readServerGroup({ device, serverId, delivered, takeNames, privateChannels, closedChannels, renewNames, checkBuilds, roles }: ServerRead): Promise<void> {
  let held = delivered ? await device.deliver(delivered) : false;
  if (!delivered) await device.dm.receiveMarkers().catch(() => undefined);
  // The name key first: reading the channels acknowledges every message of the group, the key's among them. When it could not be
  // taken, nothing is acknowledged, so the next read finds it
  let keep = !(await takeNames(held));
  // The channel reader opens every message of the group, the members' build reports among them
  let read = await device.channels.receive(serverId, { closed: held ? privateChannels() : await closedChannels(), held, keep, roles: roles?.() });
  if (read.behind) {
    held = false;
    keep = !(await takeNames(held));
    read = await device.channels.receive(serverId, { closed: await closedChannels(), keep, roles: roles?.() });
  }
  // A key that came between the two reads was taken by the channel reader: the server's name is drawn with it
  if (read.keys) await takeNames(true);
  await renewNames(held);
  await checkBuilds();
}
