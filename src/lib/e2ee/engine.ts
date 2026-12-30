import { ApiError, isGroupClosed, isGroupFull, type CommitBody, type E2eeApi, type GroupState, type StoredCommit } from "./api";
import { equalBytes, fromB64u, putFrames, readFrames, text, toB64u, utf8 } from "./bytes";
import { readChange, refusalOf, type Leaf, type Listing } from "./changes";
import { decodeRequest, encodeRequest, EnrolmentError, newEphemeral, normalizeCode, openAnswer, REQUEST_NONCE_BYTES, requestCode, requireFresh, sealAnswer } from "./enrol";
import {
  DeviceNotCertifiedError,
  IdentityReplacedError,
  KeyChangedError,
  PostRefusedError,
  RecoveryAcknowledgementRequired,
  RefusedChangeError,
  RestoreMismatchError,
  SetupRequiredError,
  UnverifiedDeviceError,
} from "./errors";
import {
  foldKeyLog,
  identityFromSeed,
  IdentityError,
  issueCertificate,
  LOG_KIND,
  LOG_START,
  parseLogEntry,
  safetyNumber,
  safetyQrPayload,
  sign,
  signLogEntry,
  verify,
  verifyCertificate,
  type DeviceCertificate,
  type Identity,
  type ListedDevice,
  type PersonKeys,
} from "./identity";
import { newRecoveryKey, openSecretStorage, parseRecoveryKey, passkeyProof, formatRecoveryKey, recoveryProof, sealSecretStorage, unwrapWithPasskey, wrapForPasskey } from "./recovery";
import { E2eeDisabledError, requireE2ee } from "./flag";
import { lockName, type LockMode, type LockProvider } from "./locks";
import { DirectMessages, type FileTransport } from "./dm";
import { ChannelMessages } from "./channels";
import { ServerBuilds } from "./builds";
import { ServerNames } from "./names";
import { DM_DOMAIN, signedBytes } from "./dm-protocol";
import type { StateStore } from "./store";
import type { Vault } from "./vault";
import { exportVoiceKey } from "./voice-keys";
import type { Mls } from "./wasm/pkg/mls";
import type { VoiceBlocked, VoiceDevice, VoiceEpochKey } from "@/lib/voice/types";

export { E2eeDisabledError };
export * from "./errors";

/**
 * Where a device stands after `open()`:
 *  - "setup": the person has no identity yet. `beginSetup()` makes one and shows the recovery key; `completeSetup()` finishes once it is acknowledged;
 *  - "enrol": the person has an identity on other devices (or none left): ask a device they hold with `requestEnrolment()`, or restore with the recovery key or a passkey;
 *  - "pending": a request is waiting for another device to answer it (`completeEnrolment()` takes the answer);
 *  - "removed": the person's signed device list no longer names this device;
 *  - "ready": certified, registered and keeping its key packages up.
 */
export type DeviceState = "ready" | "setup" | "enrol" | "pending" | "removed";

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
/** The words the message route refuses a guest of a read-only server with. */
const NO_POSTING = "You do not have permission to post in this server";

/** A time the server gave, in milliseconds; undefined when it gave none. */
function serverTime(createdAt: string | undefined): number | undefined {
  const at = Date.parse(createdAt ?? "");
  return Number.isNaN(at) ? undefined : at;
}

/** The server's rules refusing a message (not a fault, and not the group having moved on), or null for any other failure. */
function postRefusal(error: unknown): PostRefusedError | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  const why = error.body.error;
  return why === "timed_out" || why === NO_POSTING ? new PostRefusedError(why) : null;
}

interface GroupMeta {
  serverId: string | null;
  /** The last message (by its number in the group) this device has gone through. */
  cursor: number;
  /** The cursor and epoch the server was last told of. */
  reported?: { seq: number; epoch: number };
  /** The epoch this device joined in: earlier messages were never for it. */
  joinedEpoch: number;
  /** Set when a commit took this device out of the group. */
  removed: boolean;
  /** Devices in the group that no signed device list stood behind when last checked. */
  unverified?: string[];
  /** The private channel the group is the readers of, if it is one. */
  channelId?: string | null;
  /** Someone the server has cut off is still in the tree and the commit that takes them out could not be made: sends wait (audit 2.2.4, "update pending"). */
  updatePending?: boolean;
  /** A commit this device staged and sent, whose outcome it has not seen yet. */
  pending?: CommitBody;
  /** The epoch that began with the latest commit this device took in that removed a device from the group. */
  removalEpoch?: number;
  /** The owners and moderators and whose each device was, as this device last saw them: a commit read later is judged with them. */
  seen?: { admins: string[]; devices: Record<string, string> };
}
interface InboxItem {
  groupId: string;
  seq: number;
  epoch: number;
  /** The plaintext, base64url; null when the message could not be opened. */
  data: string | null;
  /** When the server stored it, in milliseconds: the time it is shown with. */
  at?: number;
  error?: string;
}
interface OutboxItem {
  groupId: string;
  clientId: string;
  plaintext: string;
  /** The people to alert with a push to a closed browser; goes with the message to the server and no further. */
  notify?: string[];
  /** Whose devices alone may be in the group when it goes out (a direct conversation's two, or this person); absent for a server's group. */
  people?: string[];
  epoch?: number;
  ciphertext?: string;
  /** The caller was told this one waits (`queued`): it stays until the group takes it, and is then handed back (`sentLate`). */
  waiting?: boolean;
}
/** A message that had to wait and has since been stored: the group gives a device nothing back of its own, so this is its copy. */
interface LateItem {
  groupId: string;
  clientId: string;
  seq: number;
  at?: number;
  plaintext: string;
}
/** What this device first saw of a person's identity key, and whether the person compared safety numbers for it. */
interface Pin {
  identityKey: string;
  verified: boolean;
  firstSeen: number;
  /** The person was asked to compare safety numbers for this key and chose to do it later: the page does not ask again by itself. */
  deferred?: boolean;
}
interface SetupMeta {
  /** The identity seed and the recovery key made for this set-up, base64url; they are in the sealed state only until it is complete. */
  seed: string;
  recovery: string;
  stage: "begun" | "stored" | "logged";
}
interface EnrolmentMeta {
  id: string;
  request: string;
  privateKey: string;
  expiresAt: string;
}
interface Meta {
  v: 1;
  deviceId: string;
  /** The person's own id, as the server names it (what certificates and the key log carry). */
  userId?: string;
  /** The person's identity seed, once this device is certified: it signs device lists and certificates. */
  identitySeed?: string;
  setup?: SetupMeta;
  enrolment?: EnrolmentMeta;
  /** The identity key first seen for each person (trust on first use), and what a changed key was accepted as. */
  pins: Record<string, Pin>;
  /** The key log of each person as this device last checked it, so a log that shows a different history is caught. */
  logs: Record<string, PersonKeys>;
  /** Devices whose certificate and place in their person's signed list have been checked: id to the owner and the device key. */
  verified: Record<string, { userId: string; deviceKey: string }>;
  registered: boolean;
  groups: Record<string, GroupMeta>;
  /** The ids chosen for server groups that are being made, by server and channel: written before the server is asked, gone once the group is stored. */
  creating?: Record<string, string>;
  inbox: InboxItem[];
  outbox: OutboxItem[];
  late: LateItem[];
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
  /** Where the ciphertext of a file goes and comes from (the page's own routes); a test gives its own. */
  files?: FileTransport;
  randomUUID?: () => string;
  now?: () => number;
}

/** A stored message as the live stream carries it (`e2ee.message`). */
export interface Delivered {
  groupId: string;
  seq: number;
  epoch: number;
  ciphertext: string;
  createdAt?: string;
}

export interface Received {
  seq: number;
  epoch: number;
  /** When the server stored it, in milliseconds. */
  at?: number;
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
  /** Devices in the group that no signed device list stood behind when last checked (empty when all do). */
  unverified: string[];
  /** The number of the last message this device has gone through (opened, or skipped because it joined after it). */
  cursor: number;
  /** The private channel the group is the readers of, if it is one. */
  channelId: string | null;
  /** True while a removal is owed that this device could not commit: what it sends to the group waits until the removal is made. */
  updatePending: boolean;
  /** The epoch that began with the latest removal of a device this device has taken in; 0 when it has seen none. */
  removalEpoch: number;
}

export interface ContactStatus {
  userId: string;
  /** "new": first seen now and pinned; "unchanged": the key is the one first seen; "changed": it is not, and nothing is sent to them until the change is accepted. */
  status: "new" | "unchanged" | "changed";
  /** The person compared safety numbers (or scanned the code) for the key pinned. */
  verified: boolean;
  /** The person was asked to compare for the key pinned and chose to do it later: the page asks once per key, not at every visit. */
  deferred: boolean;
  /** Sixty digits in groups of five: the same on both phones. For a changed key, the number of the new key. */
  safetyNumber: string;
  /** The text of the QR code for the safety number (draw it with the QR encoder; a scan is compared with `matchesScanned`). */
  qr: string;
  /** For a changed key: the number of the key first seen, to compare against what the person knew. */
  previousSafetyNumber?: string;
  devices: string[];
}

/** One of the person's devices, as their own screen lists it. */
export interface OwnDevice {
  deviceId: string;
  /** When the server registered it; null for one the server does not know (yet). */
  addedAt: string | null;
  /** The device that is asking. */
  current: boolean;
}

const emptyMeta = (): Meta => ({ v: 1, deviceId: "", pins: {}, logs: {}, verified: {}, registered: false, groups: {}, inbox: [], outbox: [], late: [], sent: {} });

/** A state written before identities existed has none of the newer fields. */
const normalize = (m: Meta): Meta => ({ ...emptyMeta(), ...m });

/** As many devices as the server registers for one person (MAX_LIVE_DEVICES). */
const MAX_DEVICES = 5;

/**
 * The end-to-end encryption of one device (one profile) in the browser. Everything it does runs under the profile's Web Lock
 * and works on the state as stored: it reads and opens the record, changes it, and writes it back sealed before it lets go of
 * the lock, so a second tab always starts from what the first one left. Nothing here is on a timer: each method is something
 * the caller asked for, and a caller asks to `sync` when it has a reason to (a stream event, a person opening a group).
 */
export class E2eeEngine {
  private cache: Session | null = null;
  /** The identity key each person's log showed when this tab last read it from the server, until `forgetKeys`. */
  private readKeys = new Map<string, string>();
  /** The direct messages of this device: the conversations, files, read markers, search and export (src/lib/e2ee/dm.ts). */
  readonly dm: DirectMessages;
  /** The messages of a server's channels: the server's one group, files, read markers, search and mentions (src/lib/e2ee/channels.ts). */
  readonly channels: ChannelMessages;


  /** The sealed names of a server on end-to-end encryption: sealing, opening, the key between members, search by name (src/lib/e2ee/names.ts). */
  readonly names: ServerNames;
  /** The builds the members of a server's group run, compared with this client's own pinned build (src/lib/e2ee/builds.ts). */
  readonly builds: ServerBuilds;

  private constructor(private deps: EngineDeps) {
    this.dm = new DirectMessages(this, deps.api, deps.files ?? null, { now: deps.now, randomUUID: deps.randomUUID });
    this.channels = new ChannelMessages(this, deps.api, deps.files ?? null, this.dm, { now: deps.now, randomUUID: deps.randomUUID });
    this.names = new ServerNames(this, deps.api);
    this.builds = new ServerBuilds(this);
  }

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
    const session = new Session(new Mls(state), normalize(JSON.parse(text(metaBytes)) as Meta), sealed.version);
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
   * Starts the device on its first run (makes its signing key and id) and, on every run, says where it stands (`DeviceState`).
   * A certified device checks its person's key log (a log that names another identity throws `IdentityReplacedError`), registers
   * itself if it has not, keeps its key packages up and joins the groups it has welcomes for. A device that is not certified
   * yet registers nothing and publishes nothing: that is `completeSetup`, `completeEnrolment` or a restore. Safe to call again.
   */
  open(): Promise<{ deviceId: string; state: DeviceState }> {
    return this.txn("exclusive", async (s) => {
      if (!s.mls.has_identity()) {
        const deviceId = this.uuid();
        s.mls.init_identity(utf8(deviceId));
        s.meta.deviceId = deviceId;
        await this.save(s);
      }
      const account = await this.deps.api.account();
      if (s.meta.userId !== account.userId) {
        s.meta.userId = account.userId;
        await this.save(s);
      }
      const deviceId = s.meta.deviceId;
      if (!s.meta.identitySeed) return { deviceId, state: await this.uncertifiedState(s) };
      const keys = await this.ownKeys(s);
      if (!keys.devices.some((d) => d.deviceId === deviceId)) return { deviceId, state: "removed" as const };
      if (!s.meta.registered) await this.register(s);
      await this.ensureKeyPackages(s);
      await this.joinWelcomes(s);
      return { deviceId, state: "ready" as const };
    });
  }

  private async uncertifiedState(s: Session): Promise<DeviceState> {
    if (s.meta.setup) return "setup";
    if (s.meta.enrolment) return "pending";
    return (await this.personKeys(s, this.userId(s))) ? "enrol" : "setup";
  }

  private userId(s: Session): string {
    if (!s.meta.userId) throw new SetupRequiredError("The device has not been opened");
    return s.meta.userId;
  }

  private async identity(s: Session): Promise<Identity> {
    if (!s.meta.identitySeed) throw new SetupRequiredError("This device does not hold the person's identity yet");
    return identityFromSeed(fromB64u(s.meta.identitySeed));
  }

  private deviceKey(s: Session): Uint8Array {
    return readFrames(s.mls.certificate())[1];
  }

  private async register(s: Session) {
    const identity = await this.identity(s);
    const certificate = await issueCertificate(identity, { userId: this.userId(s), deviceId: s.meta.deviceId, deviceKey: this.deviceKey(s), issuedAt: this.deps.now?.() ?? Date.now() });
    await this.registerCertificate(s, certificate);
  }

  private async registerCertificate(s: Session, certificate: Uint8Array) {
    const { api } = this.deps;
    try {
      await api.registerDevice(s.meta.deviceId, toB64u(certificate));
    } catch (error) {
      // Registered earlier by a run that stopped before it wrote that down.
      if (!(error instanceof ApiError && error.status === 409 && (await api.ownDevices()).some((d) => d.deviceId === s.meta.deviceId && !d.revokedAt))) throw error;
    }
    s.meta.registered = true;
    await this.save(s);
  }

  // ---- who sent a message, and what this device keeps beside its state ----

  /** The person's id and this device's id, once the device has been opened. */
  whoami(): Promise<{ userId: string; deviceId: string }> {
    return this.txn("shared", async (s) => ({ userId: this.userId(s), deviceId: s.meta.deviceId }));
  }

  /**
   * Signs `content` for a group with the person's identity key (which every certified device holds), in the direct-message
   * domain and bound to the group, so the signature cannot be moved to another group. The receiver's `checkAttestations` is
   * how a message is known to be from the person it says: the group's own framing does not tell the module who sent it.
   */
  attest(groupId: string, content: Uint8Array): Promise<{ userId: string; signature: Uint8Array }> {
    return this.txn("shared", async (s) => ({ userId: this.userId(s), signature: await sign(await this.identity(s), DM_DOMAIN, signedBytes(groupId, content)) }));
  }

  /**
   * Whether each item is signed by the person it names: the signature has to check against the identity key that person's signed
   * key log shows now, which is the key this device first saw for them (or accepted). A person whose key changed since, or who has
   * no log, fails every item until the change is accepted. The key log is read once for each person, however many items they have.
   * With `held`, a log this tab has read since it was last told of a change (`forgetKeys`) is not read again.
   */
  checkAttestations(groupId: string, items: { userId: string; content: Uint8Array; signature: Uint8Array }[], options: { held?: boolean } = {}): Promise<boolean[]> {
    return this.txn("exclusive", async (s) => {
      const keys = new Map<string, Uint8Array | null>();
      for (const userId of new Set(items.map((i) => i.userId))) {
        const read = options.held ? this.readKeys.get(userId) : undefined;
        // Only the key this device trusts for the person: one that differs goes the long way and is refused there
        if (read && read === (userId === s.meta.userId ? toB64u((await this.identity(s)).publicKey) : s.meta.pins[userId]?.identityKey)) {
          keys.set(userId, fromB64u(read));
          continue;
        }
        try {
          const person = userId === s.meta.userId ? await this.ownKeys(s) : await this.contactKeys(s, userId);
          keys.set(userId, fromB64u(person.identityKey));
        } catch (error) {
          if (!(error instanceof KeyChangedError || error instanceof SetupRequiredError || error instanceof IdentityError || error instanceof IdentityReplacedError)) throw error;
          keys.set(userId, null);
        }
      }
      await this.save(s);
      const out: boolean[] = [];
      for (const item of items) {
        const key = keys.get(item.userId);
        out.push(key ? await verify(key, DM_DOMAIN, signedBytes(groupId, item.content), item.signature) : false);
      }
      return out;
    });
  }

  /** What this device keeps beside its state, sealed under the same key and under the same lock (the conversations' messages, markers and index). */
  localRead(name: string): Promise<Uint8Array | null> {
    return this.deps.locks.request(lockName(this.deps.profile), "shared", async () => {
      const sealed = await this.deps.store.read(`${this.deps.profile}#${name}`);
      return sealed ? this.deps.vault.open(this.deps.profile, sealed, name) : null;
    });
  }

  /**
   * Reads a record, lets `change` make the next one and writes it, all under the profile's lock, so two tabs that fold the same
   * messages in take turns and the second starts from what the first wrote. `change` answers null to leave it as it is. It must
   * not call anything else of the engine (the lock is not re-entrant).
   */
  localUpdate<T>(name: string, change: (current: Uint8Array | null) => Promise<{ data: Uint8Array | null; result: T }> | { data: Uint8Array | null; result: T }): Promise<T> {
    return this.deps.locks.request(lockName(this.deps.profile), "exclusive", async () => {
      const { store, vault, profile } = this.deps;
      const key = `${profile}#${name}`;
      const sealed = await store.read(key);
      const { data, result } = await change(sealed ? await vault.open(profile, sealed, name) : null);
      if (data) await store.write(key, sealed?.version ?? 0, await vault.seal(profile, (sealed?.version ?? 0) + 1, data, name));
      return result;
    });
  }

  // ---- key logs, pins and verified devices ----

  /**
   * A person's key log as far as it checks out, read from the server from where this device last stopped (null when they have none).
   * An entry that does not chain from what this device saw, that is not signed by the identity in force or that breaks a rule of
   * the log throws an `IdentityError`.
   */
  private async personKeys(s: Session, userId: string): Promise<PersonKeys | null> {
    let state = s.meta.logs[userId] ?? null;
    for (;;) {
      const page = await this.deps.api.keyLog(userId, state?.seq ?? 0);
      if (page.entries.length === 0) break;
      state = await foldKeyLog(userId, page.entries, state);
      if (!page.hasMore) break;
    }
    if (state) {
      s.meta.logs[userId] = state;
      this.readKeys.set(userId, state.identityKey);
    }
    return state;
  }

  /** This person's own log, which must name the identity this device holds. */
  private async ownKeys(s: Session): Promise<PersonKeys> {
    const keys = await this.personKeys(s, this.userId(s));
    if (!keys) throw new IdentityReplacedError("The person's key log is gone");
    if (keys.identityKey !== toB64u((await this.identity(s)).publicKey)) throw new IdentityReplacedError();
    return keys;
  }

  /**
   * A person's key log from its first entry, as the server has it, checked here (every signature and rule) and against the identity
   * key this device has pinned for them: what a report carries so the server can check a message against it. A person whose key
   * changed since this device saw it throws `KeyChangedError` until the change is accepted.
   */
  signedKeyLog(userId: string): Promise<{ seq: number; prevHash: string; entry: string; hash: string }[]> {
    return this.txn("exclusive", async (s) => {
      await this.contactKeys(s, userId);
      const rows = await this.logRows(userId);
      await foldKeyLog(userId, rows);
      return rows;
    });
  }

  /** A person's key log from its first entry, as the server gives it (not checked). */
  private async logRows(userId: string): Promise<{ seq: number; prevHash: string; entry: string; hash: string }[]> {
    const rows: { seq: number; prevHash: string; entry: string; hash: string }[] = [];
    for (;;) {
      const page = await this.deps.api.keyLog(userId, rows.length ? rows[rows.length - 1].seq : 0);
      rows.push(...page.entries.map(({ seq, prevHash, entry, hash }) => ({ seq, prevHash, entry, hash })));
      if (!page.hasMore || page.entries.length === 0) return rows;
    }
  }

  /** What the log says of a contact, once their identity key is the one this device first saw (or has been told to accept). */
  private async contactKeys(s: Session, userId: string): Promise<PersonKeys> {
    if (userId === s.meta.userId) return this.ownKeys(s);
    const keys = await this.personKeys(s, userId);
    if (!keys) throw new SetupRequiredError("That person has no identity yet");
    const pin = s.meta.pins[userId];
    if (!pin) {
      s.meta.pins[userId] = { identityKey: keys.identityKey, verified: false, firstSeen: this.deps.now?.() ?? Date.now() };
      await this.save(s);
    } else if (pin.identityKey !== keys.identityKey) {
      throw new KeyChangedError(userId);
    }
    return keys;
  }

  /**
   * The certificates of a person's devices as the server lists them, each checked against the person's identity key: a certificate
   * that does not check, or whose device key is not the one in the signed list, throws; a device the signed list does not name
   * (revoked, but still listed by the server) is left out.
   */
  private async certifiedDevices(userId: string, keys: PersonKeys, listed: { deviceId: string; certificate: string }[]) {
    const identityKey = fromB64u(keys.identityKey);
    const out = new Map<string, DeviceCertificate>();
    for (const d of listed) {
      const cert = await verifyCertificate(fromB64u(d.certificate), { userId, identityKey, deviceId: d.deviceId });
      const inList = keys.devices.find((x) => x.deviceId === d.deviceId);
      if (!inList) continue;
      if (inList.deviceKey !== toB64u(cert.deviceKey)) throw new DeviceNotCertifiedError("A device's key is not the one in its person's signed device list");
      out.set(d.deviceId, cert);
    }
    return out;
  }

  // ---- the first device: an identity and its recovery key ----

  /**
   * Makes the person's identity and a recovery key for it, and keeps both in the sealed state; nothing is sent to the server. The
   * recovery key is returned to be shown. The identity does not exist anywhere else until `completeSetup` is called with the
   * acknowledgement, so a person who closes the page here has set up nothing. Called again, it answers the same key.
   * For a person whose identity is lost (no device, no key) this is also the way to start over: the old devices are revoked and
   * their contacts are warned that the key changed.
   */
  beginSetup(): Promise<{ recoveryKey: string }> {
    return this.txn("exclusive", async (s) => {
      this.userId(s);
      if (s.meta.identitySeed) throw new SetupRequiredError("This device already holds the person's identity");
      if (!s.meta.setup) {
        const key = await newRecoveryKey();
        s.meta.setup = { seed: toB64u(crypto.getRandomValues(new Uint8Array(32))), recovery: toB64u(key.secret), stage: "begun" };
        s.meta.enrolment = undefined;
        await this.save(s);
      }
      return { recoveryKey: await formatRecoveryKey(fromB64u(s.meta.setup.recovery)) };
    });
  }

  /**
   * Finishes the set-up once the person has confirmed that losing every device and the recovery key loses the history
   * (`acknowledged: true`; anything else throws `RecoveryAcknowledgementRequired` before a thing is done or sent). In this order, so a
   * stop at any step can be resumed: the secret-storage blob goes to the server (which refuses it without the acknowledgement as
   * well), the key log gets its first entry (or, for a person starting over, a reset), and the device is certified and registered.
   */
  completeSetup(options: { acknowledged: boolean }): Promise<{ deviceId: string }> {
    if (options?.acknowledged !== true) return Promise.reject(new RecoveryAcknowledgementRequired());
    return this.txn("exclusive", async (s) => {
      const setup = s.meta.setup;
      if (!setup) throw new SetupRequiredError("Begin the set-up first");
      const { api } = this.deps;
      const userId = this.userId(s);
      const identity = await identityFromSeed(fromB64u(setup.seed));
      const secret = fromB64u(setup.recovery);
      const mine: ListedDevice = { deviceId: s.meta.deviceId, deviceKey: this.deviceKey(s) };
      let started = false;

      if (setup.stage === "begun") {
        const blob = await sealSecretStorage(secret, userId, { identitySeed: identity.seed });
        await api.storeRecovery(toB64u(blob), toB64u(await recoveryProof(secret)));
        setup.stage = "stored";
        await this.save(s);
      }
      if (setup.stage === "stored") {
        const existing = await this.personKeys(s, userId);
        if (!existing || existing.identityKey !== toB64u(identity.publicKey)) {
          const entry = await signLogEntry(identity, {
            kind: existing ? LOG_KIND.reset : LOG_KIND.genesis,
            userId,
            version: (existing?.version ?? 0) + 1,
            devices: [mine],
            at: this.deps.now?.() ?? Date.now(),
          });
          const done = await api.appendKeyLog(toB64u(existing ? fromB64u(existing.head) : LOG_START), toB64u(entry));
          if (!done.ok) throw new Error("The key log changed while setting up; try again");
          started = existing !== null;
          s.meta.logs[userId] = (await this.personKeys(s, userId)) as PersonKeys;
        }
        setup.stage = "logged";
        await this.save(s);
      }
      s.meta.identitySeed = setup.seed;
      s.meta.pins[userId] = { identityKey: toB64u(identity.publicKey), verified: true, firstSeen: this.deps.now?.() ?? Date.now() };
      // First the old devices: they would count against the new one's place
      if (started) await this.revokeOtherDevices(s);
      await this.register(s);
      s.meta.setup = undefined;
      await this.save(s);
      await this.ensureKeyPackages(s);
      await this.joinWelcomes(s);
      return { deviceId: s.meta.deviceId };
    });
  }

  private async revokeOtherDevices(s: Session) {
    const { api } = this.deps;
    for (const d of (await api.account()).devices) if (!d.revokedAt && d.deviceId !== s.meta.deviceId) await api.revokeDevice(d.deviceId);
  }

  /** Where the person's recovery stands on the server: set up or not, locked or not, and which passkeys can unlock it. */
  recoveryStatus() {
    return this.deps.api.recoveryStatus();
  }

  // ---- a new device: restore, or ask an existing one ----

  /**
   * Restores the identity on this device from the recovery key (or what a passkey unlocked: see `restoreWithPasskey`). The typed
   * key is checked for typing mistakes before anything is sent; the server releases the blob only to a session with a fresh proof
   * of the second factor and the right proof of the key (ten wrong ones lock it). The identity found is checked against the key log
   * (a blob that opens to another identity is refused), this device is added to the signed list and certified, and, with
   * `revokeOthers`, every other device is taken out of the list and revoked: the choice after losing them all.
   */
  restoreWithRecoveryKey(recoveryKey: string, options: { revokeOthers?: boolean } = {}): Promise<{ deviceId: string }> {
    return this.txn("exclusive", async (s) => {
      this.userId(s);
      const secret = await parseRecoveryKey(recoveryKey);
      const released = await this.deps.api.releaseRecovery(toB64u(await recoveryProof(secret)));
      return this.finishRestore(s, secret, fromB64u(released.blob), options);
    });
  }

  /**
   * The same restore through a passkey of TheCord's own: the page asked the browser for the passkey's PRF output (WebAuthn is a page
   * API) and passes it here. The proof of the output releases the blob and the wrap of the recovery key; the output opens the wrap.
   */
  restoreWithPasskey(passkey: { passkeyId: string; credentialId: string; prfOutput: Uint8Array }, options: { revokeOthers?: boolean } = {}): Promise<{ deviceId: string }> {
    return this.txn("exclusive", async (s) => {
      const userId = this.userId(s);
      const released = await this.deps.api.releaseRecovery(toB64u(await passkeyProof(passkey.prfOutput)), passkey.passkeyId);
      if (!released.wrap) throw new SetupRequiredError("The server sent no wrap for that passkey");
      const secret = await unwrapWithPasskey(passkey.prfOutput, userId, passkey.credentialId, fromB64u(released.wrap));
      return this.finishRestore(s, secret, fromB64u(released.blob), options);
    });
  }

  private async finishRestore(s: Session, secret: Uint8Array, blob: Uint8Array, options: { revokeOthers?: boolean }) {
    const userId = this.userId(s);
    const { identitySeed } = await openSecretStorage(secret, userId, blob);
    const identity = await identityFromSeed(identitySeed);
    const keys = await this.personKeys(s, userId);
    if (!keys || keys.identityKey !== toB64u(identity.publicKey)) throw new RestoreMismatchError();
    s.meta.identitySeed = toB64u(identitySeed);
    s.meta.pins[userId] = { identityKey: keys.identityKey, verified: true, firstSeen: this.deps.now?.() ?? Date.now() };
    s.meta.setup = undefined;
    s.meta.enrolment = undefined;
    await this.save(s);
    const mine: ListedDevice = { deviceId: s.meta.deviceId, deviceKey: this.deviceKey(s) };
    await this.publishList(s, identity, (current) => [...(options.revokeOthers ? [] : current.filter((d) => d.deviceId !== mine.deviceId)), mine]);
    // First the old devices: they would count against this one's place
    if (options.revokeOthers) await this.revokeOtherDevices(s);
    await this.register(s);
    await this.ensureKeyPackages(s);
    await this.joinWelcomes(s);
    return { deviceId: s.meta.deviceId };
  }

  /**
   * Appends a signed device list to this person's key log: `change` is given the devices now listed and answers the new list.
   * When another device appended first (409), the log is read again and the change is made on top of it.
   */
  private async publishList(s: Session, identity: Identity, change: (current: ListedDevice[]) => ListedDevice[]): Promise<PersonKeys> {
    const { api } = this.deps;
    const userId = this.userId(s);
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const keys = await this.personKeys(s, userId);
      if (!keys || keys.identityKey !== toB64u(identity.publicKey)) throw new IdentityReplacedError();
      const current = keys.devices.map((d) => ({ deviceId: d.deviceId, deviceKey: fromB64u(d.deviceKey) }));
      const next = change(current);
      // Only growth is refused: a person who has more from before can still take one away
      if (next.length > MAX_DEVICES && next.length > current.length) throw new Error(`A person can have at most ${MAX_DEVICES} devices`);
      const entry = await signLogEntry(identity, { kind: LOG_KIND.devices, userId, version: keys.version + 1, devices: next, at: this.deps.now?.() ?? Date.now() });
      const done = await api.appendKeyLog(keys.head, toB64u(entry));
      if (done.ok) return (await this.personKeys(s, userId)) as PersonKeys;
    }
    throw new Error("The key log kept changing; try again");
  }

  /**
   * A new device asks the devices the person already has to certify it. Posts a request (the device's key, an ephemeral key and a
   * nonce) and answers the short code to show; the person types it on a device they already use (`approveEnrolment`). The server
   * tells their other connections about the request on the user stream; this device is told of the answer the same way and
   * then calls `completeEnrolment`.
   */
  requestEnrolment(): Promise<{ id: string; code: string; expiresAt: string }> {
    return this.txn("exclusive", async (s) => {
      this.userId(s);
      if (s.meta.identitySeed) throw new SetupRequiredError("This device is already certified");
      if (!(await this.personKeys(s, this.userId(s)))) throw new SetupRequiredError("The person has no identity to be certified by: set one up");
      if (s.meta.enrolment) await this.deps.api.deleteEnrolment(s.meta.enrolment.id).catch(() => undefined);
      const ephemeral = await newEphemeral();
      const request = encodeRequest({
        deviceId: s.meta.deviceId,
        deviceKey: this.deviceKey(s),
        ephemeralKey: ephemeral.publicKey,
        nonce: crypto.getRandomValues(new Uint8Array(REQUEST_NONCE_BYTES)),
        issuedAt: this.deps.now?.() ?? Date.now(),
      });
      const posted = await this.deps.api.requestEnrolment(toB64u(request));
      s.meta.enrolment = { id: posted.id, request: toB64u(request), privateKey: toB64u(ephemeral.privateKey), expiresAt: posted.expiresAt };
      s.meta.setup = undefined;
      await this.save(s);
      return { id: posted.id, code: await requestCode(request), expiresAt: posted.expiresAt };
    });
  }

  /**
   * Takes the answer to this device's request, when there is one: opens it with the private half kept here, checks that the
   * identity in it is the one the key log names and that the certificate is for this device and listed, then registers the device.
   * `{ done: false }` while no device has answered.
   */
  completeEnrolment(): Promise<{ done: boolean; deviceId: string }> {
    return this.txn("exclusive", async (s) => {
      const pending = s.meta.enrolment;
      if (!pending) throw new SetupRequiredError("No request is waiting");
      const { api } = this.deps;
      const userId = this.userId(s);
      const status = await api.enrolment(pending.id);
      if (!status.approved || !status.answer) return { done: false, deviceId: s.meta.deviceId };
      const { seed, certificate } = await openAnswer(fromB64u(pending.request), fromB64u(pending.privateKey), fromB64u(status.answer));
      const identity = await identityFromSeed(seed);
      const keys = await this.personKeys(s, userId);
      if (!keys || keys.identityKey !== toB64u(identity.publicKey)) throw new RestoreMismatchError();
      const cert = await verifyCertificate(certificate, { userId, identityKey: identity.publicKey, deviceId: s.meta.deviceId });
      if (!equalBytes(cert.deviceKey, this.deviceKey(s))) throw new DeviceNotCertifiedError("The certificate is for another key than this device's");
      if (!keys.devices.some((d) => d.deviceId === s.meta.deviceId && d.deviceKey === toB64u(cert.deviceKey))) throw new DeviceNotCertifiedError("The signed device list does not name this device");
      s.meta.identitySeed = toB64u(seed);
      s.meta.pins[userId] = { identityKey: keys.identityKey, verified: true, firstSeen: this.deps.now?.() ?? Date.now() };
      s.meta.enrolment = undefined;
      await this.save(s);
      await this.registerCertificate(s, certificate);
      await api.deleteEnrolment(pending.id).catch(() => undefined);
      await this.ensureKeyPackages(s);
      await this.joinWelcomes(s);
      return { done: true, deviceId: s.meta.deviceId };
    });
  }

  /** Gives up on this device's waiting request. */
  cancelEnrolment(): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const pending = s.meta.enrolment;
      if (!pending) return;
      await this.deps.api.deleteEnrolment(pending.id).catch(() => undefined);
      s.meta.enrolment = undefined;
      await this.save(s);
    });
  }

  /** The requests of the person's new devices that wait for an answer, each with the short code it should be answered with. */
  waitingEnrolments(): Promise<{ id: string; deviceId: string; code: string; expiresAt: string }[]> {
    return this.txn("shared", async (s) => {
      await this.identity(s);
      const out = [];
      for (const p of await this.deps.api.pendingEnrolments()) {
        const request = fromB64u(p.request);
        try {
          out.push({ id: p.id, deviceId: decodeRequest(request).deviceId, code: await requestCode(request), expiresAt: p.expiresAt });
        } catch {
          // A request that is not one is not shown.
        }
      }
      return out;
    });
  }

  /**
   * The person typed a short code on this device (one that holds the identity): the request whose own code it is gets a certificate,
   * the signed device list gains the new device, and the identity seed and the certificate go to it sealed to its ephemeral key.
   * A server that changed anything in a request made its code differ, so nothing matches and nothing is approved. A request more
   * than ten minutes old by this device's clock is refused (`EnrolmentExpiredError`), whatever the server says of it.
   */
  approveEnrolment(typedCode: string): Promise<{ deviceId: string }> {
    return this.txn("exclusive", async (s) => {
      const identity = await this.identity(s);
      const userId = this.userId(s);
      await this.ownKeys(s);
      const want = normalizeCode(typedCode);
      let target: { id: string; bytes: Uint8Array } | null = null;
      for (const p of await this.deps.api.pendingEnrolments()) {
        const bytes = fromB64u(p.request);
        if ((await requestCode(bytes)) === want) target = { id: p.id, bytes };
      }
      if (!target) throw new EnrolmentError("No waiting device has that code");
      const request = decodeRequest(target.bytes);
      requireFresh(request, this.deps.now?.() ?? Date.now());
      const certificate = await issueCertificate(identity, { userId, deviceId: request.deviceId, deviceKey: request.deviceKey, issuedAt: this.deps.now?.() ?? Date.now() });
      await this.publishList(s, identity, (current) => [...current.filter((d) => d.deviceId !== request.deviceId), { deviceId: request.deviceId, deviceKey: request.deviceKey }]);
      await this.deps.api.approveEnrolment(target.id, toB64u(await sealAnswer(target.bytes, identity.seed, certificate)));
      return { deviceId: request.deviceId };
    });
  }

  /**
   * The person's devices that anyone would still take: those the signed list names (other people's devices accept them) and those
   * the server still holds as live (it takes their requests). One that is in only the one of the two is half removed, and is
   * answered so that it can be removed. This device comes first.
   */
  devices(): Promise<OwnDevice[]> {
    return this.txn("exclusive", async (s) => {
      await this.identity(s);
      const listed = (await this.ownKeys(s)).devices.map((d) => d.deviceId);
      const rows = (await this.deps.api.account()).devices;
      const added = new Map(rows.map((d) => [d.deviceId, d.createdAt]));
      const ids = new Set([...listed, ...rows.filter((d) => !d.revokedAt).map((d) => d.deviceId)]);
      return [...ids]
        .map((deviceId) => ({ deviceId, addedAt: added.get(deviceId) ?? null, current: deviceId === s.meta.deviceId }))
        .sort((a, b) => Number(b.current) - Number(a.current) || (a.addedAt ?? "").localeCompare(b.addedAt ?? ""));
    });
  }

  /**
   * Takes one of the person's other devices out of their signed list, revokes it at the server and takes its key out of the groups
   * this device is in, so what is sent there from now on is not for it. `pending` counts the groups where that last step failed:
   * they keep the key until another device commits the removal: in a server's group an owner's or a moderator's, which the server
   * tells.
   */
  async revokeDevice(deviceId: string): Promise<{ pending: number }> {
    await this.txn("exclusive", async (s) => {
      if (deviceId === s.meta.deviceId) throw new Error("A device cannot revoke itself: it is the caller's own device");
      const identity = await this.identity(s);
      await this.ownKeys(s);
      await this.publishList(s, identity, (current) => current.filter((d) => d.deviceId !== deviceId));
      try {
        await this.deps.api.revokeDevice(deviceId);
      } catch (error) {
        // The server had revoked it already
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      }
    });
    let pending = 0;
    for (const group of await this.groups()) {
      if (group.removed) continue;
      // Every group is asked, not only those whose tree shows the device here: this device's tree may be behind
      await this.removeDevices(group.groupId, [deviceId]).catch(() => (pending += 1));
    }
    return { pending };
  }

  // ---- recovery: a new key, a passkey ----

  /**
   * A new recovery key for the identity this device holds (the old one stops working: the server replaces the blob and drops the
   * passkey wraps of the old key). Like the first, it is returned to be shown and is stored only with the acknowledgement.
   */
  rotateRecoveryKey(options: { acknowledged: boolean }): Promise<{ recoveryKey: string }> {
    if (options?.acknowledged !== true) return Promise.reject(new RecoveryAcknowledgementRequired());
    return this.txn("exclusive", async (s) => {
      const identity = await this.identity(s);
      const key = await newRecoveryKey();
      await this.deps.api.storeRecovery(toB64u(await sealSecretStorage(key.secret, this.userId(s), { identitySeed: identity.seed })), toB64u(await recoveryProof(key.secret)));
      return { recoveryKey: key.text };
    });
  }

  /**
   * Lets a passkey of TheCord's own unlock the recovery: the recovery key (typed again, and checked against what the server holds
   * by opening the blob with it) is wrapped under the passkey's PRF output, which the page got from the browser.
   */
  addPasskeyUnlock(passkey: { passkeyId: string; credentialId: string; prfOutput: Uint8Array }, recoveryKey: string): Promise<void> {
    return this.txn("shared", async (s) => {
      const userId = this.userId(s);
      const identity = await this.identity(s);
      const secret = await parseRecoveryKey(recoveryKey);
      const released = await this.deps.api.releaseRecovery(toB64u(await recoveryProof(secret)));
      const opened = await openSecretStorage(secret, userId, fromB64u(released.blob));
      if (!equalBytes(opened.identitySeed, identity.seed)) throw new RestoreMismatchError();
      const { wrap, proof } = await wrapForPasskey(passkey.prfOutput, userId, passkey.credentialId, secret);
      await this.deps.api.putPasskeyWrap(passkey.passkeyId, toB64u(wrap), toB64u(proof));
    });
  }

  // ---- contacts: safety numbers and changed keys ----

  /**
   * What this device knows of a person's identity: whether it is the key first seen, the safety number and its QR text. A person
   * seen for the first time is pinned (trust on first use). When the key is not the one pinned, `status` is "changed": nothing is
   * added to a group for them, and the screen shows the warning with both safety numbers, until `acceptKeyChange`.
   */
  contact(userId: string): Promise<ContactStatus> {
    return this.txn("exclusive", async (s) => {
      const mineId = this.userId(s);
      const mine = await this.identity(s);
      const keys = await this.personKeys(s, userId);
      if (!keys) throw new SetupRequiredError("That person has no identity yet");
      const theirKey = fromB64u(keys.identityKey);
      let pin = s.meta.pins[userId];
      let status: ContactStatus["status"];
      if (!pin) {
        pin = s.meta.pins[userId] = { identityKey: keys.identityKey, verified: false, firstSeen: this.deps.now?.() ?? Date.now() };
        await this.save(s);
        status = "new";
      } else status = pin.identityKey === keys.identityKey ? "unchanged" : "changed";
      const me = { userId: mineId, identityKey: mine.publicKey };
      const them = { userId, identityKey: theirKey };
      return {
        userId,
        status,
        verified: pin.verified && status !== "changed",
        deferred: pin.deferred === true && status !== "changed",
        safetyNumber: await safetyNumber(me, them),
        qr: safetyQrPayload(me, them),
        ...(status === "changed" ? { previousSafetyNumber: await safetyNumber(me, { userId, identityKey: fromB64u(pin.identityKey) }) } : {}),
        devices: keys.devices.map((d) => d.deviceId),
      };
    });
  }

  /** The person compared safety numbers (or a scanned code matched, `scanMatches`): the pinned key is marked as verified. */
  markVerified(userId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const pin = s.meta.pins[userId];
      const keys = await this.personKeys(s, userId);
      if (!pin || !keys || pin.identityKey !== keys.identityKey) throw new KeyChangedError(userId);
      pin.verified = true;
      await this.save(s);
    });
  }

  /** The person was asked to compare safety numbers and chose to do it later: the page does not ask again for this key. */
  deferVerification(userId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const pin = s.meta.pins[userId];
      const keys = await this.personKeys(s, userId);
      if (!pin || !keys || pin.identityKey !== keys.identityKey) throw new KeyChangedError(userId);
      pin.deferred = true;
      await this.save(s);
    });
  }

  /** The person accepts the key a contact now has: it is pinned in place of the old one, unverified until safety numbers are compared again. */
  acceptKeyChange(userId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const keys = await this.personKeys(s, userId);
      if (!keys) throw new SetupRequiredError("That person has no identity yet");
      s.meta.pins[userId] = { identityKey: keys.identityKey, verified: false, firstSeen: this.deps.now?.() ?? Date.now() };
      // What was checked under the old key is checked again under the new one.
      for (const [id, v] of Object.entries(s.meta.verified)) if (v.userId === userId) delete s.meta.verified[id];
      await this.save(s);
    });
  }

  /** Whether a scanned QR text is the safety number of this person and the contact. */
  async scanMatches(userId: string, scanned: string): Promise<boolean> {
    const c = await this.contact(userId);
    return scanned === c.qr;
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
      const held = s.meta.groups[w.groupId];
      // The server welcomes only a device it does not list: one it still holds was taken out and let in again, whether or not
      // it has heard of the removal yet (then the welcome is for a later epoch than the one it is in)
      const again = !!held && (held.removed || w.epoch > Number(s.mls.epoch(utf8(w.groupId))));
      if (!held || again) {
        try {
          const id = text(s.mls.join(fromB64u(w.welcome), again ? utf8(w.groupId) : undefined));
          if (id !== w.groupId) throw new Error("The welcome is for another group");
          // What waited to go out from before the removal does not go out now
          if (again) s.meta.outbox = s.meta.outbox.filter((o) => o.groupId !== id);
          // The server and the channel the group belongs to are the server's to say (best effort: a failure leaves them unknown, as before)
          const state = await api.group(id).catch(() => null);
          s.meta.groups[id] = { serverId: state?.serverId ?? null, channelId: state?.channelId ?? null, cursor: 0, joinedEpoch: Number(s.mls.epoch(utf8(id))), removed: false };
          if (state) this.remember(s.meta.groups[id], state);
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

  /**
   * Makes a group with this device alone in it (epoch 0). The id of a server's group is chosen and written down here before the
   * server is asked, so a page that closed half way finishes the same group when it asks again. `replaces` is a standing group
   * the server marked unfinished and this device does not hold: the server puts the new one in its place (or refuses).
   */
  createGroup(serverId?: string | null, channelId?: string | null, replaces?: string): Promise<{ groupId: string; epoch: number }> {
    return this.txn("exclusive", async (s) => {
      // Another tab finished it while this one was on its way
      if (replaces && s.meta.groups[replaces] && !s.meta.groups[replaces].removed) return { groupId: replaces, epoch: Number(s.mls.epoch(utf8(replaces))) };
      const slot = serverId ? `${serverId}/${channelId ?? ""}` : null;
      let chosen: { groupId: string; replaces?: string } | undefined;
      if (slot) {
        chosen = { groupId: s.meta.creating?.[slot] ?? this.uuid(), replaces };
        s.meta.creating = { ...s.meta.creating, [slot]: chosen.groupId };
        await this.save(s);
      }
      let made;
      try {
        made = await this.deps.api.createGroup(s.meta.deviceId, serverId, channelId, chosen);
      } catch (error) {
        // Refused: the next try starts afresh. After anything else the server may have made the group, and the id is kept
        if (slot && error instanceof ApiError && error.status < 500) {
          delete s.meta.creating?.[slot];
          await this.save(s);
        }
        throw error;
      }
      s.mls.create_group(utf8(made.groupId));
      s.meta.groups[made.groupId] = { serverId: made.serverId, channelId: channelId ?? null, cursor: 0, joinedEpoch: 0, removed: false };
      if (slot) delete s.meta.creating?.[slot];
      await this.save(s);
      // Tells the server the group is stored; if this is lost, the next catch-up says it again
      if (slot) await this.reportCursor(s, made.groupId);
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
      unverified: gm.unverified ?? [],
      cursor: gm.cursor,
      channelId: gm.channelId ?? null,
      updatePending: gm.updatePending ?? false,
      removalEpoch: gm.removalEpoch ?? 0,
    }));
  }

  /** Applies a commit to the group's tree (`apply`) and notes the epoch when it took a device out. */
  private applyCommit<T>(s: Session, groupId: string, apply: () => T): T {
    const gid = utf8(groupId);
    const members = () => readFrames(s.mls.members(gid)).map(text);
    const before = members();
    const out = apply();
    // A commit that removed this device leaves it no tree to read
    let after: Set<string>;
    try {
      after = new Set(members());
    } catch {
      return out;
    }
    if (before.some((id) => !after.has(id))) this.group(s, groupId).removalEpoch = Number(s.mls.epoch(gid));
    return out;
  }

  /** Asks to be added to a group of a server this person is in; an owner's or a moderator's device admits it with `admitPending`. */
  requestJoin(groupId: string): Promise<void> {
    return this.txn("shared", async (s) => this.deps.api.requestJoin(groupId, s.meta.deviceId));
  }

  /**
   * After an owner or a moderator approved this person's request to join a server: asks this device into the groups the server
   * names for it (the group of the whole server and the group of each private channel the person is listed on), the ones it is not
   * in yet. Answers the groups asked. An admin's device admits it with `admitPending`; until then it reads nothing.
   */
  requestJoinServer(serverId: string): Promise<string[]> {
    return this.txn("shared", async (s) => {
      const { api } = this.deps;
      const asked: string[] = [];
      for (const g of await api.serverGroups(serverId)) {
        if (s.meta.groups[g.groupId] && !s.meta.groups[g.groupId].removed) continue;
        await api.requestJoin(g.groupId, s.meta.deviceId);
        asked.push(g.groupId);
      }
      return asked;
    });
  }

  /** Adds the devices of one person to a group (all their live devices, or the ones named). */
  addDevices(groupId: string, userId: string, deviceIds?: string[]): Promise<{ epoch: number; added: string[]; missing: string[] }> {
    // (A person whose key changed since it was first seen is refused with KeyChangedError until acceptKeyChange; a device that no
    // signed list stands behind, or whose certificate does not check, is refused before a key package is claimed for it.)
    return this.txn("exclusive", (s) => this.addDevicesLocked(s, groupId, userId, deviceIds));
  }

  private async addDevicesLocked(s: Session, groupId: string, userId: string, deviceIds?: string[]) {
    const gm = this.group(s, groupId);
    await this.pull(s, groupId);
    this.alive(gm);
    const { api } = this.deps;
    let added: string[] = [];
    let missing: string[] = [];
    let most = Number.MAX_SAFE_INTEGER;
    let tried = 0;
    const keys = await this.contactKeys(s, userId);
    const build = async () => {
      added = [];
      missing = [];
      const inGroup = new Set((await api.group(groupId)).devices.map((d) => d.deviceId));
      const certificates = await this.certifiedDevices(userId, keys, await api.userDevices(userId));
      if (deviceIds) {
        const refused = deviceIds.filter((id) => !certificates.has(id));
        if (refused.length > 0) throw new DeviceNotCertifiedError(`The signed device list of the person does not name ${refused.length === 1 ? "a device" : "devices"} the server offered`);
      }
      const wanted = (deviceIds ?? [...certificates.keys()]).filter((id) => !inGroup.has(id)).slice(0, most);
      tried = wanted.length;
      if (wanted.length === 0) return null;
      const claimed = await api.claim(userId, wanted);
      missing = claimed.missing;
      if (claimed.devices.length === 0) return null;
      for (const d of claimed.devices) {
        this.checkKeyPackage(s, d.deviceId, fromB64u(d.keyPackage), certificates.get(d.deviceId));
        s.meta.verified[d.deviceId] = { userId, deviceKey: toB64u(certificates.get(d.deviceId)!.deviceKey) };
      }
      const [commit, welcome] = readFrames(s.mls.add_members(utf8(groupId), putFrames(claimed.devices.map((d) => fromB64u(d.keyPackage)))));
      added = claimed.devices.map((d) => d.deviceId);
      // One welcome serves every device the commit adds (RFC 9420): it is sent once, with the devices it is for
      return { commit, welcome: toB64u(welcome), adds: claimed.devices.map((d) => ({ deviceId: d.deviceId })), removes: [] as string[] };
    };
    let epoch: number;
    try {
      epoch = await this.commitLoop(s, groupId, build);
    } catch (error) {
      // A person with no device in a group that is nearly full gets one in; the further ones are what the seats are kept from
      if (!isGroupFull(error) || tried < 2) throw error;
      most = 1;
      epoch = await this.commitLoop(s, groupId, build);
    }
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
        // A revoked device has no row at the server any more: it leaves the tree by the commit and is in no list to leave
        const roster = new Set((await this.deps.api.group(groupId)).devices.map((d) => d.deviceId));
        const [commit] = readFrames(s.mls.remove_members(utf8(groupId), putFrames(going.map(utf8))));
        return { commit, adds: [], removes: going.filter((id) => roster.has(id)) };
      });
      return { epoch };
    });
  }

  /**
   * Makes the commit that takes out of the group every device whose person no longer qualifies: the server lists them as
   * `pendingRemovals` (kicked, banned, left, taken off the channel's list, no longer a member), and a device that is in the tree
   * and in no row of the server's (its account or device went) is owed the same. The server accepts it from any device of the
   * group, since it has cut these people off already. Afterwards the group is in a new epoch whose secrets the removed devices
   * never receive. Answers the devices taken out.
   */
  applyRemovals(groupId: string): Promise<{ epoch: number; removed: string[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      const out = await this.removeOwed(s, groupId);
      gm.updatePending = false;
      await this.save(s);
      return out;
    });
  }

  /** The devices of the group's tree that are owed a removal: the server's list, and the leaves that no row of the server's names. */
  private async owedRemovals(s: Session, groupId: string): Promise<{ owed: string[]; pending: string[] }> {
    const state = await this.deps.api.group(groupId);
    this.remember(this.group(s, groupId), state);
    const roster = new Set(state.devices.map((d) => d.deviceId));
    const pending = (state.pendingRemovals ?? []).map((r) => r.deviceId).filter((id) => id !== s.meta.deviceId);
    const owed = new Set(pending);
    for (const id of readFrames(s.mls.members(utf8(groupId))).map(text)) if (!roster.has(id)) owed.add(id);
    owed.delete(s.meta.deviceId);
    return { owed: [...owed], pending };
  }

  /**
   * Commits what is owed, as far as this device may. In a server's group a member's commit has to name a device the server
   * lists, so leaves it has no row for (a revoked device, a deleted account) wait for an admin's unless they go along with one.
   */
  private async removeOwed(s: Session, groupId: string): Promise<{ epoch: number; removed: string[] }> {
    const removed: string[] = [];
    const gid = utf8(groupId);
    let epoch = Number(s.mls.epoch(gid));
    for (let round = 0; round < 20; round++) {
      let took: string[] = [];
      epoch = await this.commitLoop(s, groupId, async () => {
        took = [];
        const state = await this.deps.api.group(groupId);
        const roster = new Set(state.devices.map((d) => d.deviceId));
        const { owed } = await this.owedRemovals(s, groupId);
        const inTree = new Set(readFrames(s.mls.members(gid)).map(text));
        const going = owed.filter((id) => inTree.has(id)).slice(0, 100);
        // A leaf no row of the server's names is out of the tree by the commit and in no list of the server's to leave
        const removes = going.filter((id) => roster.has(id));
        const mayNot = !!this.group(s, groupId).serverId && !(state.admins ?? []).includes(this.userId(s)) && removes.length === 0;
        if (going.length === 0 || mayNot) return null;
        took = going;
        const [commit] = readFrames(s.mls.remove_members(gid, putFrames(going.map(utf8))));
        return { commit, adds: [], removes };
      });
      if (took.length === 0) break;
      removed.push(...took);
    }
    return { epoch, removed };
  }

  /**
   * Brings a private channel's group in line with the list of the people listed on it: adds the devices of the listed people who
   * are not in it, then takes out the devices that are owed a removal (taken off the list, or no longer in the server). One
   * admin's device runs this after the owner or a moderator changed the list (`PATCH` on the channel) or on `e2ee.removal`.
   */
  syncChannel(groupId: string, listedUserIds: string[]): Promise<{ epoch: number; added: string[]; removed: string[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      const added: string[] = [];
      const have = new Set((await this.deps.api.group(groupId)).devices.map((d) => d.userId));
      for (const userId of listedUserIds) {
        if (have.has(userId)) continue;
        added.push(...(await this.addDevicesLocked(s, groupId, userId)).added);
      }
      const out = await this.removeOwed(s, groupId);
      gm.updatePending = false;
      await this.save(s);
      return { epoch: out.epoch, added, removed: out.removed };
    });
  }

  /**
   * Before a message leaves for a group, or after a sync: a removal that is owed is made at once, by whichever device of the
   * group is here, so a departure holds nobody up until an admin comes by. Answers true when the group would not take the commit
   * and the server still lists someone it has cut off: the group's sends then wait ("update pending") and the next one tries again.
   */
  private async settleRemovals(s: Session, groupId: string): Promise<boolean> {
    await this.settleOwed(s, groupId);
    return this.group(s, groupId).updatePending ?? false;
  }

  /**
   * The work of `settleRemovals`. Answers the devices whose removal is still owed: the ones the server lists (`listed`), which any
   * device of the group may take out, and the leaves it has no row for (`gone`), which wait for an admin's.
   */
  private async settleOwed(s: Session, groupId: string): Promise<{ listed: string[]; gone: string[] }> {
    const gm = this.group(s, groupId);
    if (!gm.serverId) return { listed: [], gone: [] };
    const { owed, pending } = await this.owedRemovals(s, groupId);
    let left = owed;
    if (owed.length > 0) {
      try {
        const { removed } = await this.removeOwed(s, groupId);
        left = owed.filter((id) => !removed.includes(id));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
      }
    }
    // A leaf left by a deleted account or a revoked device, which the server no longer lists, does not hold a send, unless this
    // device never looked at it: the check of every leaf would refuse the message, so it waits for an admin's commit instead
    gm.updatePending = left.some((id) => pending.includes(id) || !s.meta.verified[id]);
    return { listed: left.filter((id) => pending.includes(id)), gone: left.filter((id) => !pending.includes(id)) };
  }

  /**
   * Of leaves the server has no row for and this device never checked, the ones some person's signed key log named once: revoked
   * since, and not a device the server hides. A log of one entry has let go of nothing and is not read again.
   */
  private async revokedSince(s: Session, groupId: string, deviceIds: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    const people = new Set([...Object.values(this.group(s, groupId).seen?.devices ?? {}), ...Object.keys(s.meta.logs)]);
    for (const userId of people) {
      if (deviceIds.every((id) => found.has(id))) break;
      try {
        const keys = await this.personKeys(s, userId);
        if (!keys || keys.version < 2) continue;
        const rows = (await this.logRows(userId)).filter((row) => row.seq <= keys.seq);
        if ((await foldKeyLog(userId, rows)).head !== keys.head) continue;
        for (const row of rows) for (const d of (await parseLogEntry(fromB64u(row.entry))).devices) if (deviceIds.includes(d.deviceId)) found.add(d.deviceId);
      } catch (error) {
        // A log that does not check, or that is given no more, says nothing
        if (!(error instanceof IdentityError || (error instanceof ApiError && error.status === 404))) throw error;
      }
    }
    return found;
  }

  /**
   * The key of a voice room (`channelId`) in the epoch the group of its whole server is in now, and the devices that may be heard
   * with it. Catches up first and makes a removal that is owed. `blocked` says this device must not send: somebody the server has
   * cut off is still in the tree, whom any device may take out, or a device that nothing certifies, with the people the server says such
   * devices are of (`unvouched`), since a member can bring that about by leaving a device out of their signed list. The leaf of a revoked device or
   * a deleted account waits for an admin's commit, so it does not block (`lingering`): it is not heard, and could still listen if
   * the media server let it. What this takes in of the chat stays for `receive`.
   */
  voiceKey(groupId: string, channelId: string): Promise<VoiceEpochKey> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      if (!gm.serverId) {
        // Not known when the device joined (`joinWelcomes`), and without it nothing below would look for a removal
        const state = await this.deps.api.group(groupId);
        gm.serverId = state.serverId;
        gm.channelId = state.channelId ?? null;
      }
      if (!gm.serverId || gm.channelId) throw new Error("A call takes its keys from the group of a whole server");
      await this.pull(s, groupId);
      this.alive(gm);
      const { listed, gone } = await this.settleOwed(s, groupId);
      const gid = utf8(groupId);
      const others = readFrames(s.mls.members(gid)).map(text).filter((id) => id !== s.meta.deviceId);
      const owes = others.some((id) => listed.includes(id));
      gm.unverified = await this.unverifiedMembers(s, groupId).catch((error) => {
        // The key log of a person who has left is not given to this one, and the key is blocked by their leaf already
        if (!owes) throw error;
        return gm.unverified ?? [];
      });
      const unknown = gone.filter((id) => !s.meta.verified[id]);
      const revoked = unknown.length > 0 ? await this.revokedSince(s, groupId, unknown) : new Set<string>();
      await this.save(s);

      const devices: VoiceDevice[] = [{ userId: this.userId(s), deviceId: s.meta.deviceId }];
      for (const deviceId of others) {
        const known = s.meta.verified[deviceId];
        if (known && !listed.includes(deviceId) && !gone.includes(deviceId)) devices.push({ userId: known.userId, deviceId });
      }
      const uncertified = gm.unverified.filter((id) => !revoked.has(id));
      const blocked: VoiceBlocked | null = owes ? "owed_removal" : uncertified.length > 0 ? "uncertified_device" : null;
      // Whose it is is the server's word: nothing signed names the device
      const unvouched = blocked === "uncertified_device" ? [...new Set(uncertified.map((id) => gm.seen?.devices[id]).filter((id) => id !== undefined))] : null;
      const lingering = others.some((id) => gone.includes(id) && (revoked.has(id) || !!s.meta.verified[id]));
      return { groupId, epoch: Number(s.mls.epoch(gid)), key: await exportVoiceKey(s.mls, groupId, channelId), devices, ...(blocked && { blocked }), ...(unvouched && { unvouched }), ...(lingering && { lingering }) };
    });
  }

  /** Renews this device's keys in the group with a commit of its own. In a server's group only an owner's or a moderator's is taken. */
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

  /**
   * Adds the devices that asked to join: what an owner's or a moderator's device does (with no admin in the group, a member's
   * adds their own; any other adds none). What is owed a removal leaves first, so its seats are free. A person who cannot be
   * added (no seat, a changed key, a device their signed list does not name) is passed over, not the ones after them.
   */
  admitPending(groupId: string): Promise<{ added: string[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      const me = this.userId(s);
      const admins = (await this.deps.api.group(groupId)).admins ?? [];
      const admin = admins.includes(me);
      const byUser = new Map<string, string[]>();
      if (admin || admins.length === 0) {
        for (const w of await this.deps.api.pendingJoins(groupId)) {
          if (admin || w.userId === me) byUser.set(w.userId, [...(byUser.get(w.userId) ?? []), w.deviceId]);
        }
      }
      const added: string[] = [];
      if (byUser.size === 0) return { added };
      await this.pull(s, groupId);
      this.alive(gm);
      await this.removeOwed(s, groupId);
      for (const [userId, ids] of byUser) {
        try {
          added.push(...(await this.addDevicesLocked(s, groupId, userId, ids)).added);
        } catch (error) {
          const passOver =
            error instanceof KeyChangedError ||
            error instanceof DeviceNotCertifiedError ||
            error instanceof IdentityError ||
            error instanceof SetupRequiredError ||
            (error instanceof ApiError && (error.status === 404 || error.status === 409));
          if (!passOver) throw error;
        }
      }
      return { added };
    });
  }

  /**
   * A key package the server handed out is for the device it says only if its credential names that device and carries the
   * signing key in the device's certificate (which was checked against the person's identity key). The server cannot be trusted to
   * have given the right one.
   */
  private checkKeyPackage(s: Session, deviceId: string, keyPackage: Uint8Array, certificate: DeviceCertificate | undefined) {
    const [identity, signatureKey] = readFrames(s.mls.inspect_key_package(keyPackage));
    if (text(identity) !== deviceId) throw new Error("A key package is for another device than the server said");
    if (!certificate) throw new DeviceNotCertifiedError("A device has no certificate");
    if (certificate.deviceId !== deviceId || !equalBytes(certificate.deviceKey, signatureKey)) throw new DeviceNotCertifiedError("A key package does not match the device's certificate");
  }

  /**
   * The devices in a group that no signed device list stands behind: each device in the group's tree is looked up with its person
   * (the server says whose it is, and the signed list and the certificate decide whether it is), and a device found good is not
   * looked at again. The wasm module gives a leaf's key only for what a commit changes, so this check of the whole tree is that a
   * device is certified; its key is checked by whoever adds it (against the certificate) and by who takes that commit in
   * (against the signed list, `applyChange`).
   */
  private async unverifiedMembers(s: Session, groupId: string): Promise<string[]> {
    const members = readFrames(s.mls.members(utf8(groupId))).map(text);
    const unknown = members.filter((id) => id !== s.meta.deviceId && !s.meta.verified[id]);
    if (unknown.length === 0) return [];
    const { api } = this.deps;
    const owners = new Map((await api.group(groupId)).devices.map((d) => [d.deviceId, d.userId]));
    const byUser = new Map<string | undefined, string[]>();
    for (const id of unknown) byUser.set(owners.get(id), [...(byUser.get(owners.get(id)) ?? []), id]);
    const bad: string[] = [];
    for (const [userId, ids] of byUser) {
      if (!userId) {
        bad.push(...ids);
        continue;
      }
      try {
        const keys = await this.contactKeys(s, userId);
        const certs = await this.certifiedDevices(userId, keys, await api.userDevices(userId));
        for (const id of ids) {
          const cert = certs.get(id);
          if (cert) s.meta.verified[id] = { userId, deviceKey: toB64u(cert.deviceKey) };
          else bad.push(id);
        }
      } catch (error) {
        if (!(error instanceof IdentityError || error instanceof DeviceNotCertifiedError || error instanceof KeyChangedError || error instanceof IdentityReplacedError || error instanceof SetupRequiredError)) throw error;
        bad.push(...ids);
      }
    }
    await this.save(s);
    return bad;
  }

  /**
   * The devices in a group of named people that are nobody's of theirs. A signed list can stand behind a device and the device still be
   * a third person's, whom the server put there: the two people of a conversation, or a person alone, are who this device says they are.
   */
  private async strangers(s: Session, groupId: string, people: string[]): Promise<string[]> {
    const bad = await this.unverifiedMembers(s, groupId);
    const theirs = (id: string) => id === s.meta.deviceId || people.includes(s.meta.verified[id]?.userId ?? "");
    return [...new Set([...bad, ...readFrames(s.mls.members(utf8(groupId))).map(text).filter((id) => !theirs(id))])];
  }

  private remember(gm: GroupMeta, state: GroupState) {
    gm.seen = { admins: state.admins ?? [], devices: Object.fromEntries(state.devices.map((d) => [d.deviceId, d.userId])) };
  }

  /**
   * Reads a commit of the group, and applies it if the device that made it may make it (changes.ts); otherwise the group stays as
   * it was and `RefusedChangeError` is thrown. Answers the module's kind. `view` gives the group as the server has it after the
   * commit was stored; a commit that only renews keys needs no look at it.
   */
  private async applyChange(s: Session, groupId: string, epoch: number, commit: string, view: () => Promise<GroupState>): Promise<number> {
    const gid = utf8(groupId);
    let out: Uint8Array;
    try {
      out = s.mls.process(gid, fromB64u(commit));
    } catch {
      throw new RefusedChangeError(groupId, "it cannot be read");
    }
    const kind = out[0];
    if (kind !== KIND.commit && kind !== KIND.removed) throw new RefusedChangeError(groupId, "it is not a change to the group");
    try {
      const change = readChange(out.subarray(1));
      if (change.added.length > 0 || change.removed.length > 0) {
        const state = await view();
        const rows = new Map(state.devices.map((d) => [d.deviceId, d.userId]));
        const seen = this.group(s, groupId).seen;
        const why = await refusalOf(change, {
          epoch,
          state,
          me: s.meta.userId,
          tree: readFrames(s.mls.members(gid)).map(text),
          seenAdmins: seen?.admins ?? [],
          ownerOf: (id) => rows.get(id) ?? seen?.devices[id] ?? s.meta.verified[id]?.userId,
          listing: (userId, leaf) => this.listing(s, userId, leaf),
        });
        if (why) throw new RefusedChangeError(groupId, why);
      }
      this.applyCommit(s, groupId, () => s.mls.merge_staged());
      return kind;
    } finally {
      s.mls.discard_staged();
    }
  }

  /**
   * Whether a person's signed key log names this device with this key. A log that does not check names nothing; one the server
   * does not give (the person shares no server with this one any more) says nothing either way.
   */
  private async listing(s: Session, userId: string, leaf: Leaf): Promise<Listing> {
    try {
      const keys = await this.personKeys(s, userId);
      if (!keys) return "never";
      if (keys.devices.some((d) => d.deviceId === leaf.deviceId && d.deviceKey === leaf.key)) return "now";
      // Revoked since: an earlier list of the same log, which has to end where this device has checked it to
      const rows = await this.logRows(userId);
      const whole = await foldKeyLog(userId, rows.filter((r) => r.seq <= keys.seq));
      if (whole.head !== keys.head) throw new IdentityError("log_fork", "The key log does not continue from where it was last seen");
      for (const row of rows) {
        if (row.seq > keys.seq) break;
        const entry = await parseLogEntry(fromB64u(row.entry));
        if (entry.devices.some((d) => d.deviceId === leaf.deviceId && toB64u(d.deviceKey) === leaf.key)) return "before";
      }
      return "never";
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return "unreadable";
      if (error instanceof IdentityError) return "never";
      throw error;
    }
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
    build: () => Promise<{ commit: Uint8Array; welcome?: string; adds: { deviceId: string }[]; removes: string[] } | null>,
  ): Promise<number> {
    const gm = this.group(s, groupId);
    const gid = utf8(groupId);
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const made = await build();
      if (!made) return Number(s.mls.epoch(gid));
      const body: CommitBody = {
        deviceId: s.meta.deviceId,
        epoch: Number(s.mls.epoch(gid)),
        commit: toB64u(made.commit),
        ...(made.welcome !== undefined ? { welcome: made.welcome } : {}),
        adds: made.adds,
        removes: made.removes,
      };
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
        this.applyCommit(s, groupId, () => s.mls.merge_pending(gid));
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
      try {
        mine = (await this.deps.api.postCommit(groupId, pending)).ok;
      } catch (error) {
        if (!isGroupClosed(error)) throw error;
        mine = false;
      }
    }
    if (mine) this.applyCommit(s, groupId, () => s.mls.merge_pending(gid));
    else s.mls.discard_pending(gid);
    gm.pending = undefined;
    await this.save(s);
  }

  /** Opens one message of the group in the device's epoch, into the inbox; a commit's epoch is taken before this. */
  private take(s: Session, m: { groupId: string; seq: number; epoch: number; ciphertext: string; createdAt?: string }): void {
    const { groupId, seq, epoch } = m;
    const at = serverTime(m.createdAt);
    try {
      const out = s.mls.process(utf8(groupId), fromB64u(m.ciphertext));
      if (out[0] === KIND.application) s.meta.inbox.push({ groupId, seq, epoch, at, data: toB64u(out.subarray(1)) });
      // A commit is taken from the group's commits only, where the server's rules and this device's are held to it
      if (out[0] === KIND.commit || out[0] === KIND.removed) {
        s.mls.discard_staged();
        throw new Error("A change to the group that came as a message was not applied");
      }
    } catch (error) {
      s.meta.inbox.push({ groupId, seq, epoch, data: null, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private inbox(s: Session, groupId: string): Received[] {
    return s.meta.inbox
      .filter((i) => i.groupId === groupId)
      .map((i) => ({ seq: i.seq, epoch: i.epoch, at: i.at, plaintext: i.data === null ? null : fromB64u(i.data), ...(i.error ? { error: i.error } : {}) }));
  }

  /**
   * Takes in the commits and messages of the group this device has not seen, in the order the group made them. A commit this
   * device refuses ends the reading there: what came before it is kept, and `RefusedChangeError` is thrown. With `closed`
   * (a group that was restarted), a commit that cannot be taken in ends the reading without failing it.
   */
  private async pull(s: Session, groupId: string, { closed = false }: { closed?: boolean } = {}): Promise<void> {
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
    let stuck = false;
    let refused: RefusedChangeError | null = null;
    let state: GroupState | null = null;

    // Applies the commits until the group is in `target` (or the group has no more commits).
    const advanceTo = async (target: number) => {
      while (!gm.removed && !stuck && Number(s.mls.epoch(gid)) < target) {
        const here = Number(s.mls.epoch(gid));
        let next = commits.find((c) => c.epoch === here);
        if (!next) {
          commits = (await api.commitsAfter(groupId, here, 100)).commits;
          next = commits.find((c) => c.epoch === here);
          if (!next) return;
        }
        try {
          const kind = await this.applyChange(s, groupId, here, next.commit, async () => {
            // Read again when it is older than the commit: it has to show what the server was told the commit does
            if (!state || state.epoch <= here) state = await api.group(groupId);
            return state;
          });
          if (kind === KIND.removed) gm.removed = true;
        } catch (error) {
          if (!closed && !(error instanceof RefusedChangeError)) throw error;
          if (!closed) refused = error as RefusedChangeError;
          stuck = true;
          return;
        }
      }
    };

    let now = 0;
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
          if (gm.removed || stuck) break;
          this.take(s, { groupId, ...m });
        }
        gm.cursor = m.seq;
      }
      await this.save(s);
      now = page.epoch;
      if (gm.removed || stuck || !page.hasMore) break;
    }
    // Commits that no message followed: asked for only when the group says it is past this device
    await advanceTo(now);
    if (state && !stuck) this.remember(gm, state);
    await this.save(s);
    await this.reportCursor(s, groupId);
    if (refused) throw refused;
  }

  /**
   * Tells the server how far this device has come, so it can delete what every device has passed. Only after the state that
   * holds it is saved, and only when it moved. A report that fails is no error here: the server keeps what it has, and the
   * next catch-up says it again.
   */
  private async reportCursor(s: Session, groupId: string): Promise<void> {
    const gm = this.group(s, groupId);
    if (gm.removed) return;
    const at = { seq: gm.cursor, epoch: Number(s.mls.epoch(utf8(groupId))) };
    if (gm.reported?.seq === at.seq && gm.reported.epoch === at.epoch) return;
    try {
      await this.deps.api.setCursor(groupId, { deviceId: s.meta.deviceId, ...at });
    } catch {
      return;
    }
    gm.reported = at;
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

  /**
   * Sends the messages waiting in the outbox of the group. A message the server's rules refuse is taken out, or it would stand in
   * front of everything after it; one the caller was told is waiting stays and goes on waiting. The refusal is thrown only for
   * `sending`, the message the caller is in the middle of. Answers when the server stored that one.
   */
  private async drain(s: Session, groupId: string, sending?: string): Promise<number | undefined> {
    let sentAt: number | undefined;
    const { api } = this.deps;
    const gm = this.group(s, groupId);
    const gid = utf8(groupId);
    for (const item of s.meta.outbox.filter((o) => o.groupId === groupId)) {
      for (let attempt = 0; ; attempt++) {
        if (attempt === TRIES) throw new Error("The group kept changing; try again");
        const strangers = item.people ? await this.strangers(s, groupId, item.people) : [];
        if (strangers.length > 0) {
          // What waits goes on waiting, as it was told
          if (item.clientId !== sending) break;
          s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
          await this.save(s);
          throw new UnverifiedDeviceError(strangers);
        }
        if (!item.ciphertext) {
          item.epoch = Number(s.mls.epoch(gid));
          item.ciphertext = toB64u(s.mls.encrypt(gid, fromB64u(item.plaintext)));
          await this.save(s);
        }
        let result;
        try {
          result = await api.postMessage(groupId, { deviceId: s.meta.deviceId, epoch: item.epoch as number, clientId: item.clientId, ciphertext: item.ciphertext, ...(item.notify?.length ? { notify: item.notify } : {}) });
        } catch (error) {
          // A closed group takes nothing, ever: what was not told to wait is the caller's failure, what waits is moved on (channels.ts)
          const refused = isGroupClosed(error) ? (error as ApiError) : postRefusal(error);
          if (!refused) throw error;
          if (!item.waiting) {
            s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
            await this.save(s);
          }
          if (item.clientId === sending) throw refused;
          break;
        }
        if (result.ok) {
          s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
          const at = serverTime(result.createdAt);
          if (item.clientId === sending) sentAt = at;
          if (item.waiting) s.meta.late.push({ groupId, clientId: item.clientId, seq: result.seq, at, plaintext: item.plaintext });
          else s.meta.sent[item.clientId] = result.seq;
          await this.save(s);
          break;
        }
        // The group moved on while this was made: catch up, then seal it again in the new epoch.
        item.ciphertext = undefined;
        await this.pull(s, groupId);
        this.alive(gm);
      }
    }
    return sentAt;
  }

  // ---- messages ----

  /** Seals a message for the group and sends it. Sending the same `clientId` again stores nothing new. */
  send(groupId: string, plaintext: Uint8Array, notify: string[] = [], people?: string[]): Promise<{ clientId: string; seq: number; at?: number; queued?: boolean }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      this.alive(gm);
      const clientId = this.uuid();
      const item: OutboxItem = { groupId, clientId, plaintext: toB64u(plaintext), ...(notify.length ? { notify } : {}), ...(people ? { people } : {}) };
      s.meta.outbox.push(item);
      await this.save(s);
      try {
        await this.pull(s, groupId);
      } catch (error) {
        // The caller is told it failed, so it does not wait to go out later
        if (error instanceof RefusedChangeError) {
          s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
          await this.save(s);
        }
        throw error;
      }
      // A removal that is owed is made first, or the message waits in the outbox. It goes before the check below, which asks
      // about every person in the tree and would be refused for one who has left
      if (await this.settleRemovals(s, groupId)) {
        item.waiting = true;
        await this.save(s);
        return { clientId, seq: 0, queued: true };
      }
      // Nothing is sent to a group that holds a device no signed device list stands behind.
      const bad = await this.unverifiedMembers(s, groupId);
      gm.unverified = bad;
      if (bad.length > 0) {
        s.meta.outbox = s.meta.outbox.filter((o) => o.clientId !== clientId);
        await this.save(s);
        throw new UnverifiedDeviceError(bad);
      }
      const at = await this.drain(s, groupId, clientId);
      const seq = s.meta.sent[clientId];
      delete s.meta.sent[clientId];
      await this.save(s);
      return { clientId, seq, at };
    });
  }

  /** Catches up with the group and answers every message not yet acknowledged, oldest first. */
  receive(groupId: string): Promise<Received[]> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      const waits = !gm.removed && (await this.settleRemovals(s, groupId));
      if (!gm.removed) gm.unverified = await this.unverifiedMembers(s, groupId).catch(() => gm.unverified ?? []);
      await this.save(s);
      // What is waiting in the outbox goes only to a group every device of which is certified and that owes no removal still to be made.
      if ((gm.unverified ?? []).length === 0 && !gm.removed && !waits) await this.drain(s, groupId);
      await this.save(s);
      return this.inbox(s, groupId);
    });
  }

  /**
   * Takes in a message the live stream carried, with no request to the server. It is taken when it is the very next one, in the
   * epoch this device is in, and nothing of this device's waits to go to the group; true also for one the device has already gone
   * through. False says the device has to catch up (`receive`). The server is told how far the device has come at its next
   * catch-up, which every reconnect of the stream makes.
   */
  deliver(message: Delivered): Promise<boolean> {
    return this.txn("exclusive", async (s) => {
      const gm = s.meta.groups[message.groupId];
      if (!gm || gm.removed || gm.pending || s.meta.outbox.some((o) => o.groupId === message.groupId)) return false;
      if (message.seq <= gm.cursor) return true;
      if (message.seq !== gm.cursor + 1 || message.epoch !== Number(s.mls.epoch(utf8(message.groupId)))) return false;
      this.take(s, message);
      gm.cursor = message.seq;
      await this.save(s);
      return true;
    });
  }

  /**
   * Reads what a restarted group still holds for this device, as far as its commits can be taken in, so it is on the device
   * before the new group is used. Sends nothing to the group.
   */
  readClosed(groupId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      if (s.meta.groups[groupId]) await this.pull(s, groupId, { closed: true });
    });
  }

  /** Drops messages that wait for a group, once they have gone another way (`waiting` lists them). */
  dropWaiting(groupId: string, clientIds: readonly string[]): Promise<void> {
    return this.txn("exclusive", async (s) => {
      s.meta.outbox = s.meta.outbox.filter((o) => !(o.groupId === groupId && clientIds.includes(o.clientId)));
      await this.save(s);
    });
  }

  /** The messages of the group this device holds and has not acknowledged. Asks the server nothing. */
  held(groupId: string): Promise<Received[]> {
    return this.txn("shared", async (s) => this.inbox(s, groupId));
  }

  /** What this device was told waits and has not been stored yet, oldest first. Asks the server nothing. */
  waiting(groupId: string): Promise<{ clientId: string; plaintext: Uint8Array }[]> {
    return this.txn("shared", async (s) => s.meta.outbox.filter((o) => o.groupId === groupId && o.waiting).map((o) => ({ clientId: o.clientId, plaintext: fromB64u(o.plaintext) })));
  }

  /** What waited and has been stored since, with the number the group gave it, until `ackLate`. */
  sentLate(groupId: string): Promise<{ clientId: string; seq: number; at?: number; plaintext: Uint8Array }[]> {
    return this.txn("shared", async (s) => s.meta.late.filter((l) => l.groupId === groupId).map((l) => ({ clientId: l.clientId, seq: l.seq, at: l.at, plaintext: fromB64u(l.plaintext) })));
  }

  /** The caller has these: they are dropped. */
  ackLate(groupId: string, clientIds: readonly string[]): Promise<void> {
    return this.txn("exclusive", async (s) => {
      s.meta.late = s.meta.late.filter((l) => !(l.groupId === groupId && clientIds.includes(l.clientId)));
      await this.save(s);
    });
  }

  /** A person's key log changed (`e2ee.keys.changed`), or, with no one named, changes may have been missed. */
  forgetKeys(userId?: string): Promise<void> {
    return this.txn("shared", async () => {
      if (userId) this.readKeys.delete(userId);
      else this.readKeys.clear();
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
