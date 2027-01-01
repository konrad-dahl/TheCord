import type { ContactStatus, Delivered, DeviceState, GroupSummary, OwnDevice, Received } from "./engine";
import type { ConversationView, ExportDocument, MessageView, ReportEvidence, SearchHit } from "./dm";
import type { FileRef } from "./dm-protocol";
import type { ChannelMessageView, ChannelSearchHit, OpenResult, ServerUnread } from "./channels";
import type { BuildPin, BuildWarning } from "./builds";
import type { BuildsMethod, ChannelMethod, DmMethod, NamesMethod, PeopleMethod } from "./rpc";
import type { Applicant, ShownPerson } from "./people";
import type { ListedChannel, NamedChannel, NameKind, Resealed, SealedList, SwitchNames } from "./names";
import type { VoiceEpochKey } from "@/lib/voice/types";
import { E2eeDisabledError, requireE2ee } from "./flag";
import type { Reply, Request } from "./rpc";

export { E2eeDisabledError };

export interface OpenOptions {
  /** The switch: what the server says `E2EE_ENABLED` is. Off, nothing is started. */
  enabled: boolean;
  /** Names this person's device state in the browser (a user id): two profiles never share a record. */
  profile: string;
  /** Where the routes are (default `/api/e2ee`). */
  apiBase?: string;
  /** For tests: makes the worker. */
  createWorker?: () => Worker;
}

export class E2eeRemoteError extends Error {
  constructor(
    name: string,
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = name;
  }
}

/**
 * The page's side: a thin handle on the worker. Every method is a request to the worker, which does the work under the
 * profile's lock. Another tab that opens the same profile gets its own worker and the same stored state.
 */
export class E2eeClient {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(
    private worker: Worker,
    public readonly deviceId: string,
    public readonly state: DeviceState,
  ) {
    worker.onmessage = (event: MessageEvent<Reply>) => this.reply(event.data);
  }

  /** The only way in. Throws `E2eeDisabledError` before it makes a worker when the switch is off. */
  static async open(options: OpenOptions): Promise<E2eeClient> {
    requireE2ee(options.enabled);
    const worker = options.createWorker ? options.createWorker() : new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const early = new E2eeClient(worker, "", "setup");
    try {
      await early.call({ method: "start", args: [{ enabled: options.enabled, profile: options.profile, apiBase: options.apiBase }] });
      const { deviceId, state } = (await early.call({ method: "open", args: [] })) as { deviceId: string; state: DeviceState };
      return Object.assign(early, { deviceId, state });
    } catch (error) {
      worker.terminate();
      throw error;
    }
  }

  private reply(reply: Reply) {
    const w = this.waiting.get(reply.id);
    if (!w) return;
    this.waiting.delete(reply.id);
    if (reply.ok) w.resolve(reply.value);
    else w.reject(new E2eeRemoteError(reply.error?.name ?? "Error", reply.error?.message ?? "", reply.error?.status));
  }

  private call(request: Omit<Request, "id">): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...request, id });
    });
  }

  close() {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.reject(new Error("closed"));
    this.waiting.clear();
  }

  /**
   * The direct messages (D-0423): every call is answered by the worker, where the keys and the decrypted messages are. The server
   * is told ciphertext only. See src/lib/e2ee/dm.ts.
   */
  readonly dm = {
    /** Makes the conversation encrypted or joins it; `joined` is false until another device adds this one. */
    open: (conversationId: string, otherUserId: string) => this.callDm("open", conversationId, otherUserId) as Promise<{ groupId: string; joined: boolean }>,
    /** After a device of this person was certified: adds it (and the other person's new devices) to every conversation and republishes the read markers. */
    syncDevices: () => this.callDm("syncDevices") as Promise<{ added: string[] }>,
    conversations: () => this.callDm("conversations") as Promise<ConversationView[]>,
    /** Fetches and opens what a conversation holds (call it on a `e2ee.message` event, or when the person opens the conversation). */
    receive: (conversationId: string) => this.callDm("receive", conversationId) as Promise<{ messages: MessageView[]; changes: number; rejected: number }>,
    receiveMarkers: () => this.callDm("receiveMarkers") as Promise<{ markers: Record<string, number> }>,
    /** Takes in a message the stream carried, when it is of the group of the person's own devices; answers whether it was. */
    deliverMarkers: (message: Delivered) => this.callDm("deliverMarkers", message) as Promise<boolean>,
    send: (conversationId: string, input: { text: string; replyTo?: string; files?: FileRef[] }) => this.callDm("send", conversationId, input) as Promise<MessageView>,
    edit: (conversationId: string, messageId: string, text: string) => this.callDm("edit", conversationId, messageId, text) as Promise<void>,
    remove: (conversationId: string, messageId: string) => this.callDm("remove", conversationId, messageId) as Promise<void>,
    react: (conversationId: string, messageId: string, emoji: string, on = true) => this.callDm("react", conversationId, messageId, emoji, on) as Promise<void>,
    attach: (conversationId: string, name: string, type: string, data: Uint8Array) => this.callDm("attach", conversationId, name, type, data) as Promise<FileRef>,
    download: (conversationId: string, messageId: string, index: number) => this.callDm("download", conversationId, messageId, index) as Promise<{ name: string; type: string; data: Uint8Array }>,
    messages: (conversationId: string, options?: { before?: string; limit?: number }) => this.callDm("messages", conversationId, options) as Promise<MessageView[]>,
    markRead: (conversationId: string, seq?: number) => this.callDm("markRead", conversationId, seq) as Promise<number>,
    markers: () => this.callDm("markers") as Promise<Record<string, number>>,
    search: (query: string, options?: { conversationId?: string; limit?: number }) => this.callDm("search", query, options) as Promise<SearchHit[]>,
    exportAll: () => this.callDm("exportAll") as Promise<ExportDocument>,
    /** What a report of the other person's message carries: the message as they signed it and their key log (see `POST /api/reports`, kind `e2eeMessage`). */
    reportEvidence: (conversationId: string, messageId: string) => this.callDm("reportEvidence", conversationId, messageId) as Promise<ReportEvidence>,
    /** On a new device of the person (already added to their own group): asks their other devices for the history. Nothing is sent until one approves. */
    requestHistory: () => this.callDm("requestHistory") as Promise<{ id: string }>,
    /** On a device that holds the history: the requests of the person's other devices that wait for an answer. */
    historyRequests: () => this.callDm("historyRequests") as Promise<{ id: string; deviceId: string; at: number }[]>,
    /** The person approved a request on this device: builds the bundle, seals it in pieces and sends it to the asking device. */
    approveHistory: (requestId: string) => this.callDm("approveHistory", requestId) as Promise<{ conversations: number; messages: number; pieces: number }>,
    /** On the new device: takes in the answer, if one came. */
    receiveHistory: () => this.callDm("receiveHistory") as Promise<{ imported: boolean; conversations: number; messages: number }>,
  };

  /** The sealed names of a server on end-to-end encryption (D-0423): every call is answered by the worker, where the name key is. See src/lib/e2ee/names.ts. */
  readonly names = {
    hasKey: (serverId: string) => this.callNames("hasKey", serverId) as Promise<boolean>,
    keyUnsent: (serverId: string) => this.callNames("keyUnsent", serverId) as Promise<boolean>,
    /** Whether this device has opened a sealed name of this server: what a server that sends a readable one is held against. */
    wasSealed: (serverId: string) => this.callNames("wasSealed", serverId) as Promise<boolean>,
    createKey: (serverId: string) => this.callNames("createKey", serverId) as Promise<number>,
    replaceLostKey: (serverId: string, sealed: SealedList) => this.callNames("replaceLostKey", serverId, sealed) as Promise<number>,
    rotateKey: (serverId: string) => this.callNames("rotateKey", serverId) as Promise<number>,
    rotateIfDue: (groupId: string, serverId: string) => this.callNames("rotateIfDue", groupId, serverId) as Promise<boolean>,
    resealDue: (serverId: string) => this.callNames("resealDue", serverId) as Promise<boolean>,
    reseal: (serverId: string, sealed: SealedList) => this.callNames("reseal", serverId, sealed) as Promise<Resealed>,
    markResealed: (serverId: string, version: number) => this.callNames("markResealed", serverId, version) as Promise<void>,
    seal: (serverId: string, kind: NameKind, id: string, name: string) => this.callNames("seal", serverId, kind, id, name) as Promise<string>,
    /** What the owner sends with the switch: the server's name and each channel's name, sealed. */
    switchNames: (server: { id: string; name: string }, channels: { id: string; name: string }[]) => this.callNames("switchNames", server, channels) as Promise<SwitchNames>,
    serverName: (serverId: string, nameSealed: string | null | undefined) => this.callNames("serverName", serverId, nameSealed) as Promise<string | null>,
    channelNames: <T extends ListedChannel>(serverId: string, channels: T[]) => this.callNames("channelNames", serverId, channels) as Promise<NamedChannel<T>[]>,
    searchChannels: <T extends ListedChannel>(serverId: string, channels: T[], query: string) => this.callNames("searchChannels", serverId, channels, query) as Promise<T[]>,
    /** The card of an invite link and the key that goes in the link; the name key itself stays in the worker. */
    inviteCard: (serverId: string, nameSealed: string) => this.callNames("inviteCard", serverId, nameSealed) as Promise<{ preview: string; key: string } | null>,
    inviteKey: (serverId: string, preview: string, nameSealed: string) => this.callNames("inviteKey", serverId, preview, nameSealed) as Promise<{ key: string | null; named: boolean }>,
    publishKey: (groupId: string, serverId: string) => this.callNames("publishKey", groupId, serverId) as Promise<{ version: number }>,
    receiveKeys: (groupId: string, serverId: string, options?: { held?: boolean }) => this.callNames("receiveKeys", groupId, serverId, options) as Promise<{ versions: number[] }>,
  };

  /** The builds the server's members run (src/lib/e2ee/builds.ts): this client's pinned build goes into the group, theirs are compared with it. */
  readonly builds = {
    publish: (groupId: string, pin: BuildPin) => this.callBuilds("publish", groupId, pin) as Promise<void>,
    warnings: (serverId: string, mine: BuildPin | null) => this.callBuilds("warnings", serverId, mine) as Promise<BuildWarning[]>,
  };

  /** Who is in a server's group, who asks to be, and the press that lets somebody in (src/lib/e2ee/people.ts). */
  readonly people = {
    /** The short form of this person's own identity, to read out to whoever lets them in. */
    mine: () => this.callPeople("mine") as Promise<string>,
    /**
     * From this device's own tree. `held`: nothing is sent, because the group took the place of the one known and holds somebody unknown.
     * `removing`: how many people this person removed have a device in it still, which holds everything back as well.
     */
    inside: (serverId: string, options?: { shorts?: boolean }) => this.callPeople("inside", serverId, options) as Promise<{ people: ShownPerson[]; held: boolean; removing: number; dropping: boolean }>,
    /** Whom an owner or a moderator has to decide about. */
    waiting: (serverId: string, asked: { requests?: string[]; members?: string[]; owner?: string }) => this.callPeople("waiting", serverId, asked) as Promise<Applicant[]>,
    /** Decides for the identity key that was shown, and for no other. */
    approve: (serverId: string, userId: string, key: string) => this.callPeople("approve", serverId, userId, key) as Promise<void>,
    withdraw: (serverId: string, userId: string) => this.callPeople("withdraw", serverId, userId) as Promise<void>,
    /** Refuses somebody who asks to join: whatever was decided for them before is taken back, on the other devices too. */
    refuse: (serverId: string, userId: string) => this.callPeople("refuse", serverId, userId) as Promise<void>,
    /** The server has taken the refusal: somebody whom an earlier press had brought in already is taken out. */
    refused: (serverId: string, userId: string) => this.callPeople("refused", serverId, userId) as Promise<void>,
    recognise: (serverId: string, userId: string, key: string) => this.callPeople("recognise", serverId, userId, key) as Promise<void>,
    /** One press for a list of people that was shown with their identities. */
    putOut: (serverId: string, userId: string) => this.callPeople("putOut", serverId, userId) as Promise<void>,
    /** Tells the group of the decision and adds the person's devices. */
    carryOut: (serverId: string, userId: string) => this.callPeople("carryOut", serverId, userId) as Promise<{ inside: boolean }>,
  };

  private callPeople(method: PeopleMethod, ...args: unknown[]): Promise<unknown> {
    return this.call({ method: `people.${method}`, args });
  }

  private callBuilds(method: BuildsMethod, ...args: unknown[]): Promise<unknown> {
    return this.call({ method: `builds.${method}`, args });
  }

  private callNames(method: NamesMethod, ...args: unknown[]): Promise<unknown> {
    return this.call({ method: `names.${method}`, args });
  }

  private callDm(method: DmMethod, ...args: unknown[]): Promise<unknown> {
    return this.call({ method: `dm.${method}`, args });
  }

  /**
   * The messages of a server's channels, public ones included (D-0423): the server's one group carries them and every call is
   * answered by the worker, where the keys and the decrypted messages are. See src/lib/e2ee/channels.ts.
   */
  readonly channels = {
    /** Makes the server's group (an owner or a moderator's device) or asks into it, and adds the members' devices that are missing. */
    open: (serverId: string, options?: { members?: string[]; closed?: string[]; made?: boolean }) => this.callChannels("open", serverId, options) as Promise<OpenResult>,
    /** Whether the group this device reads the server from has been restarted since. */
    replaced: (serverId: string) => this.callChannels("replaced", serverId) as Promise<boolean>,
    /** Admits the devices that asked into the group (call it on `e2ee.join.requested`). */
    admit: (serverId: string) => this.callChannels("admit", serverId) as Promise<{ added: string[] }>,
    syncDevices: (serverId: string, members: string[]) => this.callChannels("syncDevices", serverId, members) as Promise<{ skipped: string[] }>,
    /** Fetches and opens what the group holds (on a `e2ee.message` event, or when a channel is opened); answers the channels that changed. */
    receive: (serverId: string, options?: { closed?: string[]; held?: boolean; keep?: boolean; roles?: Record<string, string> }) => this.callChannels("receive", serverId, options) as Promise<{ channels: string[]; changes: number; rejected: number; behind?: boolean }>,
    send: (serverId: string, channelId: string, input: { text: string; replyTo?: string; files?: FileRef[] }) =>
      this.callChannels("send", serverId, channelId, input) as Promise<{ message: ChannelMessageView | null; queued: boolean }>,
    edit: (serverId: string, channelId: string, messageId: string, text: string) => this.callChannels("edit", serverId, channelId, messageId, text) as Promise<{ queued: boolean }>,
    remove: (serverId: string, channelId: string, messageId: string, roles?: Record<string, string>) => this.callChannels("remove", serverId, channelId, messageId, roles) as Promise<{ queued: boolean }>,
    react: (serverId: string, channelId: string, messageId: string, emoji: string, on = true) => this.callChannels("react", serverId, channelId, messageId, emoji, on) as Promise<{ queued: boolean }>,
    attach: (serverId: string, channelId: string, name: string, type: string, data: Uint8Array) => this.callChannels("attach", serverId, channelId, name, type, data) as Promise<FileRef>,
    download: (serverId: string, messageId: string, index: number) => this.callChannels("download", serverId, messageId, index) as Promise<{ name: string; type: string; data: Uint8Array }>,
    messages: (serverId: string, channelId: string, options?: { before?: string; limit?: number }) => this.callChannels("messages", serverId, channelId, options) as Promise<ChannelMessageView[]>,
    unread: (serverId: string, options?: { readable?: string[]; held?: boolean }) => this.callChannels("unread", serverId, options) as Promise<ServerUnread>,
    markRead: (serverId: string, channelId: string, seq?: number) => this.callChannels("markRead", serverId, channelId, seq) as Promise<number>,
    search: (serverId: string, query: string, options?: { channelId?: string; readable?: string[]; limit?: number }) => this.callChannels("search", serverId, query, options) as Promise<ChannelSearchHit[]>,
    mentions: (serverId: string, options?: { channelId?: string; readable?: string[]; limit?: number }) => this.callChannels("mentions", serverId, options) as Promise<ChannelMessageView[]>,
  };

  private callChannels(method: ChannelMethod, ...args: unknown[]): Promise<unknown> {
    return this.call({ method: `channels.${method}`, args });
  }

  /** Opens the device again and answers where it stands now: "setup", "enrol", "pending", "removed" or "ready". */
  async refresh(): Promise<{ deviceId: string; state: DeviceState }> {
    const reply = (await this.call({ method: "open", args: [] })) as { deviceId: string; state: DeviceState };
    return Object.assign(this, reply) as unknown as { deviceId: string; state: DeviceState };
  }

  // ---- the first device ----
  /** Makes the identity and a recovery key for it and answers the key to show. Nothing is stored until `completeSetup`. */
  beginSetup() {
    return this.call({ method: "beginSetup", args: [] }) as Promise<{ recoveryKey: string }>;
  }
  /** Finishes the set-up; `acknowledged` must be true (the person confirmed that losing every device and the key loses the history). */
  completeSetup(acknowledged: boolean) {
    return this.call({ method: "completeSetup", args: [{ acknowledged }] }) as Promise<{ deviceId: string }>;
  }
  recoveryStatus() {
    return this.call({ method: "recoveryStatus", args: [] }) as Promise<{ enrolled: boolean; acknowledgedAt: string | null; lockedUntil: string | null; passkeys: { passkeyId: string; credentialId: string }[] }>;
  }
  rotateRecoveryKey(acknowledged: boolean) {
    return this.call({ method: "rotateRecoveryKey", args: [{ acknowledged }] }) as Promise<{ recoveryKey: string }>;
  }
  /** A passkey's PRF output (from the page) and the recovery key, typed again, let that passkey unlock the recovery. */
  addPasskeyUnlock(passkey: { passkeyId: string; credentialId: string; prfOutput: Uint8Array }, recoveryKey: string) {
    return this.call({ method: "addPasskeyUnlock", args: [passkey, recoveryKey] }) as Promise<void>;
  }

  // ---- a new device ----
  restoreWithRecoveryKey(recoveryKey: string, options: { revokeOthers?: boolean } = {}) {
    return this.call({ method: "restoreWithRecoveryKey", args: [recoveryKey, options] }) as Promise<{ deviceId: string }>;
  }
  restoreWithPasskey(passkey: { passkeyId: string; credentialId: string; prfOutput: Uint8Array }, options: { revokeOthers?: boolean } = {}) {
    return this.call({ method: "restoreWithPasskey", args: [passkey, options] }) as Promise<{ deviceId: string }>;
  }
  /** Asks the person's other devices to certify this one: answers the short code to show. */
  requestEnrolment() {
    return this.call({ method: "requestEnrolment", args: [] }) as Promise<{ id: string; code: string; expiresAt: string }>;
  }
  /** Called when the server says (`e2ee.enrolment.approved` on the user stream) that a device answered. */
  completeEnrolment() {
    return this.call({ method: "completeEnrolment", args: [] }) as Promise<{ done: boolean; deviceId: string }>;
  }
  cancelEnrolment() {
    return this.call({ method: "cancelEnrolment", args: [] }) as Promise<void>;
  }
  /** On a certified device: the requests of the person's new devices (shown when `e2ee.enrolment.requested` arrives). */
  waitingEnrolments() {
    return this.call({ method: "waitingEnrolments", args: [] }) as Promise<{ id: string; deviceId: string; expiresAt: string }[]>;
  }
  /** The person typed the short code the new device shows. */
  approveEnrolment(code: string) {
    return this.call({ method: "approveEnrolment", args: [code] }) as Promise<{ deviceId: string }>;
  }
  /** The person's devices, this one first. */
  devices() {
    return this.call({ method: "devices", args: [] }) as Promise<OwnDevice[]>;
  }
  /** Removes one of the person's other devices; `pending` counts the groups that still hold its key. */
  revokeDevice(deviceId: string) {
    return this.call({ method: "revokeDevice", args: [deviceId] }) as Promise<{ pending: number }>;
  }

  // ---- contacts ----
  contact(userId: string) {
    return this.call({ method: "contact", args: [userId] }) as Promise<ContactStatus>;
  }
  /** `identityKey` is the one that was on the screen (`ContactStatus.identityKey`), here and in `acceptKeyChange`: the engine refuses any other. */
  markVerified(userId: string, identityKey: string) {
    return this.call({ method: "markVerified", args: [userId, identityKey] }) as Promise<void>;
  }
  deferVerification(userId: string, identityKey: string) {
    return this.call({ method: "deferVerification", args: [userId, identityKey] }) as Promise<void>;
  }
  acceptKeyChange(userId: string, identityKey: string) {
    return this.call({ method: "acceptKeyChange", args: [userId, identityKey] }) as Promise<void>;
  }
  scanMatches(userId: string, scanned: string) {
    return this.call({ method: "scanMatches", args: [userId, scanned] }) as Promise<boolean>;
  }

  /** Makes a group with this device alone in it. */
  createGroup(serverId?: string | null, channelId?: string | null) {
    return this.call({ method: "createGroup", args: [serverId, channelId] }) as Promise<{ groupId: string; epoch: number }>;
  }
  groups() {
    return this.call({ method: "groups", args: [] }) as Promise<GroupSummary[]>;
  }
  /** Looks for welcomes (groups this device was added to). */
  joinWelcomes() {
    return this.call({ method: "joinWelcomesNow", args: [] }) as Promise<GroupSummary[]>;
  }
  /** After the server's owner or a moderator approved the request to join (`e2ee.join.approved`): asks this device into the server's groups. */
  requestJoinServer(serverId: string) {
    return this.call({ method: "requestJoinServer", args: [serverId] }) as Promise<string[]>;
  }
  requestJoin(groupId: string) {
    return this.call({ method: "requestJoin", args: [groupId] }) as Promise<void>;
  }
  /** Adds a person's devices (all of them, or the ones named) to a group. */
  addDevices(groupId: string, userId: string, deviceIds?: string[]) {
    return this.call({ method: "addDevices", args: [groupId, userId, deviceIds] }) as Promise<{ epoch: number; added: string[]; missing: string[] }>;
  }
  removeDevices(groupId: string, deviceIds: string[]) {
    return this.call({ method: "removeDevices", args: [groupId, deviceIds] }) as Promise<{ epoch: number }>;
  }
  /** Renews this device's keys in the group. */
  commit(groupId: string) {
    return this.call({ method: "commit", args: [groupId] }) as Promise<{ epoch: number }>;
  }
  admitPending(groupId: string) {
    return this.call({ method: "admitPending", args: [groupId] }) as Promise<{ added: string[] }>;
  }
  /** Takes out of the group the devices of people who no longer qualify (any device of the group; an admin's on `e2ee.removal`). */
  applyRemovals(groupId: string) {
    return this.call({ method: "applyRemovals", args: [groupId] }) as Promise<{ epoch: number; removed: string[] }>;
  }
  /** Brings a private channel's group in line with the people listed on it: adds who is missing, removes who is owed. */
  syncChannel(groupId: string, listedUserIds: string[]) {
    return this.call({ method: "syncChannel", args: [groupId, listedUserIds] }) as Promise<{ epoch: number; added: string[]; removed: string[]; waiting: string[] }>;
  }
  /** The identity somebody would enter a group with, and the decision for exactly that one: for a private channel's group (a server's is `people`). */
  applicant(groupId: string, userId: string) {
    return this.call({ method: "applicant", args: [groupId, userId] }) as Promise<{ key: string; changed: boolean; may: boolean } | null>;
  }
  approvePerson(groupId: string, userId: string, identityKey: string) {
    return this.call({ method: "approvePerson", args: [groupId, userId, identityKey] }) as Promise<void>;
  }
  /** The key of a voice room of the server the group is of, for the epoch the group is in now, and whether this device may send with it. */
  voiceKey(groupId: string, channelId: string, serverId?: string) {
    return this.call({ method: "voiceKey", args: [groupId, channelId, serverId] }) as Promise<VoiceEpochKey>;
  }
  send(groupId: string, plaintext: Uint8Array, notify: string[] = []) {
    return this.call({ method: "send", args: [groupId, plaintext, notify] }) as Promise<{ clientId: string; seq: number; queued?: boolean }>;
  }
  /** Catches up with the group and answers the messages not yet acknowledged. */
  receive(groupId: string) {
    return this.call({ method: "receive", args: [groupId] }) as Promise<Received[]>;
  }
  /** Takes in a message the stream carried, with no request; false when the device has to catch up (`receive`). */
  deliver(message: Delivered) {
    return this.call({ method: "deliver", args: [message] }) as Promise<boolean>;
  }
  /** A person's key log changed, or (with no one named) a change may have been missed. */
  forgetKeys(userId?: string) {
    return this.call({ method: "forgetKeys", args: [userId] }) as Promise<void>;
  }
  ack(groupId: string, seq: number) {
    return this.call({ method: "ack", args: [groupId, seq] }) as Promise<void>;
  }
}
