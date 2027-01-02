import { decide, mayEnter, saidBy, stillStands, type KnownPeople } from "./admission";
import { ApiError, isGroupClosed, isGroupFull, isStorageRefusal, type CommitBody, type E2eeApi, type GroupState, type StoredCommit } from "./api";
import { bare, equalBytes, fromB64u, parseKept, putFrames, readFrames, text, toB64u, utf8 } from "./bytes";
import { readChange, refusalOf, type Leaf, type Listing } from "./changes";
import { decodeRequest, encodeRequest, EnrolmentError, madeWith, newCode, newEphemeral, normalizeCode, openAnswer, REQUEST_NONCE_BYTES, requireFresh, sealAnswer } from "./enrol";
import {
  DeviceNotCertifiedError,
  KeyPackageRefusedError,
  IdentityReplacedError,
  KeyChangedError,
  NotApprovedError,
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
  shortIdentity,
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
import { ServerPeople } from "./people";
import { decodeBody, DM_DOMAIN, MAX_NAMED_DEVICES, openEnvelope, ProtocolError, signedBytes, type AdmittedPerson, type Body } from "./dm-protocol";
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
/** And in a direct conversation, once one of the two blocked the other or they share no server. */
const NO_MESSAGING = "You cannot message this person";

/** The exporter label of a group's mark (`E2eeEngine.mark`), and how many epochs of them a device keeps. */
const MARK_LABEL = "thecord-admit-v1";
const MARKS_KEPT = 64;
/** How far ahead the clock of another device of the same person may be, in milliseconds, for the time of a press on it to count. */
const CLOCKS_APART = 5 * 60_000;

/** A time the server gave, in milliseconds; undefined when it gave none. */
function serverTime(createdAt: string | undefined): number | undefined {
  const at = Date.parse(createdAt ?? "");
  return Number.isNaN(at) ? undefined : at;
}

/** The server's rules refusing a message (not a fault, and not the group having moved on), or null for any other failure. */
function postRefusal(error: unknown): PostRefusedError | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  const why = error.body.error;
  return why === "timed_out" || why === NO_POSTING || why === NO_MESSAGING ? new PostRefusedError(why) : null;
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
  /** The epoch that began with the latest commit that changed nobody: decisions from before it are void (`noteChange`). */
  clearedEpoch?: number;
  /** The owners and moderators and whose each device was, as this device last saw them: a commit read later is judged with them. */
  seen?: { admins: string[]; devices: Record<string, string> };
  /** Whose devices are that came in by a commit this device read, by their person's signed list. */
  owners?: Record<string, string>;
  /** The device joined this group by a welcome, on a version that keeps who was let in (`people`). */
  welcomed?: boolean;
  /** Who was let into this group, and who was found in it (admission.ts). Absent until the group is first looked at (`peopleOf`). */
  people?: KnownPeople;
  /**
   * The server and the channel an owner or a moderator signed for in this group (`placeOf`), the first word kept. `serverId` above is
   * the server's own word where the device was welcomed, and while no member has signed for it nobody is added.
   */
  named?: string;
  /** The server's id was learnt from the server on this version, after the device was in the group: it counts once `named` says it. */
  claimed?: boolean;
  /** This device made the group for no server, a conversation or its person's own devices: it never becomes a server's. */
  own?: boolean;
  /** In a group of no server that this device was welcomed into: who signed a message of a conversation in it, and with which key. */
  spoke?: Record<string, string>;
  /** The person whose conversation with this one the group is, once that is more than the server's word (`conversing`). */
  direct?: string;
  /** People this person removed, whose removal has not gone through in the group: nothing is sent in front of their devices. */
  removing?: string[];
  /**
   * Those of `removing` who were removed in a group this one took the place of. A commit that changes nobody tells nobody here of them, so
   * their removal ends only when their devices are taken out, or when this person lets them in again.
   */
  carried?: string[];
  /**
   * The server failed to give the rest of this group when it was last read for a removal in `removing` (`finishRemovals`). Whether another
   * device carried that out is not known: in the group that takes this one's place it holds back what is sent, and takes nobody out.
   */
  behind?: boolean;
  /** The people named in a word this device made for the group. It may have arrived although nothing here says so (`withdrawPerson`). */
  spokenOf?: string[];
  /** When the person at this device pressed for somebody in this group. Said with them, so their other devices know it from a word said again. */
  pressed?: Record<string, number>;
  /**
   * Devices of this person's own that they removed, in a group where this device may make that commit: nothing is sent in front of one
   * that is in the tree still. An id stays here, since the server could have an old list bring the device back.
   */
  dropped?: string[];
  /**
   * Whose a device in the tree is, by more than its person's own list and the server's word: this device added it for them, or somebody
   * it can account for named it in an `admit` message. A list can name somebody else's device, so only one that stands here keeps its
   * person let in (`stands`).
   */
  placed?: Record<string, string>;
  /** What tells this group from any other of the same id, by epoch (`mark`): the epoch an `admit` message was made in can be a past one. */
  marks?: Record<string, string>;
  /** The epoch the device had come to when it was taken out: a welcome to that one or to an earlier one is an old one. */
  last?: number;
  /** Devices that were in the group then and could not be checked: whose they are is taken as it is once they can. */
  unmet?: string[];
  /**
   * The devices whose place in their person's signed list was looked up for this group. One that was found good for another group, or
   * at another time, may have been revoked since, and whoever makes a group can put it there. Absent in a group from before this was
   * kept: what had been checked then counts.
   */
  vetted?: string[];
  /** The group took the place of one this device knew: nothing is sent to it while it holds somebody the device does not know. */
  fresh?: boolean;
  /** What the others have not been told yet of who was let in: these people, or everyone in the group (a device was added). */
  untold?: string[] | "everyone";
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
  /** The server whose words these are: they go to no group that turns out to be another's. */
  serverId?: string;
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
  /** The code on this device's screen. The server never has it; only who was told it can answer. */
  code: string;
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
  /**
   * The identity key an owner or a moderator was first shown for somebody who asks to be let in, until a press decides. Such a person has
   * no pin yet, and a server that starts their log over while the digits are being compared would otherwise change them unremarked.
   */
  asked?: Record<string, string>;
  /** The key log of each person as this device last checked it, so a log that shows a different history is caught. */
  logs: Record<string, PersonKeys>;
  /** Devices whose certificate and place in their person's signed list have been checked: id to the owner and the device key. */
  verified: Record<string, { userId: string; deviceKey: string }>;
  /**
   * The people this device met in the groups of each server, and the identity key of each. A memory: it can hold back what is sent to a
   * group that takes another's place, and suggest people on the screen. Nobody is ever added on it. An entry with nobody in it says that
   * the device knows the server and has met nobody there (`knows`), so the entry itself never goes.
   */
  known?: Record<string, Record<string, string>>;
  /** The group this device reads each server from (`moveTo`). */
  reads?: Record<string, string>;
  /** By server: when this person removed somebody on this device. Only a press of theirs from after it lets that person in again (`hear`). */
  putOut?: Record<string, Record<string, number>>;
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
  /** Called when a removal of this person's is kept, and when it is done with: the other pages of the browser look again (lib/removal-word.ts). */
  removing?: () => void;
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
  /** The identity key the safety number here is of: what a press of the person's is about (`acceptKeyChange`, `markVerified`). */
  identityKey: string;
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

/** Somebody who is in a server's group, read from this device's own tree. */
export interface PersonInside {
  /** Null for devices that no signed device list stands behind. */
  userId: string | null;
  /** The identity key they are in with; for "changed", the one their key log names now. */
  key: string | null;
  devices: number;
  /**
   * "known": let in, as far as this device knows; "unapproved": in the group, with no decision this device has seen; "changed": their
   * identity is not the one this device first saw; "unchecked": nothing signed says whose the devices are.
   */
  state: "known" | "unapproved" | "changed" | "unchecked";
}

/** One of the person's devices, as their own screen lists it. */
export interface OwnDevice {
  deviceId: string;
  /** When the server registered it; null for one the server does not know (yet). */
  addedAt: string | null;
  /** The device that is asking. */
  current: boolean;
}

const emptyMeta = (): Meta => ({ v: 1, deviceId: "", pins: bare(), logs: bare(), verified: bare(), registered: false, groups: bare(), inbox: [], outbox: [], late: [], sent: bare() });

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
  /** Who is in a server's group and who asks to be: the list from this device's own tree, and the decisions (src/lib/e2ee/people.ts). */
  readonly people: ServerPeople;

  private constructor(private deps: EngineDeps) {
    this.dm = new DirectMessages(this, deps.api, deps.files ?? null, { now: deps.now, randomUUID: deps.randomUUID });
    this.channels = new ChannelMessages(this, deps.api, deps.files ?? null, this.dm, { now: deps.now, randomUUID: deps.randomUUID });
    this.names = new ServerNames(this, deps.api);
    this.builds = new ServerBuilds(this);
    this.people = new ServerPeople(this, deps.api);
  }

  /** Every way into the engine starts here, and stops here while the switch is off. */
  static create(deps: EngineDeps): E2eeEngine {
    requireE2ee(deps.enabled);
    return new E2eeEngine(deps);
  }

  private uuid() {
    return (this.deps.randomUUID ?? (() => crypto.randomUUID()))();
  }

  clock(): number {
    return this.deps.now?.() ?? Date.now();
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
    const session = new Session(new Mls(state), normalize(parseKept(metaBytes) as Meta), sealed.version);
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
        // Whose a certified device is was settled when it was certified: another name from the server would make somebody else pass for
        // this person, whom nobody has to let in
        if (s.meta.identitySeed) throw new IdentityReplacedError("The server names another person than the one this device is of");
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
   * The certificates of a person's devices as the server lists them. A device the signed list does not name (revoked, or from before
   * the person started over, but still listed by the server) is left out unread: it keeps nobody's other devices out. Each of the
   * rest is checked against the person's identity key: one that does not check, or whose device key is not the signed one, throws,
   * since it is the server that changed it.
   */
  private async certifiedDevices(userId: string, keys: PersonKeys, listed: { deviceId: string; certificate: string }[]) {
    const identityKey = fromB64u(keys.identityKey);
    const out = new Map<string, DeviceCertificate>();
    for (const d of listed) {
      const inList = keys.devices.find((x) => x.deviceId === d.deviceId);
      if (!inList) continue;
      const cert = await verifyCertificate(fromB64u(d.certificate), { userId, identityKey, deviceId: d.deviceId });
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
      const code = newCode();
      const request = await encodeRequest({
        deviceId: s.meta.deviceId,
        deviceKey: this.deviceKey(s),
        ephemeralKey: ephemeral.publicKey,
        nonce: crypto.getRandomValues(new Uint8Array(REQUEST_NONCE_BYTES)),
        issuedAt: this.deps.now?.() ?? Date.now(),
      }, code);
      const posted = await this.deps.api.requestEnrolment(toB64u(request));
      s.meta.enrolment = { id: posted.id, request: toB64u(request), code, privateKey: toB64u(ephemeral.privateKey), expiresAt: posted.expiresAt };
      s.meta.setup = undefined;
      await this.save(s);
      return { id: posted.id, code, expiresAt: posted.expiresAt };
    });
  }

  /**
   * Takes the answer to this device's request, when there is one: opens it with the private half kept here and the code that was on the
   * screen, so that it can only be from a device the code was typed on (`EnrolmentAnswerError` for any other), checks that the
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
      const { seed, certificate } = await openAnswer(fromB64u(pending.request), pending.code, fromB64u(pending.privateKey), fromB64u(status.answer));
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

  /** The requests of the person's new devices that wait for an answer. Their codes are on those devices' screens and nowhere else. */
  waitingEnrolments(): Promise<{ id: string; deviceId: string; expiresAt: string }[]> {
    return this.txn("shared", async (s) => {
      await this.identity(s);
      const out = [];
      for (const p of await this.deps.api.pendingEnrolments()) {
        const request = fromB64u(p.request);
        try {
          out.push({ id: p.id, deviceId: decodeRequest(request).deviceId, expiresAt: p.expiresAt });
        } catch {
          // A request that is not one is not shown.
        }
      }
      return out;
    });
  }

  /**
   * The person typed a short code on this device (one that holds the identity): the request that was made with that code gets a
   * certificate, the signed device list gains the new device, and the identity seed and the certificate go to it sealed to its
   * ephemeral key and the code. A request the server changed anything in checks with no code, so nothing is approved. A request more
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
        if (await madeWith(bytes, want)) target = { id: p.id, bytes };
      }
      if (!target) throw new EnrolmentError("No waiting device has that code");
      const request = decodeRequest(target.bytes);
      requireFresh(request, this.deps.now?.() ?? Date.now());
      const certificate = await issueCertificate(identity, { userId, deviceId: request.deviceId, deviceKey: request.deviceKey, issuedAt: this.deps.now?.() ?? Date.now() });
      await this.publishList(s, identity, (current) => [...current.filter((d) => d.deviceId !== request.deviceId), { deviceId: request.deviceId, deviceKey: request.deviceKey }]);
      await this.deps.api.approveEnrolment(target.id, toB64u(await sealAnswer(target.bytes, want, identity.seed, certificate)));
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
   * tells. Where the commit is this device's own to make, it sends nothing until it has gone through (`GroupMeta.dropped`). A guest's
   * device cannot make it in a server's group: it goes on there, as the other members' do, and `pending` counts that group.
   */
  async revokeDevice(deviceId: string): Promise<{ pending: number }> {
    await this.txn("exclusive", async (s) => {
      if (deviceId === s.meta.deviceId) throw new Error("A device cannot revoke itself: it is the caller's own device");
      const identity = await this.identity(s);
      await this.ownKeys(s);
      await this.publishList(s, identity, (current) => current.filter((d) => d.deviceId !== deviceId));
      for (const [groupId, gm] of Object.entries(s.meta.groups)) if (!gm.removed && this.commits(s, groupId)) gm.dropped = [...new Set([...(gm.dropped ?? []), deviceId])];
      await this.save(s);
      this.deps.removing?.();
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
    this.deps.removing?.();
    return { pending };
  }

  /** Whether this device makes commits of its own in the group, as it last knew: anywhere but in a server's as a guest. */
  private commits(s: Session, groupId: string): boolean {
    const gm = this.group(s, groupId);
    return !gm.serverId || (gm.joinedEpoch === 0 && !gm.welcomed) || !!gm.seen?.admins.includes(this.userId(s));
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
        identityKey: keys.identityKey,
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

  /**
   * The person compared safety numbers (or a scanned code matched, `scanMatches`): the pinned key is marked as verified. `identityKey` is
   * the one whose number they compared (`ContactStatus.identityKey`); when it is not the one pinned and named now, nothing is marked.
   */
  markVerified(userId: string, identityKey: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const pin = s.meta.pins[userId];
      const keys = await this.personKeys(s, userId);
      if (!pin || !keys || pin.identityKey !== keys.identityKey || keys.identityKey !== identityKey) throw new KeyChangedError(userId);
      pin.verified = true;
      // Compared, a new identity of theirs is somebody this device has met wherever it had met them before (`acceptKeyChange` leaves that)
      for (const met of Object.values(s.meta.known ?? {})) if (met[userId]) met[userId] = identityKey;
      await this.save(s);
    });
  }

  /** The person was asked to compare safety numbers and chose to do it later: the page does not ask again for this key, the one it showed. */
  deferVerification(userId: string, identityKey: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const pin = s.meta.pins[userId];
      const keys = await this.personKeys(s, userId);
      if (!pin || !keys || pin.identityKey !== keys.identityKey || keys.identityKey !== identityKey) throw new KeyChangedError(userId);
      pin.deferred = true;
      await this.save(s);
    });
  }

  /**
   * The person accepts the key a contact now has: it is pinned in place of the old one, unverified until safety numbers are compared again.
   * `identityKey` is the one they were shown (`ContactStatus.identityKey`): a log that names yet another by now throws `KeyChangedError`,
   * and nothing is accepted.
   */
  acceptKeyChange(userId: string, identityKey: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const keys = await this.personKeys(s, userId);
      if (!keys) throw new SetupRequiredError("That person has no identity yet");
      if (keys.identityKey !== identityKey) throw new KeyChangedError(userId);
      delete s.meta.asked?.[userId];
      s.meta.pins[userId] = { identityKey: keys.identityKey, verified: false, firstSeen: this.deps.now?.() ?? Date.now() };
      // What was checked under the old key is checked again under the new one.
      for (const [id, v] of Object.entries(s.meta.verified)) if (v.userId === userId) delete s.meta.verified[id];
      // In the groups they are known in they still are, but the new key was not let in anywhere: a device of it waits for a decision. In a
      // group that takes the place of one of those they are a stranger (`Meta.known`) until the two have compared (`markVerified`): this
      // press is for a conversation, and nobody is asked here who may read a server
      for (const { people } of Object.values(s.meta.groups)) {
        if (people?.[userId] && people[userId].key !== keys.identityKey) people[userId] = { key: keys.identityKey, how: "told" };
      }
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
    try {
      await api.uploadKeyPackages(s.meta.deviceId, pairs);
    } catch (error) {
      // A refill the server has no room for is made at a later open: the last resort package it holds is enough to be added with
      if (!(have.lastResort && isStorageRefusal(error))) throw error;
    }
  }

  /** Joins the groups this device has welcomes for. */
  private async joinWelcomes(s: Session) {
    const { api } = this.deps;
    const welcomes = await api.welcomes(s.meta.deviceId);
    // A welcome may be to a group that takes the place of one held: who is in that one is noted before it goes
    if (welcomes.length > 0) for (const [id, gm] of Object.entries(s.meta.groups)) if (gm.serverId && !gm.people && !gm.removed) await this.peopleOf(s, id);
    if (welcomes.length > 0) await this.finishRemovals(s);
    for (const w of welcomes) {
      const held = s.meta.groups[w.groupId];
      // Once it is taken there is no reading the rest of the group before: it waits until that has been read
      if (held?.behind && held.removing?.length) continue;
      // The server welcomes only a device it does not list: one it still holds was taken out and let in again, whether or not
      // it has heard of the removal yet (then the welcome is for a later epoch than the one it is in)
      const reached = !held ? -1 : held.removed ? (held.last ?? -1) : Number(s.mls.epoch(utf8(w.groupId)));
      // Nobody can have taken out a device that was alone in its group, so nobody lets it in again: that is a group made up under this id
      if ((!held || w.epoch > reached) && !(held && this.alone(s, w.groupId))) {
        const before = s.mls.export_state();
        try {
          const id = text(s.mls.join(fromB64u(w.welcome), held ? utf8(w.groupId) : undefined));
          if (id !== w.groupId) throw new Error("The welcome is for another group");
          // The epoch beside it was the server's word. An old welcome would take the device back to when somebody was still in the group
          if (Number(s.mls.epoch(utf8(id))) <= reached) throw new Error("The welcome is an old one");
          // What waited to go out from before the removal does not go out now
          if (held) s.meta.outbox = s.meta.outbox.filter((o) => o.groupId !== id);
          // The server and the channel the group belongs to are the server's to say (best effort: a failure leaves them unknown, as before)
          const state = await api.group(id).catch(() => null);
          // What the group was for before stays: a welcome gives it no other server, and makes no server's of a conversation's
          const place = held?.own ? { serverId: null, channelId: null } : held?.serverId ? held : (state ?? { serverId: null, channelId: null });
          s.meta.groups[id] = {
            serverId: place.serverId ?? null,
            channelId: place.channelId ?? null,
            cursor: 0,
            joinedEpoch: Number(s.mls.epoch(utf8(id))),
            removed: false,
            welcomed: true,
            vetted: [],
            ...(held?.own && { own: true }),
            ...(held?.removing && { removing: held.removing }),
            ...(held?.carried && { carried: held.carried }),
            ...(held?.spokenOf && { spokenOf: held.spokenOf }),
            ...(held?.dropped && { dropped: held.dropped }),
          };
          if (state) this.remember(s.meta.groups[id], state);
          this.carryRemovals(s, id);
          await this.save(s);
        } catch (error) {
          s.mls = new this.deps.Mls(before);
          // A welcome that cannot be opened never will be; it is not kept waiting.
          if (!(error instanceof Error)) throw error;
        }
      }
      await api.deleteWelcome(w.id);
    }
  }

  /** Whether this device is the only one in a group's tree, and no commit of its own can have changed that. */
  private alone(s: Session, groupId: string): boolean {
    if (s.meta.groups[groupId].pending) return false;
    try {
      return this.leaves(s, groupId).length === 1;
    } catch {
      // A commit took it out, and it has no tree to read
      return false;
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
        (s.meta.creating ??= bare())[slot] = chosen.groupId;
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
      // The id tells groups apart: one that this device did not choose, or that it has a group under already, can be an old group's
      if ((chosen && made.groupId !== chosen.groupId) || s.meta.groups[made.groupId]) throw new Error("The server gave the new group another group's id");
      s.mls.create_group(utf8(made.groupId));
      if (serverId) this.knowsNow(s, serverId);
      // Which server it is for is what was asked, not what is answered: a group of no server takes in people on other rules
      s.meta.groups[made.groupId] = { serverId: serverId ?? null, channelId: channelId ?? null, cursor: 0, joinedEpoch: 0, removed: false, ...(serverId ? { people: bare() } : { own: true }) };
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

  /** The leaves of a group's tree: the device each names and the key it signs with. */
  private leaves(s: Session, groupId: string): Leaf[] {
    const parts = readFrames(s.mls.leaves(utf8(groupId)));
    const leaves: Leaf[] = [];
    for (let i = 0; i < parts.length; i += 2) leaves.push({ deviceId: text(parts[i]), key: toB64u(parts[i + 1]) });
    return leaves;
  }

  /** The devices of a group that this device has checked for it (`GroupMeta.vetted`). */
  private looked(s: Session, groupId: string): Set<string> {
    const gm = this.group(s, groupId);
    gm.vetted ??= this.leaves(s, groupId).map((l) => l.deviceId).filter((id) => s.meta.verified[id]);
    return new Set(gm.vetted.filter((id) => s.meta.verified[id]));
  }

  /**
   * Applies a commit to the group's tree (`apply`), notes the epoch when it took a device out, and keeps who was let in in step with
   * it. A device that somebody else's commit adds is checked before anything is sent; one that this device added (`own`) it checked then.
   */
  private async applyCommit(s: Session, groupId: string, own: boolean, apply: () => void): Promise<void> {
    const gm = this.group(s, groupId);
    const before = this.leaves(s, groupId);
    const looked = this.looked(s, groupId);
    if (!gm.own && !gm.direct) this.mark(s, groupId);
    apply();
    // A commit that removed this device leaves it no tree to read
    let after: Leaf[];
    try {
      after = this.leaves(s, groupId);
    } catch {
      return;
    }
    const without = (from: Leaf[], other: Leaf[]) => from.filter((l) => !other.some((o) => o.deviceId === l.deviceId && o.key === l.key));
    const removed = without(before, after);
    const placed = (gm.placed ??= bare());
    for (const { deviceId } of without(after, before)) {
      if (own) looked.add(deviceId);
      else looked.delete(deviceId);
      // This device checked whose it is when it made the commit; whoever else made one says it in an `admit` message (`hear`)
      if (own && s.meta.verified[deviceId]) placed[deviceId] = s.meta.verified[deviceId].userId;
    }
    gm.vetted = [...looked];
    if (removed.length > 0) gm.removalEpoch = Number(s.mls.epoch(utf8(groupId)));
    const added = without(after, before);
    await this.noteChange(s, groupId, added, removed);
    for (const { deviceId } of removed) if (!after.some((l) => l.deviceId === deviceId)) delete placed[deviceId];
    this.noteRemoved(s, groupId, removed, added.length === 0 && removed.length === 0);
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
    // Not picked again in this call: with one seat left, the same refused device would otherwise be the one tried each time
    const refused = new Map<string, KeyPackageRefusedError>();
    const build = async () => {
      added = [];
      missing = [...refused.keys()];
      // At every try: another commit won the epoch when this runs again, and it can have been this person's removal
      const keys = await this.entering(s, groupId, userId);
      const inGroup = new Set((await api.group(groupId)).devices.map((d) => d.deviceId));
      const certificates = await this.certifiedDevices(userId, keys, await api.userDevices(userId));
      if (deviceIds) {
        const unnamed = deviceIds.filter((id) => !certificates.has(id));
        if (unnamed.length > 0) throw new DeviceNotCertifiedError(`The signed device list of the person does not name ${unnamed.length === 1 ? "a device" : "devices"} the server offered`);
      }
      const wanted = (deviceIds ?? [...certificates.keys()]).filter((id) => !inGroup.has(id) && !refused.has(id)).slice(0, most);
      if (wanted.length === 0) return null;
      const claimed = await api.claim(userId, wanted);
      missing = [...missing, ...claimed.missing];
      if (claimed.devices.length === 0) return null;
      const usable: typeof claimed.devices = [];
      for (const d of claimed.devices) {
        try {
          this.checkKeyPackage(s, d.deviceId, fromB64u(d.keyPackage), certificates.get(d.deviceId));
        } catch (error) {
          if (!(error instanceof KeyPackageRefusedError)) throw error;
          refused.set(d.deviceId, error);
          missing = [...missing, d.deviceId];
          continue;
        }
        usable.push(d);
        s.meta.verified[d.deviceId] = { userId, deviceKey: toB64u(certificates.get(d.deviceId)!.deviceKey) };
      }
      if (usable.length === 0) {
        // With another device of theirs in the group the person reads it, and this one is as good as a device with no key package
        if ([...certificates.keys()].some((id) => inGroup.has(id))) return null;
        throw [...refused.values()][0];
      }
      tried = usable.length;
      const [commit, welcome] = readFrames(s.mls.add_members(utf8(groupId), putFrames(usable.map((d) => fromB64u(d.keyPackage)))));
      added = usable.map((d) => d.deviceId);
      // One welcome serves every device the commit adds (RFC 9420): it is sent once, with the devices it is for
      return { commit, welcome: toB64u(welcome), adds: usable.map((d) => ({ deviceId: d.deviceId })), removes: [] as string[] };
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
    if (added.length > 0 && gm.serverId) {
      // What was sent before a device joined is not for it: it is told who is in
      gm.untold = "everyone";
      await this.save(s);
    }
    return { epoch, added, missing };
  }

  /**
   * Whether a group of no server is this person's conversation with `userId`, so that a device of theirs may be added. It is one person's:
   * the first it was found to be with. One this device made is with whoever it is opened with first. One it was welcomed into is a
   * conversation only on the server's word, and may be a server's group, until the other person has signed a message of a conversation in
   * it (`hear`): their signed list says too little, since a list can name somebody else's device.
   */
  private async conversing(s: Session, groupId: string, userId: string): Promise<boolean> {
    const gm = this.group(s, groupId);
    if (gm.serverId || gm.named) return false;
    if (gm.direct) return gm.direct === userId;
    const made = gm.own || (gm.joinedEpoch === 0 && !gm.welcomed);
    if (!made && (!gm.spoke?.[userId] || gm.spoke[userId] !== (await this.contactKeys(s, userId)).identityKey)) return false;
    if ((await this.thirdParties(s, groupId, userId)).length > 0) return false;
    gm.direct = userId;
    await this.save(s);
    return true;
  }

  /**
   * What a group is that the server gives for the conversation with `userId`: theirs ("yes"), or one that holds the two people and
   * nobody else by their signed lists, in which nothing shows yet that it is a conversation ("unproven": it is written in, and nobody is
   * added), or neither ("no"). `settled` says that this device had opened the conversation on it before; that counts for a group from
   * before a version that asks for more.
   */
  conversationWith(groupId: string, userId: string, settled: boolean): Promise<"yes" | "unproven" | "no"> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      if (gm.removed || gm.serverId || gm.named) return "no";
      if (settled && !gm.welcomed) gm.direct = userId;
      if (await this.conversing(s, groupId, userId)) return "yes";
      if ((await this.thirdParties(s, groupId, userId)).length > 0) return "no";
      const theirs = await Promise.all(this.leaves(s, groupId).filter((l) => l.deviceId !== s.meta.deviceId).map((l) => this.listing(s, userId, l)));
      return theirs.some((said) => said === "now" || said === "before") ? "unproven" : "no";
    });
  }

  /** The devices of a group of no server that are neither this person's nor `userId`'s, by what the two have signed. */
  private async thirdParties(s: Session, groupId: string, userId: string): Promise<string[]> {
    const two = [this.userId(s), userId];
    const third: string[] = [];
    for (const leaf of this.leaves(s, groupId)) {
      const known = s.meta.verified[leaf.deviceId];
      if (leaf.deviceId === s.meta.deviceId || (known?.deviceKey === leaf.key && two.includes(known.userId))) continue;
      const said = [await this.listing(s, two[0], leaf), await this.listing(s, two[1], leaf)];
      if (!said.includes("now") && !said.includes("before")) third.push(leaf.deviceId);
    }
    return third;
  }

  /** Takes devices out of a group. */
  removeDevices(groupId: string, deviceIds: string[]): Promise<{ epoch: number }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      return { epoch: await this.takeOut(s, groupId, () => deviceIds) };
    });
  }

  /** The commit that takes devices out; `which` is asked at every try. Answers the group's epoch. */
  private takeOut(s: Session, groupId: string, which: () => string[]): Promise<number> {
    return this.commitLoop(s, groupId, async () => {
      const inGroup = new Set(readFrames(s.mls.members(utf8(groupId))).map(text));
      const going = which().filter((id) => inGroup.has(id));
      if (going.length === 0) return null;
      // A revoked device has no row at the server any more: it leaves the tree by the commit and is in no list to leave
      const roster = new Set((await this.deps.api.group(groupId)).devices.map((d) => d.deviceId));
      const [commit] = readFrames(s.mls.remove_members(utf8(groupId), putFrames(going.map(utf8))));
      return { commit, adds: [], removes: going.filter((id) => roster.has(id)) };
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
    const pending = [...new Set([...(state.pendingRemovals ?? []).map((r) => r.deviceId), ...this.unremoved(s, groupId, { sure: true })])].filter((id) => id !== s.meta.deviceId);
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
   * admin's device runs this after the owner or a moderator changed the list (`PATCH` on the channel) or on `e2ee.removal`. The
   * list is the server's word: somebody on it whom nobody approved for this group (`approvePerson`) is answered as `waiting`.
   */
  syncChannel(groupId: string, listedUserIds: string[]): Promise<{ epoch: number; added: string[]; removed: string[]; waiting: string[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      await this.pull(s, groupId);
      this.alive(gm);
      const added: string[] = [];
      const waiting: string[] = [];
      const have = new Set((await this.deps.api.group(groupId)).devices.map((d) => d.userId));
      for (const userId of listedUserIds) {
        if (have.has(userId)) continue;
        try {
          added.push(...(await this.addDevicesLocked(s, groupId, userId)).added);
        } catch (error) {
          if (!(error instanceof NotApprovedError)) throw error;
          waiting.push(userId);
        }
      }
      const out = await this.removeOwed(s, groupId);
      gm.updatePending = false;
      await this.save(s);
      return { epoch: out.epoch, added, removed: out.removed, waiting };
    });
  }

  /**
   * Before a message leaves for a group, or after a sync: a removal that is owed, by the server's word or by this person's own, is made at once, by whichever device of the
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
    if (!gm.serverId) {
      // A conversation, or the group of the person's own devices: only what this person removed themself. What is written there is refused
      // while it has not gone through (`strangers`)
      if (this.unremoved(s, groupId).length > 0) await this.takeOut(s, groupId, () => this.unremoved(s, groupId)).catch((error) => {
        if (!(error instanceof ApiError)) throw error;
      });
      return { listed: this.unremoved(s, groupId), gone: [] };
    }
    if (this.doubtful(s, groupId).size > 0) {
      await this.finishRemovals(s, groupId);
      await this.save(s);
    }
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
    await this.sayRemoved(s, groupId);
    // That can have caught up with a commit that brought in somebody this person removed: they are owed as well
    const back = this.unremoved(s, groupId).filter((id) => !left.includes(id));
    left = [...left, ...back];
    pending.push(...back.filter((id) => !pending.includes(id)));
    // A leaf left by a deleted account or a revoked device, which the server no longer lists, does not hold a send, unless this
    // device never looked at it: the check of every leaf would refuse the message, so it waits for an admin's commit instead
    const looked = this.looked(s, groupId);
    gm.updatePending = left.some((id) => pending.includes(id) || !looked.has(id));
    return { listed: left.filter((id) => pending.includes(id)), gone: left.filter((id) => !pending.includes(id)) };
  }

  /**
   * Of leaves the server has no row for and this device never checked, the ones some person's signed key log named once: revoked
   * since, and not a device the server hides. A log of one entry has let go of nothing and is not read again. Only the logs of people who
   * have a device in the group count: somebody who was removed can have left one behind that they had put there and revoked themself.
   */
  private async revokedSince(s: Session, groupId: string, deviceIds: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    const inside = new Set([this.userId(s), ...this.leaves(s, groupId).filter((l) => s.meta.verified[l.deviceId]?.deviceKey === l.key).map((l) => s.meta.verified[l.deviceId].userId)]);
    const people = new Set([...Object.values(this.group(s, groupId).seen?.devices ?? {}), ...Object.keys(s.meta.logs)]);
    for (const userId of people) {
      if (!inside.has(userId)) continue;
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
   * the media server let it. In a group that took the place of the one this device knew it does block, as it holds a message there, and so
   * does somebody this device does not know (`unknown_person`). With `serverId`, a group that is another server's gives no key. What this takes in of the chat stays for `receive`.
   */
  voiceKey(groupId: string, channelId: string, serverId?: string): Promise<VoiceEpochKey> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      if (!gm.serverId) {
        // Not known when the device joined (`joinWelcomes`), and without it nothing below would look for a removal
        const state = await this.deps.api.group(groupId);
        if (state.serverId && !gm.serverId && this.adopt(gm, state.serverId)) gm.channelId = state.channelId ?? null;
      }
      if (!gm.serverId || gm.channelId) throw new Error("A call takes its keys from the group of a whole server");
      await this.pull(s, groupId);
      this.alive(gm);
      if (serverId && gm.serverId !== serverId) throw new Error("The group is another server's");
      const { listed, gone } = await this.settleOwed(s, groupId);
      const gid = utf8(groupId);
      const others = readFrames(s.mls.members(gid)).map(text).filter((id) => id !== s.meta.deviceId);
      const owes = others.some((id) => listed.includes(id));
      gm.unverified = await this.unverifiedMembers(s, groupId).catch((error) => {
        // The key log of a person who has left is not given to this one, and the key is blocked by their leaf already
        if (!owes) throw error;
        return gm.unverified ?? [];
      });
      const looked = this.looked(s, groupId);
      const unknown = gone.filter((id) => !looked.has(id));
      const revoked = unknown.length > 0 ? await this.revokedSince(s, groupId, unknown) : new Set<string>();
      await this.save(s);

      const devices: VoiceDevice[] = [{ userId: this.userId(s), deviceId: s.meta.deviceId }];
      for (const deviceId of others) {
        const known = s.meta.verified[deviceId];
        if (known && !listed.includes(deviceId) && !gone.includes(deviceId) && !gm.unverified.includes(deviceId)) devices.push({ userId: known.userId, deviceId });
      }
      // In a group that took the place of the one this device knew, a revoked device may be who made it
      const uncertified = gm.fresh ? gm.unverified : gm.unverified.filter((id) => !revoked.has(id));
      // A device on its person's signed list is held back for the person, whom nobody this device knows has let in
      const keys = new Map(this.leaves(s, groupId).map((l) => [l.deviceId, l.key]));
      const nameless = uncertified.filter((id) => !looked.has(id) || s.meta.verified[id].deviceKey !== keys.get(id));
      const blocked: VoiceBlocked | null = owes ? "owed_removal" : nameless.length > 0 ? "uncertified_device" : uncertified.length > 0 ? "unknown_person" : null;
      // Whose it is is the server's word: nothing signed names the device
      const unvouched = blocked === "uncertified_device" ? [...new Set(nameless.map((id) => gm.seen?.devices[id]).filter((id) => id !== undefined))] : null;
      const lingering = others.some((id) => gone.includes(id) && (revoked.has(id) || looked.has(id)));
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
   * added (no seat, a changed key, a device their signed list does not name) is passed over, not the ones after them, and so is
   * one whom nobody approved (admission.ts).
   */
  admitPending(groupId: string): Promise<{ added: string[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      // Which server's it is could not be read yet, and only a server's group is asked into
      if (!gm.serverId) return { added: [] };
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
          // No room for a commit that adds: whoever is left goes on asking, and is admitted the next time
          if (isStorageRefusal(error)) break;
          const passOver =
            error instanceof NotApprovedError ||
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
   * have given the right one. One the module refuses is the device's own doing or the server's, and holds nobody else up.
   */
  private checkKeyPackage(s: Session, deviceId: string, keyPackage: Uint8Array, certificate: DeviceCertificate | undefined) {
    let owner: Uint8Array;
    try {
      owner = s.mls.inspect_key_package(keyPackage);
    } catch (error) {
      // The module itself stopped: that is no answer about the key package, and it is of no more use
      if (error instanceof WebAssembly.RuntimeError) throw error;
      throw new KeyPackageRefusedError(`A key package cannot be used: ${error instanceof Error ? error.message : String(error)}`);
    }
    const [identity, signatureKey] = readFrames(owner);
    if (text(identity) !== deviceId) throw new Error("A key package is for another device than the server said");
    if (!certificate) throw new DeviceNotCertifiedError("A device has no certificate");
    if (certificate.deviceId !== deviceId || !equalBytes(certificate.deviceKey, signatureKey)) throw new DeviceNotCertifiedError("A key package does not match the device's certificate");
  }

  /**
   * The devices in a group that no signed device list stands behind: each leaf of the group's tree is looked up with its person (the
   * server says whose it is, and the signed list and the certificate decide whether it is). A leaf counts as a device only with the
   * key that device signs with: whoever makes a group can write any name on a leaf, this device's own included. A device found good
   * is not asked about again for the same group (`looked`). With `departed`, the devices of a person whose log is given no more (they left the server while this
   * device was away) are answered with the others, instead of the server's 404 being thrown.
   */
  private async checkLeaves(s: Session, groupId: string, { departed = false }: { departed?: boolean } = {}): Promise<string[]> {
    const mine = toB64u(this.deviceKey(s));
    const bad: string[] = [];
    const unknown: Leaf[] = [];
    const looked = this.looked(s, groupId);
    for (const leaf of this.leaves(s, groupId)) {
      if (leaf.deviceId === s.meta.deviceId) {
        if (leaf.key !== mine) bad.push(leaf.deviceId);
      } else if (!looked.has(leaf.deviceId)) unknown.push(leaf);
      else if (s.meta.verified[leaf.deviceId].deviceKey !== leaf.key) bad.push(leaf.deviceId);
    }
    if (unknown.length === 0) return bad;
    const { api } = this.deps;
    const owners = new Map((await api.group(groupId)).devices.map((d) => [d.deviceId, d.userId]));
    // This person's own devices are theirs by their own list, whoever else claims one
    const me = this.userId(s);
    for (const leaf of unknown) if (s.meta.logs[me]?.devices.some((d) => d.deviceId === leaf.deviceId && d.deviceKey === leaf.key)) owners.set(leaf.deviceId, me);
    const byUser = new Map<string | undefined, Leaf[]>();
    for (const leaf of unknown) byUser.set(owners.get(leaf.deviceId), [...(byUser.get(owners.get(leaf.deviceId)) ?? []), leaf]);
    for (const [userId, leaves] of byUser) {
      const ids = leaves.map((l) => l.deviceId);
      if (!userId) {
        bad.push(...ids);
        continue;
      }
      try {
        const keys = await this.contactKeys(s, userId);
        const certs = await this.certifiedDevices(userId, keys, await api.userDevices(userId));
        for (const { deviceId, key } of leaves) {
          const cert = certs.get(deviceId);
          if (!cert || toB64u(cert.deviceKey) !== key) {
            bad.push(deviceId);
            continue;
          }
          s.meta.verified[deviceId] = { userId, deviceKey: key };
          const gm = this.group(s, groupId);
          gm.vetted = [...new Set([...(gm.vetted ?? []), deviceId])];
          if (!gm.unmet?.includes(deviceId)) continue;
          if (gm.people && userId !== s.meta.userId) {
            gm.people[userId] ??= { key: keys.identityKey, how: "told" };
            this.meet(s, gm, userId, keys.identityKey);
          }
        }
      } catch (error) {
        const gone = departed && error instanceof ApiError && error.status === 404;
        if (!(gone || error instanceof IdentityError || error instanceof DeviceNotCertifiedError || error instanceof KeyChangedError || error instanceof IdentityReplacedError || error instanceof SetupRequiredError)) throw error;
        bad.push(...ids);
      }
    }
    await this.save(s);
    return bad;
  }

  /**
   * The devices nothing is sent in front of: those `checkLeaves` finds, and, in a group that took the place of one this device knew,
   * the devices of people it does not know. Once everyone in such a group is known it is a group like any other: from then on only
   * a device in it can let somebody in.
   */
  private async unverifiedMembers(s: Session, groupId: string): Promise<string[]> {
    const bad = await this.checkLeaves(s, groupId);
    const people = await this.peopleOf(s, groupId);
    const gm = this.group(s, groupId);
    if (!people || !gm.fresh) return bad;
    // Whoever this device met in the server's groups before is no stranger here, though nobody is added on it
    const met = s.meta.known?.[gm.serverId!] ?? {};
    const strange: string[] = [];
    for (const { deviceId } of this.leaves(s, groupId)) {
      const userId = s.meta.verified[deviceId]?.userId;
      if (deviceId === s.meta.deviceId || bad.includes(deviceId) || !userId || userId === s.meta.userId) continue;
      const key = s.meta.pins[userId]?.identityKey;
      if (!key || (people[userId]?.key !== key && met[userId] !== key)) strange.push(deviceId);
    }
    if (bad.length === 0 && strange.length === 0) {
      gm.fresh = false;
      await this.save(s);
    }
    return [...bad, ...strange];
  }

  // ---- who was let into a server's group (admission.ts) ----

  /** The people in the group as this device's tree has them, each with the identity key they are in with. */
  private async seated(s: Session, groupId: string): Promise<Map<string, string>> {
    const bad = await this.checkLeaves(s, groupId, { departed: true });
    const out = new Map<string, string>([[this.userId(s), toB64u((await this.identity(s)).publicKey)]]);
    for (const { deviceId } of this.leaves(s, groupId)) {
      const userId = s.meta.verified[deviceId]?.userId;
      const key = userId && s.meta.pins[userId]?.identityKey;
      if (key && !bad.includes(deviceId) && !out.has(userId)) out.set(userId, key);
    }
    return out;
  }

  /** What a signed word names a group as: the server, and the private channel where it is one's. */
  private placeOf = (serverId: string, channelId?: string | null) => `${serverId}/${channelId ?? ""}`;

  /**
   * Whether more than the server's word says which server the group is of: this device made it for that one, an owner or a moderator
   * signed for it in the group, or the device was in it before a version that asks.
   */
  private bound(gm: GroupMeta): boolean {
    if (!gm.serverId) return false;
    if (!gm.welcomed && !gm.claimed) return true;
    return gm.named === this.placeOf(gm.serverId, gm.channelId);
  }

  /**
   * Whether this device knows the server: it has made a group of it, been in one, or its person made the server on it. Then whoever is in
   * a group that it did not know, and whom it has not met, is a stranger. That is the device's own memory, and no answer of the server's
   * takes it away.
   */
  private knows(s: Session, serverId: string, groupId: string): boolean {
    if (s.meta.known?.[serverId] || (s.meta.reads?.[serverId] ?? groupId) !== groupId) return true;
    return Object.entries(s.meta.groups).some(([id, g]) => id !== groupId && g.serverId === serverId && !g.channelId);
  }

  /** From here on the device knows the server; answers the people it has met there. */
  private knowsNow(s: Session, serverId: string): Record<string, string> {
    return ((s.meta.known ??= bare())[serverId] ??= bare());
  }

  /** The person made the server on this device just now: nobody else can be in it, whatever group the server gives for it. */
  madeServer(serverId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      if (s.meta.known?.[serverId]) return;
      this.knowsNow(s, serverId);
      await this.save(s);
    });
  }

  /**
   * What tells this group in this epoch from any other: a value that only devices in it can work out (RFC 9420, section 8.5). An id does
   * not do that, since the server can have another group made under the id of an old one, and what was signed in the old one would count.
   */
  private mark(s: Session, groupId: string): string {
    const marks = (this.group(s, groupId).marks ??= bare());
    const epoch = String(s.mls.epoch(utf8(groupId)));
    marks[epoch] ??= toB64u(s.mls.export_secret(utf8(groupId), MARK_LABEL, utf8(epoch), 16));
    const kept = Object.keys(marks).sort((a, b) => Number(b) - Number(a));
    for (const old of kept.slice(MARKS_KEPT)) delete marks[old];
    return marks[epoch];
  }

  /** Whether a person has a device in the group that is theirs by more than their own list and the server's word (`GroupMeta.placed`). */
  private stands(s: Session, groupId: string, userId: string): boolean {
    const placed = this.group(s, groupId).placed ?? {};
    return this.leaves(s, groupId).some(({ deviceId, key }) => {
      const checked = s.meta.verified[deviceId];
      return placed[deviceId] === userId && checked?.userId === userId && checked.deviceKey === key;
    });
  }

  /**
   * Somebody this device can account for named these as a person's devices. The first word on a device stands. Where the server had said
   * that it is somebody else's, who claims it on a list of their own, the word and the person's list decide.
   */
  private async place(s: Session, groupId: string, userId: string, key: string, devices: readonly string[]): Promise<void> {
    const gm = this.group(s, groupId);
    const placed = (gm.placed ??= bare());
    for (const leaf of this.leaves(s, groupId)) {
      if (!devices.includes(leaf.deviceId) || leaf.deviceId === s.meta.deviceId || placed[leaf.deviceId]) continue;
      placed[leaf.deviceId] = userId;
      const checked = s.meta.verified[leaf.deviceId];
      if (checked?.userId === userId && checked.deviceKey === leaf.key) continue;
      if ((s.meta.pins[userId]?.identityKey ?? key) !== key || (await this.listing(s, userId, leaf)) !== "now" || s.meta.logs[userId]?.identityKey !== key) continue;
      s.meta.pins[userId] ??= { identityKey: key, verified: false, firstSeen: this.clock() };
      s.meta.verified[leaf.deviceId] = { userId, deviceKey: leaf.key };
      gm.vetted = [...new Set([...(gm.vetted ?? []), leaf.deviceId])];
    }
  }

  /** The devices a person is in the group with, as this device has them, that nobody else is said to have or claims: for a press. */
  private uncontested(s: Session, groupId: string, userId: string): string[] {
    const { people = {} } = this.group(s, groupId);
    return this.leaves(s, groupId)
      .filter(({ deviceId, key }) => {
        if (s.meta.verified[deviceId]?.userId !== userId) return false;
        const said = Object.entries(people).some(([id, k]) => id !== userId && Object.values(k.said ?? {}).some((word) => word.devices.includes(deviceId)));
        return !said && !Object.entries(s.meta.logs).some(([id, log]) => id !== userId && log.devices.some((d) => d.deviceId === deviceId && d.deviceKey === key));
      })
      .map((l) => l.deviceId);
  }

  /** This device has met somebody in a group of the server (`Meta.known`). */
  private meet(s: Session, gm: GroupMeta, userId: string, key: string): void {
    if (gm.serverId && userId !== s.meta.userId) this.knowsNow(s, gm.serverId)[userId] = key;
  }

  /**
   * The people this device knows to be let into the group of a server (null for a group of no server). They are kept by group: another
   * group of the same server begins with nobody. The first time a group is met its people are taken as they are: "in" where this device
   * had checked them before it kept this, "told" where it finds them there now. In a group that takes the place of one this device knew,
   * only those it had met are "told", and the rest are strangers.
   */
  private async peopleOf(s: Session, groupId: string): Promise<KnownPeople | null> {
    const gm = this.group(s, groupId);
    if (!gm.serverId) return null;
    if (gm.people) return gm.people;
    // Not only where it met somebody: a device that was alone in the server's group knows that as well as another knows its people
    const fresh = !!gm.welcomed && this.knows(s, gm.serverId, groupId);
    const met = this.knowsNow(s, gm.serverId);
    const checked = new Set(gm.welcomed ? [] : Object.keys(s.meta.verified));
    let seats;
    try {
      seats = await this.seated(s, groupId);
    } catch (error) {
      // A server that does not answer does not keep this device from noting whom it had checked already
      if (!(error instanceof ApiError)) throw error;
      seats = new Map(this.leaves(s, groupId).flatMap(({ deviceId, key }) => {
        const v = s.meta.verified[deviceId];
        const pin = v?.deviceKey === key ? s.meta.pins[v.userId] : undefined;
        return pin ? [[v.userId, pin.identityKey] as const] : [];
      }));
    }
    const before = new Set(this.leaves(s, groupId).filter((l) => checked.has(l.deviceId)).map((l) => s.meta.verified[l.deviceId]?.userId));
    const people: KnownPeople = bare();
    for (const [userId, key] of seats) {
      if (userId === s.meta.userId || (fresh && met[userId] !== key)) continue;
      people[userId] = { key, how: before.has(userId) ? "in" : "told" };
      this.meet(s, gm, userId, key);
    }
    gm.people = people;
    // Who was let in before this was kept has the devices this device had checked for them; in a group it came into, nobody vouches yet
    gm.placed = bare(this.leaves(s, groupId).flatMap(({ deviceId, key }) => {
      const v = s.meta.verified[deviceId];
      return v?.deviceKey === key && people[v.userId]?.how === "in" ? [[deviceId, v.userId] as const] : [];
    }));
    if (fresh) gm.fresh = true;
    else gm.unmet = this.leaves(s, groupId).filter((l) => l.deviceId !== s.meta.deviceId && !s.meta.verified[l.deviceId]).map((l) => l.deviceId);
    // The others in a group from before this was kept hear from an owner's or a moderator's device whose group it is, and who is in
    if (!gm.welcomed) gm.untold = "everyone";
    await this.save(s);
    return people;
  }

  /**
   * This device reads the server from this group now, and read it from another before (`from`, as the caller kept it; the engine's own
   * note counts first). Whichever that is, one from before a restart included: nobody is let into it on what was so when the device left
   * it, who is in it is held against who this device has met, and every device in it is looked up again.
   */
  moveTo(serverId: string, groupId: string, from?: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      const reads = (s.meta.reads ??= bare());
      const last = reads[serverId] ?? from ?? groupId;
      if (last !== groupId && gm.serverId) {
        await this.finishRemovals(s, groupId);
        this.carryRemovals(s, groupId);
        // From here on the removal is this group's to carry out, and is not brought back from the other one when it has been
        // (one that could not be read to its end keeps it until then: `settleDoubt`)
        if (!gm.channelId) for (const [, g] of this.besides(s, groupId)) if (!g.behind) delete g.removing;
        // What this device made just now holds nobody but itself
        if (gm.welcomed || this.leaves(s, groupId).length > 1) {
          if (this.bound(gm)) gm.named = this.placeOf(gm.serverId, gm.channelId);
          gm.people = undefined;
          gm.welcomed = true;
          gm.vetted = [];
          this.knowsNow(s, gm.serverId);
          await this.peopleOf(s, groupId);
          gm.fresh = true;
        }
      }
      if (reads[serverId] === groupId) return;
      reads[serverId] = groupId;
      await this.save(s);
    });
  }

  /** The key log of somebody whose devices are to be added, once this device may add them (`mayEnter`); otherwise `NotApprovedError`. */
  private async entering(s: Session, groupId: string, userId: string): Promise<PersonKeys> {
    const gm = this.group(s, groupId);
    const people = await this.peopleOf(s, groupId);
    // Which server the group is of is the server's word alone: whoever is added may be somebody for another one
    if (gm.serverId && !this.bound(gm)) throw new NotApprovedError(userId);
    // Nobody is brought into a group that holds a stranger: whoever made it up would read what they write
    if (gm.fresh && (await this.unverifiedMembers(s, groupId)).length > 0) throw new NotApprovedError(userId);
    if (userId === s.meta.userId) return this.contactKeys(s, userId);
    if (!people) {
      if (!(await this.conversing(s, groupId, userId))) throw new NotApprovedError(userId);
      return this.contactKeys(s, userId);
    }
    const known = people[userId];
    // Nobody is looked up, and no key of theirs taken for good, on the server's word alone. Whom this person removed is let in by nobody
    // else's word while that has not gone through
    if (!known || gm.removing?.includes(userId)) throw new NotApprovedError(userId);
    const keys = await this.contactKeys(s, userId);
    const seats = await this.seated(s, groupId);
    const by = known.how === "approved" && known.by !== s.meta.userId ? known.by : undefined;
    const admins = by ? ((await this.deps.api.group(groupId)).admins ?? []) : [];
    if (by && !(await this.holdsStill(s, by, known.byKey))) seats.delete(by);
    if (!mayEnter(userId, known, keys.identityKey, { me: this.userId(s), now: this.deps.now?.() ?? Date.now(), admins, seated: (id) => (id === s.meta.userId || this.stands(s, groupId, id) ? seats.get(id) : undefined) })) throw new NotApprovedError(userId);
    return keys;
  }

  /**
   * Whether a person's key log names this identity now. A device of theirs can be in the group with one they have replaced since, and
   * whoever holds that device signs with it. A log that is not given, or that does not check, names none.
   */
  private async holdsStill(s: Session, userId: string, key: string | undefined): Promise<boolean> {
    try {
      return !!key && (await this.personKeys(s, userId))?.identityKey === key;
    } catch (error) {
      if (error instanceof IdentityError || (error instanceof ApiError && error.status === 404)) return false;
      throw error;
    }
  }

  /** After a commit: who was approved and is in now, and who is no longer let in. */
  private async noteChange(s: Session, groupId: string, added: Leaf[], removed: Leaf[]): Promise<void> {
    const gm = this.group(s, groupId);
    const people = gm.serverId ? gm.people : undefined;
    if (!people) return;
    if (added.length === 0 && removed.length === 0) {
      // What an owner's or a moderator's device makes when it removed somebody who had no device here (`putOutPerson`). It cannot say
      // who, and a word beside it could be kept back, so every decision that was not carried out goes
      gm.clearedEpoch = Number(s.mls.epoch(utf8(groupId)));
      delete gm.spokenOf;
      const seats = new Set(this.leaves(s, groupId).map((l) => s.meta.verified[l.deviceId]?.userId ?? gm.owners?.[l.deviceId] ?? gm.seen?.devices[l.deviceId]));
      for (const id of Object.keys(people)) if (people[id].how === "approved" || !(people[id].how === "in" ? this.stands(s, groupId, id) : seats.has(id))) delete people[id];
      return;
    }
    // Whoever was approved is in with a device this one added for them. When another's commit brought it, that person's signed word says
    // whose it is (`hear`), and the decision is left as it is until then: a list alone can name somebody else's device
    for (const leaf of added) {
      const checked = s.meta.verified[leaf.deviceId];
      if (checked?.deviceKey === leaf.key) {
        const known = people[checked.userId];
        if (known?.how === "approved" && gm.placed?.[leaf.deviceId] === checked.userId && known.key === s.meta.pins[checked.userId]?.identityKey) people[checked.userId] = { key: known.key, how: "in" };
        if (known && known.key === s.meta.pins[checked.userId]?.identityKey) this.meet(s, gm, checked.userId, known.key);
        continue;
      }
      // Whose it is, by a signed list and not by the server's word alone: one that is called somebody else's, or that has gone again
      // since and is on no list of the server's, is looked for among those who were approved
      const approved = Object.keys(people).filter((id) => people[id].how === "approved");
      for (const userId of new Set([gm.seen?.devices[leaf.deviceId], ...approved])) {
        if (!userId || !people[userId]) continue;
        const listed = await this.listing(s, userId, leaf);
        if ((listed !== "now" && listed !== "before") || s.meta.logs[userId]?.identityKey !== people[userId].key) continue;
        this.meet(s, gm, userId, people[userId].key);
        // The identity somebody was let in with is the one to know them by from here on
        s.meta.pins[userId] ??= { identityKey: people[userId].key, verified: false, firstSeen: this.clock() };
        (gm.owners ??= bare())[leaf.deviceId] = userId;
        break;
      }
    }
    if (removed.length === 0) return;
    const signedOwner = (id: string) => s.meta.verified[id]?.userId ?? gm.owners?.[id];
    // Whose a device was that nobody this one can account for has named is the server's word, or that of a list that can name somebody
    // else's: it may have been the device of anybody who was approved, brought in by another's commit and taken out by a removal since. So
    // every decision not carried out here goes with it, and is asked about again
    const still = new Set(this.leaves(s, groupId).map((l) => signedOwner(l.deviceId)));
    if (removed.some((leaf) => !gm.placed?.[leaf.deviceId] && s.meta.verified[leaf.deviceId]?.userId !== s.meta.userId)) {
      // What somebody only told of had decided goes too, for whoever is not in the group: it would count once that person is let in (`saidBy`)
      for (const id of Object.keys(people)) if (people[id].how === "approved" || (people[id].how === "told" && !still.has(id))) delete people[id];
    }
    for (const leaf of removed) {
      const owners = new Set([signedOwner(leaf.deviceId) ?? gm.seen?.devices[leaf.deviceId], gm.placed?.[leaf.deviceId]]);
      delete gm.owners?.[leaf.deviceId];
      for (const owner of owners) {
        if (!owner) continue;
        // Whoever was let in is out with the last device that is surely theirs: one that only their own list claims keeps nobody in
        const decided = !!people[owner] && people[owner].how !== "told";
        if (decided ? this.stands(s, groupId, owner) : still.has(owner)) continue;
        delete people[owner];
        // Off a private channel's list they may be in the server still
        if (!gm.channelId) delete s.meta.known?.[gm.serverId!]?.[owner];
      }
    }
  }

  /** The other groups this device has had for the same whole server. */
  private besides(s: Session, groupId: string): [string, GroupMeta][] {
    const { serverId } = this.group(s, groupId);
    return Object.entries(s.meta.groups).filter(([id, g]) => id !== groupId && !!serverId && g.serverId === serverId && !g.channelId);
  }

  /** Those of `carried` whose removal may have gone through in the group before, which could not be read to its end (`behind`). */
  private doubtful(s: Session, groupId: string): Set<string> {
    const { carried } = this.group(s, groupId);
    if (!carried?.length) return new Set();
    const unread = this.besides(s, groupId).filter(([, g]) => g.behind);
    return new Set(carried.filter((id) => unread.some(([, g]) => g.removing?.includes(id))));
  }

  /**
   * The devices in the group of people this person removed (`putOutPerson`), and those of their own they removed: that has not gone
   * through. With `sure`, without those of people whose removal may have gone through before (`doubtful`): what may be taken out.
   */
  private unremoved(s: Session, groupId: string, { sure = false } = {}): string[] {
    const gm = this.group(s, groupId);
    if (!gm.removing?.length && !gm.dropped?.length) return [];
    const owner = (id: string) => s.meta.verified[id]?.userId ?? gm.owners?.[id] ?? gm.seen?.devices[id];
    const doubted = sure ? this.doubtful(s, groupId) : new Set<string>();
    const going = new Set(gm.removing?.filter((id) => !doubted.has(id)));
    return this.leaves(s, groupId).map((l) => l.deviceId).filter((id) => gm.dropped?.includes(id) || going.has(owner(id) ?? ""));
  }

  /** After a commit: whose removal by this person has gone through, with a commit that took them out or one that changes nobody. */
  private noteRemoved(s: Session, groupId: string, removed: Leaf[], nobody: boolean): void {
    const gm = this.group(s, groupId);
    if (!gm.removing?.length || (removed.length === 0 && !nobody)) return;
    const owner = (id: string) => s.meta.verified[id]?.userId ?? gm.owners?.[id] ?? gm.seen?.devices[id];
    const still = new Set(this.leaves(s, groupId).map((l) => owner(l.deviceId)));
    const out = new Set(removed.map((l) => owner(l.deviceId)));
    const done = gm.removing.filter((id) => !still.has(id) && ((nobody && !gm.carried?.includes(id)) || out.has(id)));
    gm.removing = gm.removing.filter((id) => !done.includes(id));
    gm.carried = gm.carried?.filter((id) => gm.removing!.includes(id));
    if (gm.channelId || done.length === 0) return;
    for (const [, g] of this.besides(s, groupId)) {
      // It is done with in the group before as well, which may not have been read to its end
      if (g.behind) g.removing = g.removing?.filter((id) => !done.includes(id));
      // This one was `behind`, and whatever read it now shows that nothing was left to carry into the group after it
      if (!gm.behind || !g.carried) continue;
      g.removing = g.removing?.filter((id) => !(done.includes(id) && g.carried!.includes(id)));
      g.carried = g.carried.filter((id) => !done.includes(id));
    }
  }

  /** The commit that changes nobody, for people this person removed who have no device in the group: tried again until the group has it. */
  private async sayRemoved(s: Session, groupId: string): Promise<void> {
    const gm = this.group(s, groupId);
    const unsaid = () => !!gm.removing?.some((id) => !gm.carried?.includes(id));
    if (!unsaid() || this.unremoved(s, groupId).length > 0) return;
    try {
      await this.commitLoop(s, groupId, async () => {
        if (!unsaid()) return null;
        const [commit] = readFrames(s.mls.commit(utf8(groupId)));
        return { commit, adds: [], removes: [] };
      });
    } catch (error) {
      // They are not in the group, so nothing waits for it
      if (!(error instanceof ApiError)) throw error;
    }
  }

  /**
   * Takes in what a signed message says about the group itself. In a server's: an `admit` message, whom an owner or a moderator has let
   * in and which server the group is of. It counts when it is signed with the identity of somebody who is in this device's own tree, whom
   * the server lists as an owner or a moderator, and was made since the last removal. How far depends on who signed. This person, or
   * somebody who is "in" here, lets people in. Somebody who was only found here ("told") makes the people they name no more than that:
   * they are written in front of, and nobody is added on it. The first word on which server it is counts from any of them. It lets nobody
   * in, and a false one takes a member who works with the server. In a group of no server: that somebody wrote in it as in a
   * conversation (`conversing`). Anything else is left as an ordinary message that says nothing.
   */
  private async hear(s: Session, groupId: string, epoch: number, plaintext: Uint8Array): Promise<void> {
    const gm = this.group(s, groupId);
    let envelope: ReturnType<typeof openEnvelope>;
    let body: Body;
    try {
      envelope = openEnvelope(plaintext);
      body = decodeBody(envelope.body);
    } catch (error) {
      if (error instanceof ProtocolError) return;
      throw error;
    }
    const by = envelope.userId;
    const signed = (key: string) => verify(fromB64u(key), DM_DOMAIN, signedBytes(groupId, envelope.body), envelope.signature);
    if (body.k !== "admit") {
      const conversation = (body.k === "msg" || body.k === "edit" || body.k === "del" || body.k === "react") && !body.ch;
      if (!conversation || gm.serverId || gm.named || gm.own || gm.joinedEpoch === 0 || gm.direct || gm.spoke?.[by] || by === s.meta.userId) return;
      try {
        const keys = await this.personKeys(s, by);
        if (keys && (await signed(keys.identityKey))) (gm.spoke ??= bare())[by] = keys.identityKey;
      } catch (error) {
        // Their next message shows it as well
        if (!(error instanceof IdentityError || error instanceof ApiError)) throw error;
      }
      return;
    }
    if (gm.own || gm.direct || !stillStands(body.epoch, epoch, gm)) return;
    // Said in this very group, and not in another that had its id
    const mark = this.mark(s, groupId);
    if (body.mark !== (body.epoch === epoch ? mark : gm.marks?.[body.epoch])) return;
    let seats = await this.seated(s, groupId);
    const key = seats.get(by);
    if (!key) return;
    // A device of this person's that they removed holds their identity still, and what it signs reads like a word of theirs: while one is
    // in the group, nothing said in their name counts here
    if (by === s.meta.userId && this.leaves(s, groupId).some((l) => gm.dropped?.includes(l.deviceId))) return;
    if (by !== s.meta.userId) {
      const admins = (await this.deps.api.group(groupId)).admins ?? [];
      if (!admins.includes(by) && !gm.seen?.admins.includes(by)) return;
    }
    // An identity that this device knows to be replaced says nothing any more, though a device that holds it is in the group
    if (by !== s.meta.userId && s.meta.logs[by] && s.meta.logs[by].identityKey !== key) return;
    if (!(await signed(key))) return;
    const place = this.placeOf(body.server, body.channel);
    if (!gm.named && (gm.welcomed || gm.claimed || !gm.serverId)) {
      gm.named = place;
      if (gm.serverId !== body.server || (gm.channelId ?? null) !== (body.channel ?? null)) {
        // The server had said another: what was decided or found here was for that one
        gm.serverId = body.server;
        gm.channelId = body.channel ?? null;
        gm.people = undefined;
      }
    }
    if (!gm.serverId || place !== this.placeOf(gm.serverId, gm.channelId)) return;
    const people = (await this.peopleOf(s, groupId))!;
    const met = s.meta.known?.[gm.serverId];
    // The readers of a private channel are people of its server
    const how = by === s.meta.userId ? "in" : people[by]?.key === key ? people[by].how : gm.channelId && met?.[by] === key ? "told" : null;
    if (how !== "in" && how !== "told") return;
    const now = this.deps.now?.() ?? Date.now();
    const at = Math.min(body.ts, now);
    if (by === s.meta.userId) {
      // This person let them in again on another device of theirs, after they had removed them here. A word that only says once more who is
      // in has no press with it, or an older one: that device has not heard of the removal
      const out = s.meta.putOut?.[gm.serverId];
      for (const { user, at: press } of body.people) {
        const since = out?.[user];
        if (gm.carried?.includes(user) && since !== undefined && press !== undefined && press > since && press <= now + CLOCKS_APART) this.letBack(s, gm.serverId, user);
      }
    }
    // While it is not known whether a removal went through, what is said of the person is kept, and nobody is added on it (`entering`)
    const doubted = this.doubtful(s, groupId);
    const named = body.people.filter((person) => person.user !== s.meta.userId && (!gm.removing?.includes(person.user) || doubted.has(person.user)));
    if (how === "in") {
      for (const person of named) await this.place(s, groupId, person.user, person.key, person.devices ?? []);
      seats = await this.seated(s, groupId);
    }
    for (const person of named) {
      const seat = seats.get(person.user);
      if (how === "in") people[person.user] = decide({ key: person.key, by, byKey: key, at }, this.stands(s, groupId, person.user) ? seat : undefined);
      else if (!people[person.user] || people[person.user].how === "told") {
        // Who said it is kept: it counts for more once this person has let them in here
        const known = people[person.user]?.key === person.key ? people[person.user] : { key: person.key, how: "told" as const };
        people[person.user] = { ...known, said: bare([...Object.entries(known.said ?? {}), [by, { key, at, devices: person.devices ?? [] }]]) };
      }
      if (seat === person.key && people[person.user].key === seat) this.meet(s, gm, person.user, seat);
    }
  }

  /**
   * The person at this device decided that whoever holds `identityKey` may be in the group: exactly the key they were shown. A key
   * log that names another by now throws `KeyChangedError`, and nothing is decided. A decision for a changed key replaces the one
   * this device had first seen. The others are told with `untold`, which people.ts sends.
   */
  approvePerson(groupId: string, userId: string, identityKey: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      this.alive(gm);
      const people = await this.peopleOf(s, groupId);
      if (!people) throw new Error("Only the group of a server is entered on a decision");
      // The person decided for the server on their screen, and the group may be another's
      if (!this.bound(gm)) throw new NotApprovedError(userId);
      await this.pinShown(s, userId, identityKey);
      let seats = await this.seated(s, groupId);
      // Into a group that holds a stranger nobody new is let in. The stranger can be: that is what the group waits for
      if (gm.fresh && seats.get(userId) !== identityKey && (await this.unverifiedMembers(s, groupId)).length > 0) throw new NotApprovedError(userId);
      const now = (id: string) => (this.stands(s, groupId, id) ? seats.get(id) : undefined);
      if (seats.get(userId) === identityKey) await this.place(s, groupId, userId, identityKey, this.uncontested(s, groupId, userId));
      people[userId] = decide({ key: identityKey, by: this.userId(s), byKey: toB64u((await this.identity(s)).publicKey), at: this.deps.now?.() ?? Date.now() }, now(userId));
      if (seats.get(userId) === identityKey) {
        this.meet(s, gm, userId, identityKey);
        const words = saidBy(people, userId, identityKey);
        for (const [id, word] of words) await this.place(s, groupId, id, word.key, word.devices);
        seats = await this.seated(s, groupId);
        for (const [id, { key, at }] of words) people[id] = decide({ key, by: userId, byKey: identityKey, at }, now(id));
      }
      this.letBack(s, gm.serverId!, userId);
      (gm.pressed ??= bare())[userId] = this.deps.now?.() ?? Date.now();
      if (gm.untold !== "everyone") gm.untold = [...new Set([...(gm.untold ?? []), userId])];
      await this.save(s);
    });
  }

  /** This person lets somebody in again: no removal of theirs from before is carried on, in a group that takes this one's place either. */
  private letBack(s: Session, serverId: string, userId: string): void {
    delete s.meta.putOut?.[serverId]?.[userId];
    for (const g of Object.values(s.meta.groups)) if (g.serverId === serverId) {
      g.removing = g.removing?.filter((id) => id !== userId);
      g.carried = g.carried?.filter((id) => id !== userId);
    }
  }

  /**
   * This person removes somebody: when, and no press of theirs from before is said again. A removal from before that a group could not be
   * read for (`behind`) is none of this one's: what that group shows once it is given does not end it.
   */
  private notePutOut(s: Session, serverId: string, userId: string): void {
    ((s.meta.putOut ??= bare())[serverId] ??= bare())[userId] = this.deps.now?.() ?? Date.now();
    for (const g of Object.values(s.meta.groups)) if (g.serverId === serverId) {
      delete g.pressed?.[userId];
      if (g.behind) g.removing = g.removing?.filter((id) => id !== userId);
    }
  }

  /**
   * The person at this device says they know somebody who is in the group: messages go out in front of that person again. It lets
   * nobody in, here or anywhere else.
   */
  recognisePerson(groupId: string, userId: string, identityKey: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const people = await this.peopleOf(s, groupId);
      if (!people) throw new Error("Only the people of a server's group are kept");
      await this.pinShown(s, userId, identityKey);
      if (people[userId]?.key !== identityKey) people[userId] = { key: identityKey, how: "told" };
      this.meet(s, this.group(s, groupId), userId, identityKey);
      await this.save(s);
    });
  }

  /** The key a person was shown on the screen is the one their log names now, and is taken as theirs. */
  private async pinShown(s: Session, userId: string, identityKey: string): Promise<void> {
    const keys = await this.personKeys(s, userId);
    if (!keys) throw new SetupRequiredError("That person has no identity yet");
    if (keys.identityKey !== identityKey) throw new KeyChangedError(userId);
    delete s.meta.asked?.[userId];
    if (s.meta.pins[userId]?.identityKey === identityKey) return;
    s.meta.pins[userId] = { identityKey, verified: false, firstSeen: this.deps.now?.() ?? Date.now() };
    for (const [id, v] of Object.entries(s.meta.verified)) if (v.userId === userId) delete s.meta.verified[id];
  }

  /**
   * Takes back a decision of this device that the server would not carry out, before anybody is told of it. Answers whether the group has
   * been told of one, or may have been (a page can close between the server's taking the word and the device's noting it): then the
   * others hold it as well, and only a removal ends it there (`putOutPerson`).
   */
  withdrawPerson(groupId: string, userId: string, { refused = false } = {}): Promise<boolean> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      const people = await this.peopleOf(s, groupId);
      const untold = Array.isArray(gm.untold) && gm.untold.includes(userId);
      const how = people?.[userId]?.how;
      const told = this.unsay(s, groupId, userId) || (how === "approved" && !untold) || (how !== "in" && !!gm.spokenOf?.includes(userId));
      delete gm.pressed?.[userId];
      // Kept in the same step, so that a page that closes now does not leave the others with it
      if (told && refused && people) {
        this.notePutOut(s, gm.serverId!, userId);
        gm.removing = [...new Set([...(gm.removing ?? []), userId])];
        gm.carried = gm.carried?.filter((id) => id !== userId);
        gm.spokenOf = gm.spokenOf?.filter((id) => id !== userId);
      }
      if (people?.[userId]?.how === "approved") delete people[userId];
      if (Array.isArray(gm.untold)) gm.untold = gm.untold.filter((id) => id !== userId);
      await this.save(s);
      return told;
    });
  }

  /**
   * Whom this person removed from the server, where that has not gone through in the group before, is somebody they removed in the one
   * that takes its place too: a word of somebody who has not heard of it makes them no member there.
   */
  private carryRemovals(s: Session, groupId: string): void {
    const gm = this.group(s, groupId);
    if (!gm.serverId || gm.channelId) return;
    const going = this.besides(s, groupId).flatMap(([, g]) => g.removing ?? []);
    if (going.length === 0) return;
    gm.removing = [...new Set([...(gm.removing ?? []), ...going])];
    gm.carried = [...new Set([...(gm.carried ?? []), ...going])];
  }

  /**
   * Reads the groups of servers in which a removal of this person's is still to go through, before it is carried anywhere: another device
   * may have carried it out since, and whoever was let in again after that is not to be removed once more. A group the server fails to
   * give is noted (`behind`) and read again before each message and each look of a call at its key; the removal holds those back
   * until then, so a server that never gives it gains nothing by that. A change this device refuses is the end of what it can read.
   */
  private async finishRemovals(s: Session, except?: string): Promise<void> {
    for (const [id, gm] of Object.entries(s.meta.groups)) {
      if (id === except || !gm.serverId || gm.channelId || !gm.removing?.length) continue;
      const doubted = gm.behind;
      let behind = false;
      try {
        if (!gm.removed) await this.pull(s, id);
      } catch (error) {
        if (!(error instanceof ApiError || error instanceof RefusedChangeError)) throw error;
        behind = error instanceof ApiError && !isGroupClosed(error);
      }
      if (behind) gm.behind = true;
      else delete gm.behind;
      if (doubted && !behind) this.settleDoubt(s, id);
    }
  }

  /**
   * A group that was `behind` has been read to its end. A removal that had gone through there is dropped as it is read (`noteRemoved`);
   * one that is left did not, and what others said of the person meanwhile makes them nobody in the groups after it.
   */
  private settleDoubt(s: Session, groupId: string): void {
    const gm = this.group(s, groupId);
    for (const [id, g] of this.besides(s, groupId)) {
      const still = this.doubtful(s, id);
      for (const x of g.carried ?? []) if (gm.removing?.includes(x) && !still.has(x)) delete g.people?.[x];
    }
    const reads = s.meta.reads?.[gm.serverId!];
    if (reads && reads !== groupId) delete gm.removing;
  }

  /**
   * Takes back the words in the outbox that would tell a group of a decision for this person: they go out with the next message or read
   * otherwise, whatever was decided since. The others they name are told again. Answers whether there were any: the server may have
   * taken one and not said so.
   */
  private unsay(s: Session, groupId: string, userId: string): boolean {
    const names = (item: OutboxItem) => {
      if (item.groupId !== groupId) return false;
      try {
        const body = decodeBody(openEnvelope(fromB64u(item.plaintext)).body);
        return body.k === "admit" && body.people.some((person) => person.user === userId);
      } catch (error) {
        // Not a message of the kind that says who was let in
        if (error instanceof ProtocolError) return false;
        throw error;
      }
    };
    const before = s.meta.outbox.length;
    s.meta.outbox = s.meta.outbox.filter((item) => !names(item));
    if (s.meta.outbox.length === before) return false;
    this.group(s, groupId).untold = "everyone";
    return true;
  }

  /**
   * The first half of a removal (`putOutPerson` is the second): kept on this device before the server is asked for anything, so that no
   * answer it holds back leaves a message or a call going on in front of the person.
   */
  keepRemoval(serverId: string, userId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const read = s.meta.reads?.[serverId];
      delete s.meta.known?.[serverId]?.[userId];
      this.notePutOut(s, serverId, userId);
      for (const [id, g] of Object.entries(s.meta.groups)) {
        if (g.serverId !== serverId || g.removed) continue;
        this.unsay(s, id, userId);
        g.spokenOf = g.spokenOf?.filter((x) => x !== userId);
        delete g.people?.[userId];
        if (Array.isArray(g.untold)) g.untold = g.untold.filter((x) => x !== userId);
        if (g.channelId || (read && read !== id)) continue;
        g.removing = [...new Set([...(g.removing ?? []), userId])];
        g.carried = g.carried?.filter((x) => x !== userId);
      }
      await this.save(s);
      this.deps.removing?.();
    });
  }

  /**
   * The person at this device removed somebody from the server. They and every decision about them are forgotten here at once,
   * whatever the server answers from here on, and a commit tells the other devices, which the server cannot leave out and have the
   * group go on: one that takes the person's devices out, or, for somebody who has none in the group, one that changes nobody. While it
   * has not gone through, this device sends nothing in front of them and tries again (`settleOwed`). The second kind
   * voids every decision not carried out yet (`noteChange`); this person's own about others stand here, and are said again. A private
   * channel's group forgets them on this device, and on the others when their devices leave it.
   */
  putOutPerson(groupId: string, userId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      this.alive(gm);
      const people = await this.peopleOf(s, groupId);
      if (!people) throw new Error("Only the people of a server's group are kept");
      const me = this.userId(s);
      const forget = () => {
        delete s.meta.known?.[gm.serverId!]?.[userId];
        for (const [id, g] of Object.entries(s.meta.groups)) {
          if (g.serverId !== gm.serverId || g.removed) continue;
          delete g.people?.[userId];
          if (Array.isArray(g.untold)) g.untold = g.untold.filter((x) => x !== userId);
          // Until it has gone through, nothing goes out in front of them (`unremoved`)
          if (id === groupId && !g.removing?.includes(userId)) g.removing = [...(g.removing ?? []), userId];
        }
      };
      const theirs = async () => {
        await this.checkLeaves(s, groupId, { departed: true });
        return this.leaves(s, groupId).map((l) => l.deviceId).filter((id) => (s.meta.verified[id]?.userId ?? gm.owners?.[id] ?? gm.seen?.devices[id]) === userId);
      };
      forget();
      await this.save(s);
      this.deps.removing?.();
      const wasIn = (await theirs()).length > 0;
      await this.pull(s, groupId);
      this.alive(gm);
      let mine: [string, KnownPeople[string]][] = [];
      await this.commitLoop(s, groupId, async () => {
        // What was read meanwhile may have named them again
        forget();
        const going = await theirs();
        // Another device took them out first, and everybody has read that
        if (going.length === 0 && wasIn) {
          gm.removing = gm.removing?.filter((id) => id !== userId);
          return null;
        }
        const roster = new Set((await this.deps.api.group(groupId)).devices.map((d) => d.deviceId));
        mine = Object.entries(people).filter(([, k]) => k.how === "approved" && k.by === me);
        const [commit] = readFrames(going.length > 0 ? s.mls.remove_members(utf8(groupId), putFrames(going.map(utf8))) : s.mls.commit(utf8(groupId)));
        return { commit, adds: [], removes: going.filter((id) => roster.has(id)) };
      });
      for (const [id, known] of mine) people[id] ??= known;
      if (gm.untold !== "everyone" && mine.length > 0) gm.untold = [...new Set([...(gm.untold ?? []), ...mine.map(([id]) => id)])];
      await this.save(s);
    }).finally(() => this.deps.removing?.());
  }

  /**
   * Lets go of what was decided about people who are not in the group and whom the server no longer lists as members (they left while the
   * group was broken): the server's word is enough for that. A decision still to be carried out goes the same way once the server
   * has called the person a member; before that it is kept, since the page's list may be from before the press. Whom the device has met
   * (`Meta.known`) stays: a list that leaves people out would otherwise make everybody in the next group new to it.
   */
  forgetAbsent(groupId: string, members: readonly string[]): Promise<void> {
    return this.txn("exclusive", async (s) => {
      const people = (await this.peopleOf(s, groupId)) ?? {};
      // Let in and not there yet, also by a word that counts only once its giver is let in here
      const waits = (k: KnownPeople[string]) => k.how === "approved" || !!k.said;
      const begun = Object.keys(people).filter((id) => waits(people[id]) && !people[id].listed && members.includes(id));
      for (const id of begun) people[id].listed = true;
      const gone = Object.keys(people).filter((id) => !members.includes(id) && (!waits(people[id]) || people[id].listed));
      if (begun.length === 0 && gone.length === 0) return;
      if (gone.length > 0) {
        const seats = await this.seated(s, groupId);
        for (const id of gone) if (!seats.has(id)) delete people[id];
      }
      await this.save(s);
    });
  }

  /** What an owner's or a moderator's device still has to tell the group about who is in it, and the epoch it is said in. */
  untold(groupId: string): Promise<{ epoch: number; mark: string; channelId: string | null; people: AdmittedPerson[] }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      const epoch = Number(s.mls.epoch(utf8(groupId)));
      const people = gm.untold && this.bound(gm) ? await this.peopleOf(s, groupId) : null;
      const mark = this.mark(s, groupId);
      if (!people) return { epoch, mark, channelId: gm.channelId ?? null, people: [] };
      const me = this.userId(s);
      const seats = await this.seated(s, groupId);
      // Only what this device could act on itself: who is in now, and this person's own decisions
      const holds = (id: string, k: KnownPeople[string]) => (k.how === "in" && seats.get(id) === k.key) || (k.how === "approved" && k.by === me);
      const said = Object.entries(people).filter(([id, k]) => holds(id, k) && (gm.untold === "everyone" || gm.untold!.includes(id)));
      // Whose each device is, too: the others have only the person's own list and the server's word for that
      const devices = (user: string) => this.leaves(s, groupId).map((l) => l.deviceId).filter((id) => (user === me ? id === s.meta.deviceId || s.meta.verified[id]?.userId === me : gm.placed?.[id] === user));
      // Noted before the word leaves, since the page can close before its arrival is (`told`)
      gm.spokenOf = [...new Set([...(gm.spokenOf ?? []), ...said.map(([id]) => id)])];
      await this.save(s);
      const pressed = (user: string) => (gm.pressed?.[user] === undefined ? {} : { at: gm.pressed[user] });
      return { epoch, mark, channelId: gm.channelId ?? null, people: [[me, seats.get(me)!] as const, ...said.map(([id, k]) => [id, k.key] as const)].map(([user, key]) => ({ user, key, devices: devices(user).slice(0, MAX_NAMED_DEVICES), ...pressed(user) })) };
    });
  }

  /** The group has been told. */
  told(groupId: string): Promise<void> {
    return this.txn("exclusive", async (s) => {
      delete this.group(s, groupId).untold;
      await this.save(s);
    });
  }

  /**
   * Whether the group is of this server. The server says which group is whose: the first word is kept, so a group of one server is
   * never written to as another's.
   */
  belongsTo(groupId: string, serverId: string): Promise<boolean> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      const unread = gm.serverId === null;
      const belongs = this.adopt(gm, serverId);
      if (unread && belongs) await this.save(s);
      return belongs;
    });
  }

  /** Whether a member has signed for which server the group is of; until then nobody is added to it, and nobody is asked about. */
  boundTo(groupId: string): Promise<boolean> {
    return this.txn("shared", async (s) => this.bound(this.group(s, groupId)));
  }

  /**
   * A group whose server could not be read when this device was welcomed into it takes the one it is said to be of now, for as long as no
   * member has signed for another. One that this device made for no server (it was there from epoch 0) takes none, and neither does one
   * that is a conversation: whoever is in it was never let into a server.
   */
  private adopt(gm: GroupMeta, serverId: string): boolean {
    if (gm.serverId === null && gm.joinedEpoch > 0 && !gm.own && !gm.direct && !gm.named) {
      gm.serverId = serverId;
      gm.claimed = true;
    }
    return gm.serverId === serverId;
  }

  /**
   * Who is in a server's group, from this device's own tree: this person first. `held` says that nothing is sent to the group for now,
   * because it took the place of one this device knew and holds somebody it does not know. `removing` counts the people this person
   * removed whose devices are in it still, which holds everything back as well, and so does a device of their own they removed (`dropping`).
   */
  inside(groupId: string): Promise<{ people: PersonInside[]; held: boolean; removing: number; dropping: boolean }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      if (gm.removed) return { people: [], held: false, removing: 0, dropping: false };
      const known = (await this.peopleOf(s, groupId)) ?? {};
      const bad = new Set(await this.checkLeaves(s, groupId, { departed: true }));
      const strange = gm.fresh ? await this.unverifiedMembers(s, groupId) : [];
      const me = this.userId(s);
      const seats = await this.seated(s, groupId);
      const rows = new Map<string, PersonInside>([[me, { userId: me, key: seats.get(me)!, devices: 0, state: "known" }]]);
      const owners = bad.size > 0 ? new Map((await this.deps.api.group(groupId)).devices.map((d) => [d.deviceId, d.userId])) : new Map<string, string>();
      for (const { deviceId } of this.leaves(s, groupId)) {
        let userId: string | null = deviceId === s.meta.deviceId && !bad.has(deviceId) ? me : (s.meta.verified[deviceId]?.userId ?? null);
        let row: PersonInside;
        if (userId && !bad.has(deviceId)) {
          const key = userId === me ? seats.get(me)! : s.meta.pins[userId].identityKey;
          row = { userId, key, devices: 0, state: userId === me || known[userId]?.key === key ? "known" : "unapproved" };
        } else {
          // A changed identity is the one case where the person is worth naming: the log names a key this device was not first shown
          userId = owners.get(deviceId) ?? null;
          const now = userId ? s.meta.logs[userId]?.identityKey : undefined;
          const changed = !!userId && userId !== me && !!now && !!s.meta.pins[userId] && s.meta.pins[userId].identityKey !== now;
          row = changed ? { userId, key: now, devices: 0, state: "changed" } : { userId: null, key: null, devices: 0, state: "unchecked" };
        }
        const at = `${row.userId ?? ""}/${row.key ?? ""}`;
        const id = row.userId === me ? me : at;
        rows.set(id, { ...(rows.get(id) ?? row), devices: (rows.get(id)?.devices ?? 0) + 1 });
      }
      const left = this.unremoved(s, groupId);
      const unremoved = new Set(left.filter((id) => !gm.dropped?.includes(id)).map((id) => s.meta.verified[id]?.userId ?? gm.owners?.[id] ?? gm.seen?.devices[id]));
      return { people: [...rows.values()], held: strange.length > 0, removing: unremoved.size, dropping: left.some((id) => gm.dropped?.includes(id)) };
    });
  }

  /**
   * What an owner's or a moderator's screen needs to ask about a person: the identity key their log names now, whether it is another
   * than this device first saw, whether they may enter without being asked about, and whether this device met them with that identity in
   * a group of the server before (`Meta.known`), which is for the screen. `found` says that they are in the group with that identity, and
   * that this device only found them there. Null for a person with no identity, or whose
   * log is not given to this one. Nothing of theirs is taken for good.
   */
  applicant(groupId: string, userId: string): Promise<{ key: string; changed: boolean; may: boolean; before: boolean; found: boolean } | null> {
    return this.txn("exclusive", async (s) => {
      let keys;
      try {
        keys = await this.personKeys(s, userId);
      } catch (error) {
        if (error instanceof IdentityError || (error instanceof ApiError && error.status === 404)) return null;
        throw error;
      }
      if (!keys) return null;
      // Whoever was never pinned is held against what this person was shown before: they may be comparing those digits right now
      const shown = ((s.meta.asked ??= bare())[userId] ??= keys.identityKey);
      const changed = shown !== keys.identityKey || (s.meta.pins[userId]?.identityKey ?? shown) !== keys.identityKey;
      const may = !changed && (await this.entering(s, groupId, userId).then(() => true, (error) => {
        if (error instanceof NotApprovedError || error instanceof KeyChangedError) return false;
        throw error;
      }));
      await this.save(s);
      const gm = this.group(s, groupId);
      const known = gm.people?.[userId];
      const found = !changed && known?.how === "told" && known.key === keys.identityKey && (await this.seated(s, groupId)).get(userId) === known.key;
      return { key: keys.identityKey, changed, may, found, before: !changed && !!gm.serverId && s.meta.known?.[gm.serverId]?.[userId] === keys.identityKey };
    });
  }

  private shorts = new Map<string, string>();
  /** The short form of an identity, for two people to compare (identity.ts). Made once for each key: it is slow on purpose. */
  async shortOf(userId: string, identityKey: string): Promise<string> {
    const at = `${userId}/${identityKey}`;
    const short = this.shorts.get(at) ?? (await shortIdentity(userId, fromB64u(identityKey)));
    this.shorts.set(at, short);
    return short;
  }
  /** This person's own identity key. */
  ownIdentity(): Promise<{ userId: string; key: string }> {
    return this.txn("shared", async (s) => ({ userId: this.userId(s), key: toB64u((await this.identity(s)).publicKey) }));
  }

  /**
   * The devices in a group of named people that are nobody's of theirs. A signed list can stand behind a device and the device still be
   * a third person's, whom the server put there: the two people of a conversation, or a person alone, are who this device says they are.
   */
  private async strangers(s: Session, groupId: string, people: string[]): Promise<string[]> {
    const bad = await this.unverifiedMembers(s, groupId);
    const theirs = (id: string) => id === s.meta.deviceId || people.includes(s.meta.verified[id]?.userId ?? "");
    return [...new Set([...bad, ...this.unremoved(s, groupId), ...readFrames(s.mls.members(utf8(groupId))).map(text).filter((id) => !theirs(id))])];
  }

  private remember(gm: GroupMeta, state: GroupState) {
    gm.seen = { admins: state.admins ?? [], devices: bare(state.devices.map((d) => [d.deviceId, d.userId] as const)) };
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
        const gm = this.group(s, groupId);
        const seen = gm.seen;
        const why = await refusalOf(change, {
          epoch,
          state,
          me: s.meta.userId,
          tree: readFrames(s.mls.members(gid)).map(text),
          seenAdmins: seen?.admins ?? [],
          known: [...new Set([...Object.keys(gm.people ?? {}), ...Object.keys(s.meta.known?.[gm.serverId ?? ""] ?? {})])],
          ownerOf: (id) => rows.get(id) ?? seen?.devices[id] ?? s.meta.verified[id]?.userId,
          listing: (userId, leaf) => this.listing(s, userId, leaf),
        });
        if (why) throw new RefusedChangeError(groupId, why);
        // Whose the devices are that it adds and takes out, for `noteChange`; the owners and moderators seen before still count
        gm.seen = { admins: seen?.admins ?? [], devices: bare([...Object.entries(seen?.devices ?? {}), ...rows]) };
      }
      await this.applyCommit(s, groupId, false, () => void s.mls.merge_staged());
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
        await this.applyCommit(s, groupId, true, () => void s.mls.merge_pending(gid));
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

  /** Whether everybody whose devices a commit adds may still be added, by what this device knows now: it can have been made long ago. */
  private async stillLetIn(s: Session, groupId: string, commit: CommitBody): Promise<boolean> {
    try {
      for (const userId of new Set(commit.adds.flatMap((a) => s.meta.verified[a.deviceId]?.userId ?? []))) await this.entering(s, groupId, userId);
      return true;
    } catch (error) {
      if (error instanceof NotApprovedError || error instanceof KeyChangedError || error instanceof IdentityError || error instanceof SetupRequiredError) return false;
      throw error;
    }
  }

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
    } else if (!(await this.stillLetIn(s, groupId, pending))) {
      mine = false;
    } else {
      try {
        mine = (await this.deps.api.postCommit(groupId, pending)).ok;
      } catch (error) {
        // Refused for want of room it is not stored either, and holding on to it would stop every read of the group
        if (!isGroupClosed(error) && !isStorageRefusal(error)) throw error;
        mine = false;
      }
    }
    if (mine) await this.applyCommit(s, groupId, true, () => void s.mls.merge_pending(gid));
    else s.mls.discard_pending(gid);
    gm.pending = undefined;
    await this.save(s);
  }

  /** Opens one message of the group in the device's epoch, into the inbox; a commit's epoch is taken before this. */
  private async take(s: Session, m: { groupId: string; seq: number; epoch: number; ciphertext: string; createdAt?: string }): Promise<void> {
    const { groupId, seq, epoch } = m;
    const at = serverTime(m.createdAt);
    let said: Uint8Array | null = null;
    try {
      const out = s.mls.process(utf8(groupId), fromB64u(m.ciphertext));
      if (out[0] === KIND.application) {
        said = out.subarray(1);
        s.meta.inbox.push({ groupId, seq, epoch, at, data: toB64u(said) });
      }
      // A commit is taken from the group's commits only, where the server's rules and this device's are held to it
      if (out[0] === KIND.commit || out[0] === KIND.removed) {
        s.mls.discard_staged();
        throw new Error("A change to the group that came as a message was not applied");
      }
    } catch (error) {
      s.meta.inbox.push({ groupId, seq, epoch, data: null, error: error instanceof Error ? error.message : String(error) });
    }
    // Here and not with the other messages: who was let in counts from its place among the commits
    if (said) await this.hear(s, groupId, epoch, said);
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
      // Before anything new is taken in: who is in the group now is what the changes to come are held against
      await this.peopleOf(s, groupId);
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
          if (kind === KIND.removed) {
            gm.last = here + 1;
            gm.removed = true;
          }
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
          await this.take(s, { groupId, ...m });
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
    const gm = this.group(s, groupId);
    gm.last ??= Number(s.mls.epoch(utf8(groupId)));
    gm.removed = true;
    await this.save(s);
    return true;
  }

  /**
   * Sends the messages waiting in the outbox of the group. A message the server's rules refuse is taken out, or it would stand in
   * front of everything after it; one the caller was told is waiting stays and goes on waiting. With no room at the server nothing more is
   * tried, and only `sending` is taken out. The refusal is thrown only for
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
        // What waited for a group that is another server's goes nowhere
        if (item.serverId && gm.serverId !== item.serverId) {
          s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
          await this.save(s);
          break;
        }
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
          if (isStorageRefusal(error)) {
            // What comes after would be refused as well. What waits goes on waiting; the message the caller is in the middle of is dropped,
            // since they are told that it did not go and send it again themselves
            if (!sending) return sentAt;
            s.meta.outbox = s.meta.outbox.filter((o) => o.clientId !== sending);
            await this.save(s);
            throw new PostRefusedError((error as ApiError).body.error ?? "The message could not be saved");
          }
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
        // The group moved on while this was made: catch up, then seal it again in the new epoch. Whoever that brought in is looked at as
        // before the first time (`send`), and what may not go to them waits or is refused
        item.ciphertext = undefined;
        await this.pull(s, groupId);
        this.alive(gm);
        if (!item.people) {
          const waits = await this.settleRemovals(s, groupId);
          const bad = waits ? [] : await this.unverifiedMembers(s, groupId);
          if (!waits) gm.unverified = bad;
          if (waits || bad.length > 0) {
            if (waits) item.waiting = true;
            else if (item.clientId === sending) s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
            await this.save(s);
            if (!waits && item.clientId === sending) throw new UnverifiedDeviceError(bad);
            // Nothing after it goes before it, and nothing of it would go to this group either
            if (sending) for (const o of s.meta.outbox) if (o.clientId === sending) o.waiting = true;
            await this.save(s);
            return undefined;
          }
        }
      }
    }
    return sentAt;
  }

  // ---- messages ----

  /**
   * Seals a message for the group and sends it. Sending the same `clientId` again stores nothing new. `serverId` is the server it is
   * written for: catching up can show that the group is another's (`hear`), and then it is not sent.
   */
  send(groupId: string, plaintext: Uint8Array, notify: string[] = [], people?: string[], serverId?: string): Promise<{ clientId: string; seq: number; at?: number; queued?: boolean }> {
    return this.txn("exclusive", async (s) => {
      const gm = this.group(s, groupId);
      this.alive(gm);
      const clientId = this.uuid();
      const item: OutboxItem = { groupId, clientId, plaintext: toB64u(plaintext), ...(notify.length ? { notify } : {}), ...(people ? { people } : {}), ...(serverId ? { serverId } : {}) };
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
      if (serverId && gm.serverId !== serverId) {
        s.meta.outbox = s.meta.outbox.filter((o) => o !== item);
        await this.save(s);
        throw new Error("The group is another server's");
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
      if (item.waiting) return { clientId, seq: 0, queued: true };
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
      // Null when it could not be found out: then nothing goes out either
      const bad = gm.removed ? null : await this.unverifiedMembers(s, groupId).catch(() => null);
      if (bad) gm.unverified = bad;
      await this.save(s);
      // What is waiting in the outbox goes only to a group every device of which is certified and that owes no removal still to be made.
      if (bad?.length === 0 && !waits) await this.drain(s, groupId);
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
      await this.take(s, message);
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
