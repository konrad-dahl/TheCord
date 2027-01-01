import type { E2eeApi } from "./api";
import { bare, fromB64u, parseKept, text, toB64u, utf8 } from "./bytes";
import { decodeBody, encodeBody, openEnvelope, parseBody, ProtocolError, sealEnvelope } from "./dm-protocol";
import { tokenize } from "./dm-search";
import type { E2eeEngine } from "./engine";
import { FILE_KEY_BYTES } from "./files";
import { linkKeyOf, sealLinkCard } from "./invite";

/**
 * The names of a server on end-to-end encryption (D-0417, D-0423; audit 2.2.14 and the cut-over card). The server's name and each
 * channel's name are sealed on a member's device with AES-256-GCM under a name key that only the members' devices hold, and the
 * database keeps the sealed bytes (src/lib/sealed-names.ts) beside the row's id as its plain name. Everything that shows a name,
 * lists channels by name or searches them by name runs here, on the decrypted value.
 *
 *  - A sealed name is the version byte, the key's version (4 bytes), a 12 byte nonce and the ciphertext with its tag. What the
 *    tag also covers is what the name is the name of: the kind (server or channel) and the row's id. So a server that moves a
 *    sealed name to another channel, or a channel's name to the server, is found out when it is opened and no name is shown.
 *  - The key is a random 32 bytes made by a device of an owner. It reaches the other members inside the server's group, as a
 *    signed `nkey` message from an owner or a moderator (`publishKey`); a member's device takes it with `receiveKeys`, which
 *    accepts it only from a person who is an admin of that server's group and only for this server. A member who joins later gets the key once an admin's device sends it again after admitting them (`publishKey`
 *    is safe to repeat), and reads no earlier message of the group, as for any content; names are not history.
 *  - A key is replaced when a member leaves (`rotateIfDue`: a commit that took a device out of the group came after the newest key
 *    was made), with the names sealed again under the new one (`reseal`): the old key stays on the devices that held it so the
 *    sealed names of the time can still be opened, and the person who left gets no new one. The owner's page does it
 *    (src/lib/server-names.ts), since only the owner renames. A device of the owner that was only sent its keys (a new one) cannot
 *    tell who left before the first of them reached it, so it replaces the key once.
 *  - Two devices of an owner may replace the key at the same moment, each with its own bytes under one version number. Every device
 *    that hears of both seals with the one that sorts first and keeps the other to open names with, and the owner's device seals
 *    the names that are under the other one again.
 */

const NAME_DOMAIN = "thecord/names/v1";
const FORMAT = 1;
/** A name as long as the longest the app takes (a server's 100 characters, in any script) fits well under this. */
const MAX_NAME_BYTES = 400;

export class NameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NameError";
  }
}

export type NameKind = "server" | "channel";

const aad = (kind: NameKind, id: string, version: number) => utf8(`${NAME_DOMAIN}|${kind}|${id}|${version}`);
const importKey = (key: Uint8Array, usage: KeyUsage) => crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, [usage]);

/** Seals a name for a row (`id` is the server's or the channel's own id) under the key of this version. */
export async function sealName(key: Uint8Array, version: number, kind: NameKind, id: string, name: string): Promise<Uint8Array> {
  if (key.length !== FILE_KEY_BYTES) throw new NameError("A name key is 32 bytes");
  const plain = utf8(name);
  if (plain.length === 0 || plain.length > MAX_NAME_BYTES) throw new NameError("A name is 1 to 400 bytes");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(kind, id, version) as BufferSource }, await importKey(key, "encrypt"), plain as BufferSource));
  const out = new Uint8Array(1 + 4 + 12 + sealed.length);
  out[0] = FORMAT;
  new DataView(out.buffer).setUint32(1, version);
  out.set(iv, 5);
  out.set(sealed, 17);
  return out;
}

/** The version of the key a sealed name was made with (without opening it). */
export function versionOf(sealed: Uint8Array): number {
  if (sealed.length < 34 || sealed[0] !== FORMAT) throw new NameError("Not a sealed name");
  return new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength).getUint32(1);
}

/** Opens a sealed name with the keys a device holds, by version. Throws `NameError` for a name that is not this row's, or has no key here. */
export async function openName(keys: Record<number, Uint8Array>, kind: NameKind, id: string, sealed: Uint8Array): Promise<string> {
  const version = versionOf(sealed);
  const key = keys[version];
  if (!key) throw new NameError("This device holds no key for that name");
  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(5, 17) as BufferSource, additionalData: aad(kind, id, version) as BufferSource }, await importKey(key, "decrypt"), sealed.subarray(17) as BufferSource),
    );
    return text(plain);
  } catch {
    throw new NameError("The name was changed, or belongs to another row");
  }
}

// ---- what a device keeps ----

interface NameRecord {
  v: 1;
  /** Key version to the key, base64url. */
  keys: Record<string, string>;
  /** The newest version this device holds. */
  latest: number;
  /** The group messages up to this number have been looked at for keys. */
  seen: Record<string, number>;
  /** The earliest epoch of the server's group a key version is known to have been in use in. */
  epochs?: Record<string, number>;
  /** Other keys that arrived under a version already held: they open names and seal none. */
  other?: Record<string, string[]>;
  /** The version every name has been sealed again under; 0 or absent when that is still to be checked. */
  resealed?: number;
  /** Set once a sealed name of this server, or of a channel of it, has opened here: from then on a readable one is not believed. */
  opened?: boolean;
  /** Set on a device that has made a key of this server itself. */
  made?: boolean;
  /** The key this device last sent into the group. */
  sent?: string;
}
const record = (serverId: string) => `names:${serverId}`;
const encode = (value: unknown) => utf8(JSON.stringify(value));
const decode = (bytes: Uint8Array | null): NameRecord => (bytes ? (parseKept(bytes) as NameRecord) : { v: 1, keys: bare(), latest: 0, seen: bare() });
const keysOf = (r: NameRecord): Record<number, Uint8Array> => Object.fromEntries(Object.entries(r.keys).map(([v, k]) => [Number(v), fromB64u(k)]));

/** Opens a sealed name with any key this device holds for its version. */
async function openWith(r: NameRecord, kind: NameKind, id: string, sealed: Uint8Array): Promise<string> {
  const version = versionOf(sealed);
  for (const other of r.other?.[String(version)] ?? []) {
    const opened = await openName({ [version]: fromB64u(other) }, kind, id, sealed).catch(() => null);
    if (opened !== null) return opened;
  }
  return openName(keysOf(r), kind, id, sealed);
}

/** Notes that a version was in use at this epoch. The earliest epoch counts, so a key that is sent again stays as old as it was. */
function usedAt(r: NameRecord, version: number, epoch: number): void {
  const epochs = (r.epochs ??= {});
  epochs[String(version)] = Math.min(epochs[String(version)] ?? epoch, epoch);
}

/** Puts a new random key in the record as its newest version, and answers that version. */
function replaceKey(r: NameRecord): number {
  const next = r.latest + 1;
  r.keys[String(next)] = toB64u(crypto.getRandomValues(new Uint8Array(FILE_KEY_BYTES)));
  r.latest = next;
  r.made = true;
  return next;
}

/** A channel as the server lists it, with the sealed name (base64url) when it has one. */
export interface ListedChannel {
  id: string;
  name: string;
  nameSealed?: string | null;
}
export interface NamedChannel<T extends ListedChannel = ListedChannel> {
  channel: T;
  /** The name to show: the decrypted one, or null when this device cannot open it (it has no key yet, or the name does not check). */
  name: string | null;
}

/** Every sealed name of a server, as `GET /api/servers/[id]/e2ee` lists them to its owner. */
export interface SealedList {
  server: string | null;
  channels: { id: string; nameSealed: string | null }[];
}

/** The names that have to be sent again, sealed under the key of `version`. */
export interface Resealed {
  version: number;
  server: string | null;
  channels: { id: string; sealedName: string }[];
  /** This device has not sent that key into the group. */
  unsent: boolean;
}

/** What the owner's device sends with the switch (`POST /api/servers/[id]/e2ee/switch`). */
export interface SwitchNames {
  server: string;
  channels: Record<string, string>;
}

export class ServerNames {
  constructor(
    private engine: E2eeEngine,
    private api: E2eeApi,
  ) {}

  private read(serverId: string): Promise<NameRecord> {
    return this.engine.localRead(record(serverId)).then(decode);
  }
  private update<T>(serverId: string, change: (r: NameRecord) => T): Promise<T> {
    return this.engine.localUpdate(record(serverId), (current) => {
      const r = decode(current);
      const result = change(r);
      return { data: encode(r), result };
    });
  }

  /** Whether the newest key was made on this device and has not gone into the group: a name sealed under it would open nowhere else. */
  async keyUnsent(serverId: string): Promise<boolean> {
    const r = await this.read(serverId);
    return r.latest > 0 && r.made === true && r.sent !== r.keys[String(r.latest)];
  }

  /** Whether this device holds a key for the server's names. */
  async hasKey(serverId: string): Promise<boolean> {
    return (await this.read(serverId)).latest > 0;
  }

  /**
   * Whether this device has opened a sealed name of this server. A server is switched once and never back, so one that is said to have
   * readable names after that is lying, or was put back to a time before the switch.
   */
  async wasSealed(serverId: string): Promise<boolean> {
    return (await this.read(serverId)).opened === true;
  }
  private async noteOpened(serverId: string, r: NameRecord): Promise<void> {
    // A note that could not be kept is made at the next name
    if (!r.opened) await this.update(serverId, (current) => void (current.opened = true)).catch(() => undefined);
  }

  /** Makes the first key of a server, on the device of the person who switches it. Answers the version; makes none a second time. */
  async createKey(serverId: string): Promise<number> {
    return this.update(serverId, (r) => {
      if (r.latest === 0) {
        r.keys["1"] = toB64u(crypto.getRandomValues(new Uint8Array(FILE_KEY_BYTES)));
        r.latest = 1;
        r.made = true;
      }
      return r.latest;
    });
  }

  /**
   * A key for a server whose names this device cannot open because it was never sent one: the owner lost every device that held it. It
   * takes the version after the highest any listed name is sealed under, so that it is the newest to whoever still holds an older one.
   * Those names stay closed here until they are given again. Makes none when the device holds a key; answers the version.
   */
  async replaceLostKey(serverId: string, sealed: SealedList): Promise<number> {
    let used = 0;
    for (const name of [sealed.server, ...sealed.channels.map((c) => c.nameSealed)]) {
      if (name) used = Math.max(used, versionOf(fromB64u(name)));
    }
    // What the group takes as a version (dm-protocol.ts): past it the key would reach nobody
    if (used >= 1_000_000) throw new NameError("The names carry a key version out of range");
    return this.update(serverId, (r) => {
      if (r.latest > 0) return r.latest;
      r.latest = used;
      return replaceKey(r);
    });
  }

  /** A new key for a server (after a member left): the version it takes. The old ones stay, to open what was sealed under them. */
  async rotateKey(serverId: string): Promise<number> {
    return this.update(serverId, replaceKey);
  }

  /**
   * The server's group was restarted. The epochs noted for the keys were the old group's, and the new group counts from the
   * start again: left in place, they would hide a later removal from `rotateIfDue`.
   */
  async groupReplaced(serverId: string): Promise<void> {
    await this.update(serverId, (r) => {
      delete r.epochs;
    });
  }

  /**
   * Replaces the key when someone has been taken out of the server's group since the newest one was made, and on a device that
   * was only sent its keys and so cannot tell; answers whether it did. The group is read as far as this device has caught up with it, so call it after the group's commits are taken in.
   */
  async rotateIfDue(groupId: string, serverId: string): Promise<boolean> {
    const group = (await this.engine.groups()).find((g) => g.groupId === groupId && !g.removed);
    if (!group) return false;
    return this.update(serverId, (r) => {
      if (r.latest === 0 || (r.made && group.removalEpoch <= (r.epochs?.[String(r.latest)] ?? 0))) return false;
      usedAt(r, replaceKey(r), group.epoch);
      return true;
    });
  }

  /** Whether names may still be under an older key than the newest: a key was replaced and they are not all sent again. */
  async resealDue(serverId: string): Promise<boolean> {
    const r = await this.read(serverId);
    return r.latest > 1 && (r.resealed ?? 0) < r.latest;
  }

  /** The names that are not under the newest key, sealed again under it. A name this device cannot open is left as it is. */
  async reseal(serverId: string, sealed: SealedList): Promise<Resealed> {
    const r = await this.read(serverId);
    if (r.latest === 0) throw new NameError("This device holds no key for this server's names");
    const key = fromB64u(r.keys[String(r.latest)]);
    const again = async (kind: NameKind, id: string, nameSealed: string | null): Promise<string | null> => {
      if (!nameSealed) return null;
      const bytes = fromB64u(nameSealed);
      const current = await openName({ [r.latest]: key }, kind, id, bytes).then(() => true, () => false);
      if (current) return null;
      const name = await openWith(r, kind, id, bytes).catch(() => null);
      return name === null ? null : toB64u(await sealName(key, r.latest, kind, id, name));
    };
    const out: Resealed = { version: r.latest, server: await again("server", serverId, sealed.server), channels: [], unsent: r.sent !== r.keys[String(r.latest)] };
    for (const c of sealed.channels) {
      const sealedName = await again("channel", c.id, c.nameSealed);
      if (sealedName) out.channels.push({ id: c.id, sealedName });
    }
    return out;
  }

  /** Every name `reseal` answered for this version has reached the server. */
  async markResealed(serverId: string, version: number): Promise<void> {
    await this.update(serverId, (r) => {
      if (r.latest === version) r.resealed = version;
    });
  }

  // ---- sealing ----

  /** Seals one name under the newest key this device holds; answers it as base64url, for the routes. */
  async seal(serverId: string, kind: NameKind, id: string, name: string): Promise<string> {
    const r = await this.read(serverId);
    if (r.latest === 0) throw new NameError("This device holds no key for this server's names");
    return toB64u(await sealName(fromB64u(r.keys[String(r.latest)]), r.latest, kind, id, name));
  }

  /**
   * What the owner sends to switch a server: its name and every channel's name sealed under the first key (made here when the
   * device has none). The route refuses it unless it names every channel the server has.
   */
  async switchNames(server: { id: string; name: string }, channels: { id: string; name: string }[]): Promise<SwitchNames> {
    await this.createKey(server.id);
    const out: SwitchNames = { server: await this.seal(server.id, "server", server.id, server.name), channels: {} };
    for (const c of channels) out.channels[c.id] = await this.seal(server.id, "channel", c.id, c.name);
    return out;
  }

  /** The name of the server, or null when this device cannot open it yet. */
  async serverName(serverId: string, nameSealed: string | null | undefined): Promise<string | null> {
    if (!nameSealed) return null;
    const r = await this.read(serverId);
    const name = await openWith(r, "server", serverId, fromB64u(nameSealed)).catch(() => null);
    if (name !== null) await this.noteOpened(serverId, r);
    return name;
  }

  /** The channel list with each name opened on this device. A channel it cannot open is listed with no name; none is invented. */
  async channelNames<T extends ListedChannel>(serverId: string, channels: T[]): Promise<NamedChannel<T>[]> {
    const r = await this.read(serverId);
    const out: NamedChannel<T>[] = [];
    for (const channel of channels) {
      out.push({ channel, name: channel.nameSealed ? await openWith(r, "channel", channel.id, fromB64u(channel.nameSealed)).catch(() => null) : channel.name });
    }
    if (out.some(({ channel, name }) => channel.nameSealed && name !== null)) await this.noteOpened(serverId, r);
    return out;
  }

  /**
   * Search by name, on the opened names: every word of the query has to start a word of the name (the last as a prefix is the
   * rule of the message search too), accents and case do not matter. The server is never asked, so it learns no query.
   */
  async searchChannels<T extends ListedChannel>(serverId: string, channels: T[], query: string): Promise<T[]> {
    const terms = tokenize(query);
    if (terms.length === 0) return [];
    const named = await this.channelNames(serverId, channels);
    return named.filter(({ name }) => name !== null && terms.every((t) => tokenize(name.replace(/-/g, " ")).some((w) => w.startsWith(t)))).map(({ channel }) => channel);
  }

  // ---- the card of an invite link (invite.ts) ----

  /**
   * A new card for an invite link that names the server, for the routes (`preview`), and the key that goes in the link after the
   * token; both base64url. Null when this device cannot open the server's name.
   */
  async inviteCard(serverId: string, nameSealed: string): Promise<{ preview: string; key: string } | null> {
    const name = await this.serverName(serverId, nameSealed);
    if (name === null) return null;
    const r = await this.read(serverId);
    const { key, card } = await sealLinkCard(fromB64u(r.keys[String(r.latest)]), serverId, name);
    return { preview: toB64u(card), key: toB64u(key) };
  }

  /**
   * The key of a link that has a card, base64url. `named` says whether this device can open the server's name, and so make a card. With
   * `named` and no key the card is of no use here: it holds another name (the server was renamed since), or it was made with a name
   * key this device was never sent (the key was replaced before the device came). A new link has a card every device can open.
   */
  async inviteKey(serverId: string, preview: string, nameSealed: string): Promise<{ key: string | null; named: boolean }> {
    const name = await this.serverName(serverId, nameSealed);
    if (name === null) return { key: null, named: false };
    const r = await this.read(serverId);
    const held = [...Object.values(r.keys).reverse(), ...Object.values(r.other ?? {}).flat()].map(fromB64u);
    const key = await linkKeyOf(held, serverId, preview, name);
    return { key: key && toB64u(key), named: true };
  }

  // ---- the key between members ----

  /**
   * A device of an owner or a moderator sends the newest key it holds into the server's group, signed, so the devices in the
   * group at this epoch can take it. Run again after a person is admitted: the new device reads from its join on and so gets it.
   */
  async publishKey(groupId: string, serverId: string): Promise<{ version: number }> {
    const r = await this.read(serverId);
    if (r.latest === 0) throw new NameError("This device holds no key for this server's names");
    const body = parseBody({ k: "nkey", server: serverId, v: r.latest, key: r.keys[String(r.latest)], ts: Date.now() });
    const bytes = encodeBody(body);
    const { userId, signature } = await this.engine.attest(groupId, bytes);
    const sent = await this.engine.send(groupId, sealEnvelope(userId, bytes, signature), [], undefined, serverId);
    const group = (await this.engine.groups()).find((g) => g.groupId === groupId);
    // A queued message is in the outbox, which the device empties by itself
    await this.update(serverId, (current) => {
      current.sent = r.keys[String(r.latest)];
      if (group && !sent.queued) usedAt(current, r.latest, group.epoch);
    });
    return { version: r.latest };
  }

  /**
   * Takes the keys the group's admins sent. A message counts only when its signature checks against the sender's identity, the
   * sender is an owner or moderator of the server's group (as the server's role table lists) and it is for this server. A second
   * key under a version already held is kept beside the first (see the top of this file). The messages are not acknowledged: they are the group's, and whatever else
   * reads the group has its own turn at them. With `held`, only what the device already took from the live stream is looked at.
   */
  async receiveKeys(groupId: string, serverId: string, options: { held?: boolean } = {}): Promise<{ versions: number[] }> {
    const received = options.held ? await this.engine.held(groupId) : await this.engine.receive(groupId);
    const seen = (await this.read(serverId)).seen[groupId] ?? 0;
    const items: { seq: number; epoch: number; userId: string; content: Uint8Array; signature: Uint8Array; v: number; key: string }[] = [];
    for (const r of received) {
      if (r.seq <= seen || !r.plaintext) continue;
      try {
        const env = openEnvelope(r.plaintext);
        const body = decodeBody(env.body);
        if (body.k === "nkey" && body.server === serverId) items.push({ seq: r.seq, epoch: r.epoch, userId: env.userId, content: env.body, signature: env.signature, v: body.v, key: body.key });
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
      }
    }
    // No key among them: nothing to check, and nothing to ask the server
    if (items.length === 0) return { versions: [] };
    const top = items.reduce((max, i) => Math.max(max, i.seq), seen);
    const verdicts = await this.engine.checkAttestations(groupId, items.map(({ userId, content, signature }) => ({ userId, content, signature })), options);
    const admins = new Set((await this.api.group(groupId)).admins ?? []);
    const found = items.filter((item, i) => verdicts[i] && admins.has(item.userId));
    const versions = await this.update(serverId, (r) => {
      const added: number[] = [];
      for (const { v, key, epoch } of found) {
        usedAt(r, v, epoch);
        const held = r.keys[String(v)];
        const others = r.other?.[String(v)] ?? [];
        if (held === key || others.includes(key)) continue;
        // A key this device did not have may open a name it could not, or be the one to seal with: look at the names again
        r.resealed = 0;
        if (held) {
          (r.other ??= {})[String(v)] = [...others, key < held ? held : key];
          if (key < held) r.keys[String(v)] = key;
          continue;
        }
        r.keys[String(v)] = key;
        r.latest = Math.max(r.latest, v);
        added.push(v);
      }
      r.seen[groupId] = Math.max(r.seen[groupId] ?? 0, top);
      return added;
    });
    return { versions };
  }
}
