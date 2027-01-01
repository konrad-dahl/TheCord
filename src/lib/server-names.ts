import type { Fetch } from "@/lib/e2ee/api";
import type { Resealed, SealedList, SwitchNames } from "@/lib/e2ee/names";

/**
 * What the owner's page does for the names of a server on end-to-end encryption when its group or its keys changed: takes a key
 * another device sent, replaces the key if someone has left since it was made, and sends every name that is under an older key
 * sealed again. Only the owner's page runs it, since only the owner renames. It is called on events (the page opened, a message
 * or a removal in the group), and on most of them it asks the device and sends the server nothing.
 */

/** The part of the device's `names` this uses: `E2eeClient.names` on the page, `E2eeEngine.names` where there is no worker. */
export interface NamesDevice {
  receiveKeys(groupId: string, serverId: string, options?: { held?: boolean }): Promise<unknown>;
  rotateIfDue(groupId: string, serverId: string): Promise<boolean>;
  resealDue(serverId: string): Promise<boolean>;
  publishKey(groupId: string, serverId: string): Promise<unknown>;
  reseal(serverId: string, sealed: SealedList): Promise<Resealed>;
  markResealed(serverId: string, version: number): Promise<void>;
}

export async function renewServerNames({ serverId, groupId, names, held, fetch: request = (input, init) => fetch(input, init) }: { serverId: string; groupId: string; names: NamesDevice; held?: boolean; fetch?: Fetch }): Promise<void> {
  await names.receiveKeys(groupId, serverId, { held });
  await names.rotateIfDue(groupId, serverId);
  if (!(await names.resealDue(serverId))) return;

  const read = await request(`/api/servers/${serverId}/e2ee`, { credentials: "include", cache: "no-store" });
  if (!read.ok) throw new Error(`The sealed names could not be read: ${read.status}`);
  const { sealed } = (await read.json()) as { sealed?: SealedList };
  if (!sealed) return;
  const next = await names.reseal(serverId, sealed);
  // The members get the key before they get a name sealed under it. It is sent once: the page hears its own message and comes
  // back here, so sending it at every try would never end while a name cannot be saved.
  if (next.unsent && (next.server || next.channels.length > 0)) await names.publishKey(groupId, serverId);

  const patch = async (path: string, sealedName: string) => {
    const res = await request(path, { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sealedName }) });
    // A channel deleted since the list was read has no name left to seal
    if (!res.ok && res.status !== 404) throw new Error(`A sealed name could not be saved: ${res.status}`);
  };
  if (next.server) await patch(`/api/servers/${serverId}`, next.server);
  for (const channel of next.channels) await patch(`/api/servers/${serverId}/channels/${channel.id}`, channel.sealedName);
  await names.markResealed(serverId, next.version);
}

/**
 * Before the owner gives the server or a channel a name: the keys are brought up to date (`renewServerNames`), and a device that holds
 * none and is sent none makes a new one, or nothing could ever be named again once the devices that held it are lost. The key goes into
 * the group before a name is sealed under it. Should another device still hold the old key, it takes this one as the newer.
 */
export async function readyToName({ serverId, groupId, names, fetch: request = (input, init) => fetch(input, init) }: { serverId: string; groupId: string; names: NamesDevice & { hasKey(serverId: string): Promise<boolean>; keyUnsent(serverId: string): Promise<boolean>; replaceLostKey(serverId: string, sealed: SealedList): Promise<number> }; fetch?: Fetch }): Promise<void> {
  await renewServerNames({ serverId, groupId, names, fetch: request });
  if (!(await names.hasKey(serverId))) {
    const read = await request(`/api/servers/${serverId}/e2ee`, { credentials: "include", cache: "no-store" });
    if (!read.ok) throw new Error(`The sealed names could not be read: ${read.status}`);
    const { sealed } = (await read.json()) as { sealed?: SealedList };
    if (!sealed) throw new Error("The names of this server are not sealed");
    await names.replaceLostKey(serverId, sealed);
  }
  // Also a key whose sending failed at an earlier try
  if (await names.keyUnsent(serverId)) await names.publishKey(groupId, serverId);
}

/** Opens the person's device to ask it one thing, whether it has opened a sealed name of this server, and closes it again. */
export async function namesWereSealed(open: () => Promise<{ names: { wasSealed(serverId: string): Promise<boolean> }; close(): void }>, serverId: string): Promise<boolean> {
  const client = await open();
  try {
    return await client.names.wasSealed(serverId);
  } finally {
    client.close();
  }
}

/** The part of the device's `names` that switching a server uses. */
export interface SealingDevice {
  createKey(serverId: string): Promise<unknown>;
  publishKey(groupId: string, serverId: string): Promise<unknown>;
  switchNames(server: { id: string; name: string }, channels: { id: string; name: string }[]): Promise<SwitchNames>;
}

/**
 * Switches a server, on the owner's device, with nothing to press: the name key is made and sent into the server's group, then the
 * names the server holds now are sealed under it and sent to the switch route. The owner's page calls it each time it opens a server
 * that is not switched, so a try that was cut off is made again. Answers the server's name, plain and as sealed, when this call
 * switched it; null when it is switched already. A failure that may pass is thrown.
 */
export async function sealNewServer({ serverId, groupId, names, fetch: request = (input, init) => fetch(input, init) }: { serverId: string; groupId: string; names: SealingDevice; fetch?: Fetch }): Promise<{ name: string; sealedName: string } | null> {
  // A channel made or removed while the names were being sealed is refused once; the second read has it
  for (let attempt = 1; ; attempt++) {
    const read = await request(`/api/servers/${serverId}/e2ee`, { credentials: "include", cache: "no-store" });
    if (!read.ok) throw new Error(`The names to seal could not be read: ${read.status}`);
    const { names: plain } = (await read.json()) as { names?: { server: { id: string; name: string }; channels: { id: string; name: string }[] } };
    if (!plain) return null;

    // The key is in the group before anything is sealed under it for good, so it never exists on this device alone
    await names.createKey(serverId);
    await names.publishKey(groupId, serverId);
    const sealed = await names.switchNames(plain.server, plain.channels);
    const res = await request(`/api/servers/${serverId}/e2ee/switch`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emptyOnly: true, names: sealed }) });
    if (res.ok) {
      // Once more, for a device that read the first one before it knew the server was sealed. The first stands if this fails
      await names.publishKey(groupId, serverId).catch((error) => console.error("Failed to send the server's name key after sealing:", error));
      return { name: plain.server.name, sealedName: sealed.server };
    }
    const refused = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    if (refused === "already_switched") return null;
    if (refused !== "names_mismatch" || attempt > 1) throw new Error(`The names could not be sealed: ${res.status}`);
  }
}
