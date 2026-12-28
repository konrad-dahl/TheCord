import type { Fetch } from "@/lib/e2ee/api";
import type { Resealed, SealedList } from "@/lib/e2ee/names";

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
