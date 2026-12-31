import { ApiError, type E2eeApi } from "./api";
import { encodeBody, MAX_ADMITTED, parseBody, sealEnvelope } from "./dm-protocol";
import type { E2eeEngine, PersonInside } from "./engine";
import { DeviceNotCertifiedError, KeyChangedError, NotApprovedError, PostRefusedError, SetupRequiredError, UnverifiedDeviceError } from "./errors";
import { IdentityError } from "./identity";

/**
 * Who is in a server's encrypted group, who asks to be, and the one press that lets somebody in (admission.ts has the rules).
 *
 * An owner or a moderator is shown a person's name, which is the server's word, and the short form of the identity key their devices
 * answer for, which is not. Approving decides for that key and no other. The device keeps the decision, says it to the group in a
 * signed `admit` message, so the devices of the other owners and moderators can carry it out as well, and adds the person's devices.
 * Whoever was added is then told who is in the group, by the member who added them and not by the server.
 */

/** Somebody an owner or a moderator is asked about. */
export interface Applicant {
  userId: string;
  /** The identity key to decide about, and its short form; null while the person has not set up an identity (there is nothing to approve yet). */
  key: string | null;
  short: string | null;
  /** The identity is not the one this device first saw for the person. */
  changed: boolean;
  /**
   *  - "request": asks to join the server;
   *  - "member": the server calls them a member, and nobody has let them into the group;
   *  - "device": a further device of somebody who is in the group, whom this device has only the server's word about;
   *  - "inside": in the group already, with no decision this device has seen;
   *  - "owner": the server's owner, whom a moderator's device only found in the group when it came. What they approve is carried out by
   *    it once this person has let them in here, for this identity and this group.
   */
  kind: "request" | "member" | "device" | "inside" | "owner";
  /** This device met them, with this identity, in a group of the server that this one took the place of. It is asked about all the same. */
  before?: boolean;
}
export type ShownPerson = PersonInside & { short: string | null };

export class ServerPeople {
  constructor(
    private engine: E2eeEngine,
    private api: E2eeApi,
  ) {}

  private group = (serverId: string) => this.engine.channels.groupOf(serverId);

  /** This person's own identity in its short form: what they read out to whoever is about to let them in. */
  async mine(): Promise<string> {
    const { userId, key } = await this.engine.ownIdentity();
    return this.engine.shortOf(userId, key);
  }

  /** Who is in the group, from this device's own tree. With `shorts`, each with the short form of their identity (slow the first time). */
  async inside(serverId: string, options: { shorts?: boolean } = {}): Promise<{ people: ShownPerson[]; held: boolean; removing: number; dropping: boolean }> {
    const { people, held, removing, dropping } = await this.engine.inside(await this.group(serverId));
    const shown: ShownPerson[] = [];
    for (const p of people) shown.push({ ...p, short: options.shorts && p.userId && p.key ? await this.engine.shortOf(p.userId, p.key) : null });
    return { people: shown, held, removing, dropping };
  }

  /**
   * Whom this person, an owner or a moderator with a device in the group, has to decide about: `requests` are the people who ask to
   * join the server and `members` those the server calls members. Nobody for anyone else, and nobody while no member has signed for
   * which server the group is of (`E2eeEngine.boundTo`). `owner` is who the server says that is: they are asked about until this
   * person has let them in on this device. A member with no identity yet is left out.
   */
  async waiting(serverId: string, asked: { requests?: string[]; members?: string[]; owner?: string }): Promise<Applicant[]> {
    const groupId = await this.group(serverId);
    const { userId: me } = await this.engine.ownIdentity();
    if (!((await this.api.group(groupId)).admins ?? []).includes(me) || !(await this.engine.boundTo(groupId))) return [];
    const { people, held } = await this.engine.inside(groupId);
    const inside = new Map(people.flatMap((p) => (p.userId ? [[p.userId, p.state] as const] : [])));
    const kinds = new Map<string, Applicant["kind"]>();
    // While the group holds a stranger nobody new is let into it (`E2eeEngine.approvePerson`): only who is in it is asked about
    if (!held) {
      for (const id of asked.members ?? []) if (!inside.has(id)) kinds.set(id, "member");
      for (const { userId } of await this.api.pendingJoins(groupId)) kinds.set(userId, inside.has(userId) ? "device" : "member");
    }
    for (const [id, state] of inside) if (state === "unapproved" || state === "changed") kinds.set(id, "inside");
    if (!held) for (const id of asked.requests ?? []) kinds.set(id, "request");
    if (asked.owner && inside.get(asked.owner) === "known") kinds.set(asked.owner, "owner");
    kinds.delete(me);
    const out: Applicant[] = [];
    for (const [userId, kind] of kinds) {
      const found = await this.engine.applicant(groupId, userId);
      if (kind === "owner" ? !found?.found : kind !== "request" && (!found || (found.may && kind !== "inside"))) continue;
      out.push({ userId, kind, key: found?.key ?? null, short: found ? await this.engine.shortOf(userId, found.key) : null, changed: found?.changed ?? false, ...(found?.before && kind === "member" ? { before: true } : {}) });
    }
    return out;
  }

  /** The press: this person decided that whoever holds the identity they were shown (`key`) may be in the group. `carryOut` does the rest. */
  async approve(serverId: string, userId: string, key: string): Promise<void> {
    await this.engine.approvePerson(await this.group(serverId), userId, key);
  }
  /** The server refused what the decision was for (the person is banned, or no longer asks): it is taken back, and nobody was told of it. */
  async withdraw(serverId: string, userId: string): Promise<void> {
    await this.engine.withdrawPerson(await this.group(serverId), userId);
  }
  /** This person removed somebody from the server: no approval from before counts any more, here or on the other devices, and their devices are taken out. */
  async putOut(serverId: string, userId: string): Promise<void> {
    const groupId = await this.group(serverId);
    await this.engine.putOutPerson(groupId, userId);
    await this.tell(serverId, groupId);
  }
  /** A member says they know somebody in the group, or somebody's changed identity: this device goes on writing in front of them. */
  async recognise(serverId: string, userId: string, key: string): Promise<void> {
    await this.engine.recognisePerson(await this.group(serverId), userId, key);
  }

  /**
   * After a press, once the person is a member of the server: tells the group and adds the person's devices. Answers whether they are
   * in. One who is not (their devices could not be fetched now) is added when their device asks, by any owner's or moderator's.
   */
  async carryOut(serverId: string, userId: string): Promise<{ inside: boolean }> {
    const groupId = await this.group(serverId);
    await this.tell(serverId, groupId);
    try {
      await this.engine.addDevices(groupId, userId);
    } catch (error) {
      if (!ServerPeople.later(error)) throw error;
    }
    await this.tell(serverId, groupId);
    // They read from their join on: the key of the server's names is sent again for them
    if (await this.engine.names.hasKey(serverId)) await this.engine.names.publishKey(groupId, serverId).catch(ServerPeople.passing);
    return { inside: (await this.engine.inside(groupId)).people.some((p) => p.userId === userId) };
  }

  /**
   * One press for a list that was on the screen, after a restart: exactly these people with exactly these identities. The group is told
   * once and not for each. When the server takes no more for now, the rest stays approved and is added as their devices ask. Somebody whose
   * identity is another by now is not let in; the others are, and then it is thrown (`KeyChangedError`).
   */
  async letInShown(serverId: string, shown: { userId: string; key: string }[]): Promise<{ inside: string[] }> {
    const groupId = await this.group(serverId);
    const approved: string[] = [];
    let changed: KeyChangedError | null = null;
    for (const { userId, key } of shown) {
      try {
        await this.engine.approvePerson(groupId, userId, key);
        approved.push(userId);
      } catch (error) {
        if (!(error instanceof KeyChangedError)) throw error;
        changed ??= error;
      }
    }
    await this.tell(serverId, groupId);
    for (const userId of approved) {
      try {
        await this.engine.addDevices(groupId, userId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) break;
        if (!ServerPeople.later(error)) throw error;
      }
    }
    await this.tell(serverId, groupId);
    if (await this.engine.names.hasKey(serverId)) await this.engine.names.publishKey(groupId, serverId).catch(ServerPeople.passing);
    if (changed) throw changed;
    const people = new Set((await this.engine.inside(groupId)).people.map((p) => p.userId));
    return { inside: approved.filter((id) => people.has(id)) };
  }

  /** What keeps a person's devices from being added for now, and not from being added later. */
  private static later(error: unknown): boolean {
    return error instanceof NotApprovedError || error instanceof SetupRequiredError || error instanceof DeviceNotCertifiedError || error instanceof KeyChangedError || error instanceof IdentityError || error instanceof ApiError;
  }

  /** What stops a word to the group for now and is no failure of what was done: it is said the next time. */
  private static passing(error: unknown): void {
    if (!(error instanceof PostRefusedError || error instanceof UnverifiedDeviceError || error instanceof ApiError)) throw error;
  }

  /** Says to the group who was let in, where that is still to be said: signed, and only by an owner's or a moderator's device. */
  async tell(serverId: string, groupId: string): Promise<void> {
    const { epoch, mark, channelId, people } = await this.engine.untold(groupId);
    // This person is always among them: with nobody else to name it still says whose group it is
    if (people.length === 0) return;
    try {
      for (let i = 0; i < people.length; i += MAX_ADMITTED) {
        const body = encodeBody(parseBody({ k: "admit", server: serverId, ...(channelId ? { channel: channelId } : {}), epoch, mark, people: people.slice(i, i + MAX_ADMITTED), ts: this.engine.clock() }));
        const { userId, signature } = await this.engine.attest(groupId, body);
        await this.engine.send(groupId, sealEnvelope(userId, body, signature), [], undefined, serverId);
      }
      await this.engine.told(groupId);
    } catch (error) {
      ServerPeople.passing(error);
    }
  }
}
