/**
 * What an open page of an encrypted server does when its group may hold something new: the read markers of the person's other
 * devices, the name key, the channels' messages, and what follows from them. The page calls it (EncryptedServerWorkspace), and
 * so does the test that counts what one message costs.
 */

/** The parts of the device this uses: `E2eeClient` on the page, `E2eeEngine` where there is no worker. */
export interface ServerPageDevice {
  dm: { receiveMarkers(): Promise<unknown> };
  channels: { receive(serverId: string, options: { closed: string[] }): Promise<unknown> };
}

export interface ServerRead {
  device: ServerPageDevice;
  serverId: string;
  /** Takes the name key the group's admins sent and draws the server's name. */
  takeNames(): Promise<void>;
  /** The private channels, asked of the server: what names one of them is dropped. */
  closedChannels(): Promise<string[]>;
  /** The owner's page keeps the names under a key nobody who left holds. */
  renewNames(): Promise<void>;
  checkBuilds(): Promise<void>;
}

export async function readServerGroup({ device, serverId, takeNames, closedChannels, renewNames, checkBuilds }: ServerRead): Promise<void> {
  await device.dm.receiveMarkers().catch(() => undefined);
  // The name key first: reading the channels acknowledges every message of the group, the key's among them
  await takeNames();
  // The channel reader opens every message of the group, the members' build reports among them
  await device.channels.receive(serverId, { closed: await closedChannels() });
  await renewNames();
  await checkBuilds();
}
