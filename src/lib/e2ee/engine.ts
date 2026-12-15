import { ApiError, type CommitBody, type E2eeApi, type StoredCommit } from "./api";
import { equalBytes, fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "./bytes";
import { E2eeDisabledError, requireE2ee } from "./flag";
import { lockName, type LockMode, type LockProvider } from "./locks";
import type { StateStore } from "./store";
import type { Vault } from "./vault";
import type { Mls } from "./wasm/pkg/mls";

export { E2eeDisabledError };

/** The wasm module's class: given a state it restores it, given nothing it starts empty. */
export type MlsClass = new (state?: Uint8Array | null) => Mls;

/** What the module says about a message it took in (the first byte of `process`'s answer). */
const KIND = { application: 0, commit: 1, removed: 2, proposal: 3, own: 4 } as const;

/** Key packages a device keeps published: more are uploaded when fewer than LOW wait, up to REFILL at a time. */
const KEY_PACKAGES_LOW = 10;
const KEY_PACKAGES_REFILL = 30;
/** The module makes them for 80 days; the server wants an expiry inside 90. */
const KEY_PACKAGE_DAYS = 79;
/** A commit or a message that loses the race for an epoch is made again this many times. */
const TRIES = 4;

interface GroupMeta {
  serverId: string | null;
  /** The last message (by its number in the group) this device has gone through. */
  cursor: number;
  /** The epoch this device joined in: earlier messages were never for it. */
  joinedEpoch: number;
  /** Set when a commit took this device out of the group. */
  removed: boolean;
  /** A commit this device staged and sent, whose outcome it has not seen yet. */
  pending?: CommitBody;
}
interface InboxItem {
  groupId: string;
  seq: number;
  epoch: number;
  /** The plaintext, base64url; null when the message could not be opened. */
  data: string | null;
  error?: string;
}
interface OutboxItem {
  groupId: string;
  clientId: string;
  plaintext: string;
  epoch?: number;
  ciphertext?: string;
}
interface Meta {
  v: 1;
  deviceId: string;
  registered: boolean;
  groups: Record<string, GroupMeta>;
  inbox: InboxItem[];
  outbox: OutboxItem[];
  sent: Record<string, number>;
}

class Session {
  constructor(
    public mls: Mls,
    public meta: Meta,
    public version: number,
  ) {}
}

export interface EngineDeps {
  enabled: boolean;
  profile: string;
  Mls: MlsClass;
  store: StateStore;
  vault: Vault;
  locks: LockProvider;
  api: E2eeApi;
  randomUUID?: () => string;
  now?: () => number;
}

export interface Received {
  seq: number;
  epoch: number;
  /** The message, or null when it could not be opened (see `error`). */
  plaintext: Uint8Array | null;
  error?: string;
}

export interface GroupSummary {
  groupId: string;
  serverId: string | null;
  epoch: number;
  /** Device ids in the group, as this device sees them. */
  devices: string[];
  removed: boolean;
}

const emptyMeta = (): Meta => ({ v: 1, deviceId: "", registered: false, groups: {}, inbox: [], outbox: [], sent: {} });

/**
 * The end-to-end encryption of one device (one profile) in the browser. Everything it does runs under the profile's Web Lock
 * and works on the state as stored: it reads and opens the record, changes it, and writes it back sealed before it lets go of
 * the lock, so a second tab always starts from what the first one left. Nothing here is on a timer: each method is something
 * the caller asked for, and a caller asks to `sync` when it has a reason to (a stream event, a person opening a group).
 */
export class E2eeEngine {
  private cache: Session | null = null;

  private constructor(private deps: EngineDeps) {}

  /** Every way into the engine starts here, and stops here while the switch is off. */
  static create(deps: EngineDeps): E2eeEngine {
    requireE2ee(deps.enabled);
    return new E2eeEngine(deps);
  }

  private uuid() {
    return (this.deps.randomUUID ?? (() => crypto.randomUUID()))();
  }

  // ---- the stored state ----

  private async load(): Promise<Session> {
    const { store, vault, profile, Mls } = this.deps;
    const sealed = await store.read(profile);
    if (!sealed) {
      this.drop();
      return new Session(new Mls(null), emptyMeta(), 0);
    }
    if (this.cache && this.cache.version === sealed.version) return this.cache;
    this.drop();
    const [metaBytes, state] = readFrames(await vault.open(profile, sealed));
    const session = new Session(new Mls(state), JSON.parse(text(metaBytes)) as Meta, sealed.version);
    this.cache = session;
    return session;
  }

  private drop() {
    this.cache?.mls.free();
    this.cache = null;
  }

  private async save(s: Session): Promise<void> {
    const { store, vault, profile } = this.deps;
    const plain = putFrames([utf8(JSON.stringify(s.meta)), s.mls.export_state()]);
    const next = await vault.seal(profile, s.version + 1, plain);
    await store.write(profile, s.version, next);
    s.version += 1;
    if (this.cache !== s) {
      this.drop();
      this.cache = s;
    }
  }

  private txn<T>(mode: LockMode, fn: (s: Session) => Promise<T>): Promise<T> {
    return this.deps.locks.request(lockName(this.deps.profile), mode, async () => {
      const s = await this.load();
      try {
        return await fn(s);
      } catch (error) {
        // What was changed in memory may not be what is stored: read it again next time.
        this.drop();
        throw error;
      }
    });
  }

  private group(s: Session, groupId: string): GroupMeta {
    const gm = s.meta.groups[groupId];
    if (!gm) throw new Error("This device is not in that group");
    return gm;
  }

  // ---- the device ----

  /**
   * Starts the device on its first run (makes its signing key and id, registers it, publishes key packages) and, on every
   * run, joins the groups it has welcomes for. Safe to call again.
   */
  open(): Promise<{ deviceId: string }> {
    return this.txn("exclusive", async (s) => {
      if (!s.mls.has_identity()) {
        const deviceId = this.uuid();
        s.mls.init_identity(utf8(deviceId));
        s.meta.deviceId = deviceId;
        await this.save(s);
      }
      if (!s.meta.registered) {
        await this.register(s);
      }
      await this.ensureKeyPackages(s);
      await this.joinWelcomes(s);
      return { deviceId: s.meta.deviceId };
    });
  }

  private async register(s: Session) {
    const { api } = this.deps;
    try {
      await api.registerDevice(s.meta.deviceId, toB64u(s.mls.certificate()));
    } catch (error) {
      // Registered earlier by a run that stopped before it wrote that down.
      if (!(error instanceof ApiError && error.status === 409 && (await api.ownDevices()).some((d) => d.deviceId === s.meta.deviceId && !d.revokedAt))) throw error;
    }
    s.meta.registered = true;
    await this.save(s);
  }

  private async ensureKeyPackages(s: Session) {
    const { api } = this.deps;
    const have = await api.keyPackageCount(s.meta.deviceId);
    const fresh = have.available < KEY_PACKAGES_LOW ? KEY_PACKAGES_REFILL : 0;
    if (!fresh && have.lastResort) return;
    const expiresAt = new Date((this.deps.now?.() ?? Date.now()) + KEY_PACKAGE_DAYS * 86_400_000).toISOString();
    const pairs: { ref: string; keyPackage: string; lastResort?: boolean; expiresAt: string }[] = [];
    const take = (packed: Uint8Array, lastResort: boolean) => {
      const frames = readFrames(packed);
      for (let i = 0; i < frames.length; i += 2) {
        pairs.push({ ref: toB64u(frames[i]), keyPackage: toB64u(frames[i + 1]), ...(lastResort ? { lastResort: true } : {}), expiresAt });
      }
    };
    if (fresh) take(s.mls.key_packages(fresh, false), false);
    if (!have.lastResort) take(s.mls.key_packages(1, true), true);
    // The private halves are in the state; they are written before anyone can be handed the public ones.
    await this.save(s);
    await api.uploadKeyPackages(s.meta.deviceId, pairs);
  }

  /** Joins the groups this device has welcomes for. */
  private async joinWelcomes(s: Session) {
    const { api } = this.deps;
    for (const w of await api.welcomes(s.meta.deviceId)) {
      if (!s.meta.groups[w.groupId]) {
        try {
          const id = text(s.mls.join(fromB64u(w.welcome)));
          if (id !== w.groupId) throw new Error("The welcome is for another group");
          s.meta.groups[id] = { serverId: null, cursor: 0, joinedEpoch: Number(s.mls.epoch(utf8(id))), removed: false };
          await this.save(s);
        } catch (error) {
          // A welcome that cannot be opened never will be; it is not kept waiting.
          if (!(error instanceof Error)) throw error;
        }
      }
      await api.deleteWelcome(w.id);
    }
  }

  joinWelcomesNow(): Promise<GroupSummary[]> {
    return this.txn("exclusive", async (s) => {
      await this.joinWelcomes(s);
      return this.summaries(s);
    });
  }

  // ---- groups ----

  /** Makes a group with this device alone in it (epoch 0). */
  createGroup(serverId?: string | null): Promise<{ groupId: string; epoch: number }> {
    return this.txn("exclusive", async (s) => {
      const made = await this.deps.api.createGroup(s.meta.deviceId, serverId);
      s.mls.create_group(utf8(made.groupId));
      s.meta.groups[made.groupId] = { serverId: made.serverId, cursor: 0, joinedEpoch: 0, removed: false };
      await this.save(s);
      return { groupId: made.groupId, epoch: made.epoch };
    });
  }

  groups(): Promise<GroupSummary[]> {
    return this.txn("shared", async (s) => this.summaries(s));
  }

  private summaries(s: Session): GroupSummary[] {
    return Object.entries(s.meta.groups).map(([groupId, gm]) => ({
      groupId,
      serverId: gm.serverId,
      epoch: gm.removed ? -1 : Number(s.mls.epoch(utf8(groupId))),
      devices: gm.removed ? [] : readFrames(s.mls.members(utf8(groupId))).map(text),
      removed: gm.removed,
    }));
  }

  /** Asks to be added to a group of a server this person is in; a member admits it with `admitPending`. */
  requestJoin(groupId: string): Promise<void> {
    return this.txn("shared", async (s) => this.deps.api.requestJoin(groupId, s.meta.deviceId));
  }

  /** Adds the devices of one person to a group (all their live devices, or the ones named). */
  addDevices(groupId: string, userId: string, deviceIds?: string[]): Promise<{ epoch: number; added: string[]; missing: string[] }> {
    return this.txn("exclusive", (s) => this.addDevicesLocked(s, groupId, userId, deviceIds));
  }

  private async addDevicesLocked(s: Session, groupId: string, userId: string, deviceIds?: string[]) {
    const gm = this.group(s, groupId);
    await this.pull(s, groupId);
    this.alive(gm);
    const { api } = this.deps;
    let added: string[] = [];
    let missing: string[] = [];
    const epoch = await this.commitLoop(s, groupId, async () => {
      added = [];
      missing = [];
      const inGroup = new Set((await api.group(groupId)).devices.map((d) => d.deviceId));
      const devices = await api.userDevices(userId);
      const wanted = (deviceIds ?? devices.map((d) => d.deviceId)).filter((id) => !inGroup.has(id));
      if (wanted.length === 0) return null;
      const claimed = await api.claim(userId, wanted);
      missing = claimed.missing;
      if (claimed.devices.length === 0) return null;
      const certificates = new Map(devices.map((d) => [d.deviceId, fromB64u(d.certificate)]));
      for (const d of claimed.devices) this.checkKeyPackage(s, d.deviceId, fromB64u(d.keyPackage), certificates.get(d.deviceId));
      const [commit, welcome] = readFrames(s.mls.add_members(utf8(groupId), putFrames(claimed.devices.map((d) => fromB64u(d.keyPackage)))));
      added = claimed.devices.map((d) => d.deviceId);
      return { commit, adds: claimed.devices.map((d) => ({ deviceId: d.deviceId, welcome: toB64u(welcome) })), removes: [] as string[] };
    });
    return { epoch, added, missing };
  }

  /** Takes devices out of a group. */
  removeDevices(groupId: string, deviceIds: string[]): Promise<{ epoch: number }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      const epoch = await this.commitLoop(s, groupId, async () => {
        const inGroup = new Set(readFrames(s.mls.members(utf8(groupId))).map(text));
        const going = deviceIds.filter((id) => inGroup.has(id));
        if (going.length === 0) return null;
        const [commit] = readFrames(s.mls.remove_members(utf8(groupId), putFrames(going.map(utf8))));
        return { commit, adds: [], removes: going };
      });
      return { epoch };
    });
  }

  /** Renews this device's keys in the group with a commit of its own. */
  commit(groupId: string): Promise<{ epoch: number }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      const epoch = await this.commitLoop(s, groupId, async () => {
        const [commit] = readFrames(s.mls.commit(utf8(groupId)));
        return { commit, adds: [], removes: [] };
      });
      return { epoch };
    });
  }

  /** Adds the devices that asked to join (a member of the server only; the routes check it). */
  admitPending(groupId: string): Promise<{ added: string[] }> {
    return this.txn("exclusive", async (s) => {
      this.group(s, groupId);
      const waiting = await this.deps.api.pendingJoins(groupId);
      const byUser = new Map<string, string[]>();
      for (const w of waiting) byUser.set(w.userId, [...(byUser.get(w.userId) ?? []), w.deviceId]);
      const added: string[] = [];
      for (const [userId, ids] of byUser) {
        const result = await this.addDevicesLocked(s, groupId, userId, ids);
        added.push(...result.added);
      }
      return { added };
    });
  }

  /**
   * A key package the server handed out is for the device it says only if its credential names that device and carries the
   * signing key in the device's certificate. The server cannot be trusted to have given the right one.
   */
  private checkKeyPackage(s: Session, deviceId: string, keyPackage: Uint8Array, certificate: Uint8Array | undefined) {
    const [identity, signatureKey] = readFrames(s.mls.inspect_key_package(keyPackage));
    if (text(identity) !== deviceId) throw new Error("A key package is for another device than the server said");
    if (!certificate) throw new Error("A device has no certificate");
    const [certIdentity, certKey] = readFrames(certificate);
    if (text(certIdentity) !== deviceId || !equalBytes(certKey, signatureKey)) throw new Error("A key package does not match the device's certificate");
  }

  private alive(gm: GroupMeta) {
    if (gm.removed) throw new Error("This device has been removed from the group");
  }

  /**
   * Stages the commit `build` makes, sends it, and takes it in when the group accepted it (merges it), or throws it away and
   * tries again after catching up when another commit won the epoch. `build` returns null when there is nothing left to do.
   * Answers the group's epoch.
   */
  private async commitLoop(
    s: Session,
    groupId: string,
    build: () => Promise<{ commit: Uint8Array; adds: { deviceId: string; welcome: string }[]; removes: string[] } | null>,
  ): Promise<number> {
    const gm = this.group(s, groupId);
    const gid = utf8(groupId);
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const made = await build();
      if (!made) return Number(s.mls.epoch(gid));
      const body: CommitBody = { deviceId: s.meta.deviceId, epoch: Number(s.mls.epoch(gid)), commit: toB64u(made.commit), adds: made.adds, removes: made.removes };
      gm.pending = body;
      await this.save(s);
      let result;
      try {
        result = await this.deps.api.postCommit(groupId, body);
      } catch (error) {
        if (error instanceof ApiError) {
          // The group refused it for good: nothing to wait for.
          s.mls.discard_pending(gid);
          gm.pending = undefined;
          await this.save(s);
        }
        // Anything else (the network) leaves it staged: the next sync finds out whether the group took it.
        throw error;
      }
      if (result.ok) {
        s.mls.merge_pending(gid);
        gm.pending = undefined;
        await this.save(s);
        return Number(s.mls.epoch(gid));
      }
      s.mls.discard_pending(gid);
      gm.pending = undefined;
      await this.save(s);
      await this.pull(s, groupId);
    }
    throw new Error("The group kept changing; try again");
  }

  // ---- catching up ----

  /** Settles a commit this device sent and did not see the end of. */
  private async reconcile(s: Session, groupId: string) {
    const gm = this.group(s, groupId);
    const pending = gm.pending;
    if (!pending) return;
    const gid = utf8(groupId);
    const stored = (await this.deps.api.commitsAfter(groupId, pending.epoch, 1)).commits.find((c) => c.epoch === pending.epoch);
    let mine: boolean;
    if (stored) {
      mine = equalBytes(fromB64u(stored.commit), fromB64u(pending.commit));
    } else {
      mine = (await this.deps.api.postCommit(groupId, pending)).ok;
    }
    if (mine) s.mls.merge_pending(gid);
    else s.mls.discard_pending(gid);
    gm.pending = undefined;
    await this.save(s);
  }

  /** Takes in the commits and messages of the group this device has not seen, in the order the group made them. */
  private async pull(s: Session, groupId: string): Promise<void> {
    const { api } = this.deps;
    const gm = this.group(s, groupId);
    if (gm.removed) return;
    const gid = utf8(groupId);
    try {
      await this.reconcile(s, groupId);
    } catch (error) {
      if (await this.leftGroup(s, groupId, error)) return;
      throw error;
    }
    let commits: StoredCommit[] = [];

    // Applies the commits until the group is in `target` (or the group has no more commits).
    const advanceTo = async (target: number) => {
      while (!gm.removed && Number(s.mls.epoch(gid)) < target) {
        const here = Number(s.mls.epoch(gid));
        let next = commits.find((c) => c.epoch === here);
        if (!next) {
          commits = (await api.commitsAfter(groupId, here, 100)).commits;
          next = commits.find((c) => c.epoch === here);
          if (!next) return;
        }
        const kind = s.mls.process(gid, fromB64u(next.commit))[0];
        if (kind === KIND.removed) gm.removed = true;
        else if (kind !== KIND.commit) throw new Error("A stored commit was not a commit this device could take in");
      }
    };

    for (;;) {
      let page;
      try {
        page = await api.messagesAfter(groupId, gm.cursor);
      } catch (error) {
        if (await this.leftGroup(s, groupId, error)) return;
        throw error;
      }
      for (const m of page.messages) {
        if (m.epoch >= gm.joinedEpoch) {
          await advanceTo(m.epoch);
          if (gm.removed) break;
          try {
            const out = s.mls.process(gid, fromB64u(m.ciphertext));
            if (out[0] === KIND.application) s.meta.inbox.push({ groupId, seq: m.seq, epoch: m.epoch, data: toB64u(out.subarray(1)) });
          } catch (error) {
            s.meta.inbox.push({ groupId, seq: m.seq, epoch: m.epoch, data: null, error: error instanceof Error ? error.message : String(error) });
          }
        }
        gm.cursor = m.seq;
      }
      await this.save(s);
      if (gm.removed || !page.hasMore) break;
    }
    await advanceTo(Number.MAX_SAFE_INTEGER);
    await this.save(s);
  }

  /**
   * The group's routes answer 404 to a device that is no longer in the group (it was removed, or its person left the server),
   * and a removed device cannot fetch the commit that removed it: that answer is how it learns.
   */
  private async leftGroup(s: Session, groupId: string, error: unknown): Promise<boolean> {
    if (!(error instanceof ApiError) || error.status !== 404) return false;
    this.group(s, groupId).removed = true;
    await this.save(s);
    return true;
  }

  /** Sends the messages waiting in the outbox of the group. */
  private async drain(s: Session, groupId: string): Promise<void> {
    const { api } = this.deps;
    const gm = this.group(s, groupId);
    const gid = utf8(groupId);
    for (const item of s.meta.outbox.filter((o) => o.groupId === groupId)) {
      for (let attempt = 0; ; attempt++) {
        if (attempt === TRIES) throw new Error("The group kept changing; try again");
        if (!item.ciphertext) {
          item.epoch = Number(s.mls.epoch(gid));
          item.ciphertext = toB64u(s.mls.encrypt(gid, fromB64u(item.plaintext)));
          await this.save(s);
        }
        const result = await api.postMessage(groupId, { deviceId: s.meta.deviceId, epoch: item.epoch as number, clientId: item.clientId, ciphertext: item.ciphertext });
        if (result.ok) {
          s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
          s.meta.sent[item.clientId] = result.seq;
          await this.save(s);
          break;
        }
        // The group moved on while this was made: catch up, then seal it again in the new epoch.
        item.ciphertext = undefined;
        await this.pull(s, groupId);
        this.alive(gm);
      }
    }
  }

  // ---- messages ----

  /** Seals a message for the group and sends it. Sending the same `clientId` again stores nothing new. */
  send(groupId: string, plaintext: Uint8Array): Promise<{ clientId: string; seq: number }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      this.alive(gm);
      const clientId = this.uuid();
      s.meta.outbox.push({ groupId, clientId, plaintext: toB64u(plaintext) });
      await this.save(s);
      await this.pull(s, groupId);
      await this.drain(s, groupId);
      const seq = s.meta.sent[clientId];
      delete s.meta.sent[clientId];
      await this.save(s);
      return { clientId, seq };
    });
  }

  /** Catches up with the group and answers every message not yet acknowledged, oldest first. */
  receive(groupId: string): Promise<Received[]> {
    return this.txn("exclusive", async (s) => {
      this.group(s, groupId);
      await this.pull(s, groupId);
      await this.drain(s, groupId);
      return s.meta.inbox
        .filter((i) => i.groupId === groupId)
        .map((i) => ({ seq: i.seq, epoch: i.epoch, plaintext: i.data === null ? null : fromB64u(i.data), ...(i.error ? { error: i.error } : {}) }));
    });
  }

  /** The caller has the messages up to `seq`: they are dropped from the inbox. */
  ack(groupId: string, seq: number): Promise<void> {
    return this.txn("exclusive", async (s) => {
      s.meta.inbox = s.meta.inbox.filter((i) => !(i.groupId === groupId && i.seq <= seq));
      await this.save(s);
    });
  }
}
