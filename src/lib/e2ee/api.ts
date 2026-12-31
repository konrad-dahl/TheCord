/**
 * The client of the /api/e2ee routes (docs/architecture.md, "End-to-end encryption store"). It speaks the routes' JSON as the
 * routes do: bytes are base64url text. Only what the engine uses is here (the key log is not; the blobs are, for the transfer of history to a new device). A `fetch` is given to
 * it, so the same code runs against the real routes, a test's stand-in or the mock service.
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public body: { error?: string; epoch?: number } & Record<string, unknown>,
    where: string,
  ) {
    super(`${where}: ${status} ${typeof body.error === "string" ? body.error : ""}`.trim());
    this.name = "ApiError";
  }
}

/** The group takes nothing more: its channel was made public, or the server's owner restarted it. */
export const isGroupClosed = (error: unknown): boolean => error instanceof ApiError && error.status === 409 && error.body.code === "group_closed";

/** The group has no seat for what a commit adds: it is at its size, or what is left is kept for people with no device in it. */
export const isGroupFull = (error: unknown): boolean => error instanceof ApiError && error.status === 409 && error.body.code === "group_full";

/** The server has no room for it: this person's day is used up, or the database or the disk is nearly full. Trying again at once is of no use. */
export const isStorageRefusal = (error: unknown): boolean => error instanceof ApiError && (error.body.code === "storage_budget" || error.body.code === "storage_full");

/** How often a message the server asked to wait with is sent again, and the longest wait for it: beyond that the person is told. */
const MESSAGE_RETRIES = 2;
const LONGEST_WAIT_S = 10;

/** The seconds after which the same message may go, when it was only sent too fast; null for every other refusal (a used-up day has a code). */
function shortWait(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 429 || error.body.code !== undefined) return null;
  const seconds = error.body.retryAfter;
  return typeof seconds === "number" && seconds > 0 && seconds <= LONGEST_WAIT_S ? seconds : null;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface KeyPackageUpload {
  ref: string;
  keyPackage: string;
  lastResort?: boolean;
  expiresAt: string;
}
export interface ClaimedDevice {
  deviceId: string;
  certificate: string;
  keyPackage: string;
  ref: string;
  lastResort: boolean;
}
export interface CommitBody {
  deviceId: string;
  epoch: number;
  commit: string;
  /** The one welcome of the commit, sent exactly when `adds` is not empty. */
  welcome?: string;
  adds: { deviceId: string }[];
  removes: string[];
}
export interface StoredMessage {
  id: string;
  seq: number;
  epoch: number;
  ciphertext: string;
  createdAt: string;
}
export interface StoredCommit {
  epoch: number;
  commit: string;
  createdAt: string;
}
export interface GroupState {
  groupId: string;
  serverId: string | null;
  /** The private channel this group is the readers of, if it is one. */
  channelId?: string | null;
  /** A group of a channel that stopped being private: nothing more is accepted in it. */
  closed?: boolean;
  epoch: number;
  lastSeq: number;
  /** Set for a group that goes on from a restarted one: its messages are numbered after this. */
  firstSeq?: number;
  devices: { deviceId: string; userId: string; addedEpoch: number }[];
  /** The owners and moderators of the server in the group: the people whose devices may add and remove others. */
  admins?: string[];
  /** Devices in the tree whose people no longer qualify (kicked, banned, left, taken off the channel's list): a Remove commit is owed. */
  pendingRemovals?: { deviceId: string; userId: string }[];
}
/** A restart of a group by the server's owner: of the whole server's (`channelId: null`) or of a private channel's. */
export interface Restarted {
  channelId: string | null;
  at: string;
}
export interface WaitingWelcome {
  id: string;
  groupId: string;
  epoch: number;
  welcome: string;
  createdAt: string;
}

export interface StoredLogRow {
  seq: number;
  prevHash: string;
  entry: string;
  hash: string;
}
export interface PendingEnrolment {
  id: string;
  request: string;
  createdAt: string;
  expiresAt: string;
}

export class E2eeApi {
  constructor(
    private fetchFn: Fetch,
    private base = "/api/e2ee",
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; data: T }> {
    const init: RequestInit = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      (init.headers as Record<string, string>)["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await this.fetchFn(`${this.base}${path}`, init);
    let data: unknown = {};
    if ((response.headers.get("content-type") ?? "").includes("application/json")) data = await response.json();
    if (!response.ok && !okStatuses.includes(response.status)) {
      throw new ApiError(response.status, data as ApiError["body"], `${method} ${path}`);
    }
    return { status: response.status, data: data as T };
  }

  async registerDevice(deviceId: string, certificate: string): Promise<void> {
    await this.call("POST", "/devices", { deviceId, certificate });
  }
  async ownDevices(): Promise<{ deviceId: string; revokedAt: string | null }[]> {
    return (await this.account()).devices;
  }
  /** The caller's own id (what their certificates name) and their devices, revoked ones included. */
  async account(): Promise<{ userId: string; devices: { deviceId: string; certificate: string; createdAt: string; revokedAt: string | null }[] }> {
    return (await this.call<{ userId: string; devices: { deviceId: string; certificate: string; createdAt: string; revokedAt: string | null }[] }>("GET", "/devices")).data;
  }
  async revokeDevice(deviceId: string): Promise<void> {
    await this.call("DELETE", `/devices/${deviceId}`);
  }
  async keyPackageCount(deviceId: string): Promise<{ available: number; lastResort: boolean }> {
    return (await this.call<{ available: number; lastResort: boolean }>("GET", `/devices/${deviceId}/key-packages`)).data;
  }
  async uploadKeyPackages(deviceId: string, keyPackages: KeyPackageUpload[]): Promise<void> {
    await this.call("POST", `/devices/${deviceId}/key-packages`, { keyPackages });
  }
  async userDevices(userId: string): Promise<{ deviceId: string; certificate: string }[]> {
    return (await this.call<{ devices: { deviceId: string; certificate: string }[] }>("GET", `/users/${userId}/devices`)).data.devices;
  }
  async claim(userId: string, deviceIds?: string[]): Promise<{ devices: ClaimedDevice[]; missing: string[] }> {
    return (await this.call<{ devices: ClaimedDevice[]; missing: string[] }>("POST", `/users/${userId}/key-packages/claim`, deviceIds ? { deviceIds } : {})).data;
  }

  /** A page of a person's key log after `after` (a number on the server, 0 for the start). */
  async keyLog(userId: string, after: number): Promise<{ entries: StoredLogRow[]; hasMore: boolean }> {
    return (await this.call<{ entries: StoredLogRow[]; hasMore: boolean }>("GET", `/users/${userId}/key-log?after=${after}`)).data;
  }
  /** `{ ok: true }` when stored; `{ ok: false, head }` when the log had moved on (409). */
  async appendKeyLog(prevHash: string, entry: string): Promise<{ ok: true; seq: number; hash: string } | { ok: false; head: string }> {
    const { status, data } = await this.call<{ seq: number; hash: string; head: string }>("POST", "/key-log", { prevHash, entry }, [409]);
    return status === 409 ? { ok: false, head: data.head } : { ok: true, seq: data.seq, hash: data.hash };
  }

  async recoveryStatus(): Promise<{ enrolled: boolean; acknowledgedAt: string | null; lockedUntil: string | null; passkeys: { passkeyId: string; credentialId: string }[] }> {
    return (await this.call<{ enrolled: boolean; acknowledgedAt: string | null; lockedUntil: string | null; passkeys: { passkeyId: string; credentialId: string }[] }>("GET", "/recovery")).data;
  }
  /** Stores the secret-storage blob. `acknowledged` is always sent as true by the engine, which refuses to call this before the person confirmed. */
  async storeRecovery(blob: string, proof: string): Promise<void> {
    await this.call("POST", "/recovery", { blob, proof, acknowledged: true });
  }
  async releaseRecovery(proof: string, passkeyId?: string): Promise<{ blob: string; wrap?: string }> {
    return (await this.call<{ blob: string; wrap?: string }>("POST", "/recovery/blob", passkeyId ? { proof, passkeyId } : { proof })).data;
  }
  async putPasskeyWrap(passkeyId: string, wrap: string, proof: string): Promise<void> {
    await this.call("PUT", `/recovery/passkeys/${encodeURIComponent(passkeyId)}`, { wrap, proof });
  }

  async requestEnrolment(request: string): Promise<{ id: string; expiresAt: string }> {
    return (await this.call<{ id: string; expiresAt: string }>("POST", "/enrolments", { request })).data;
  }
  async pendingEnrolments(): Promise<PendingEnrolment[]> {
    return (await this.call<{ enrolments: PendingEnrolment[] }>("GET", "/enrolments")).data.enrolments;
  }
  async enrolment(id: string): Promise<{ approved: boolean; answer?: string }> {
    return (await this.call<{ approved: boolean; answer?: string }>("GET", `/enrolments/${id}`)).data;
  }
  async approveEnrolment(id: string, answer: string): Promise<void> {
    await this.call("POST", `/enrolments/${id}/approve`, { answer });
  }
  async deleteEnrolment(id: string): Promise<void> {
    await this.call("DELETE", `/enrolments/${id}`);
  }

  async groups(deviceId: string): Promise<{ groupId: string; serverId: string | null; epoch: number }[]> {
    return (await this.call<{ groups: { groupId: string; serverId: string | null; epoch: number }[] }>("GET", `/groups?deviceId=${deviceId}`)).data.groups;
  }
  /** `chosen` is for a server's group only: the id written down for it, and the standing group it takes the place of. */
  async createGroup(deviceId: string, serverId?: string | null, channelId?: string | null, chosen?: { groupId: string; replaces?: string }): Promise<{ groupId: string; serverId: string | null; epoch: number }> {
    return (await this.call<{ groupId: string; serverId: string | null; epoch: number }>("POST", "/groups", { deviceId, ...(serverId ? { serverId } : {}), ...(serverId && channelId ? { channelId } : {}), ...(serverId ? chosen : {}) })).data;
  }
  /**
   * The open groups of a server the caller may ask into: the group of the whole server and the group of each private channel they
   * are listed on. With a `deviceId`, `unfinished` marks one that nobody finished and that this device may finish or replace.
   */
  async serverGroups(serverId: string, deviceId?: string): Promise<{ groupId: string; channelId: string | null; epoch: number; unfinished?: boolean }[]> {
    return (await this.serverState(serverId, deviceId)).groups;
  }
  /** `serverGroups` with the restarts the owner has made of groups this person could read. */
  async serverState(serverId: string, deviceId?: string): Promise<{ groups: { groupId: string; channelId: string | null; epoch: number; unfinished?: boolean }[]; restarted: Restarted[] }> {
    const query = deviceId ? `?deviceId=${deviceId}` : "";
    const { data } = await this.call<{ groups: { groupId: string; channelId: string | null; epoch: number; unfinished?: boolean }[]; restarted?: Restarted[] }>("GET", `/servers/${serverId}/groups${query}`);
    return { groups: data.groups, restarted: data.restarted ?? [] };
  }
  async group(groupId: string): Promise<GroupState> {
    return (await this.call<GroupState>("GET", `/groups/${groupId}`)).data;
  }

  async commitsAfter(groupId: string, epoch: number, limit = 100): Promise<{ epoch: number; commits: StoredCommit[]; hasMore: boolean }> {
    return (await this.call<{ epoch: number; commits: StoredCommit[]; hasMore: boolean }>("GET", `/groups/${groupId}/commits?after=${epoch}&limit=${limit}`)).data;
  }
  /**
   * `{ ok: true, epoch }` when stored, `{ ok: false, epoch }` when the group has moved on (409). A closed group throws
   * (`isGroupClosed`), and so does a group with no seat for the devices (`isGroupFull`).
   */
  async postCommit(groupId: string, body: CommitBody): Promise<{ ok: boolean; epoch: number }> {
    const where = `/groups/${groupId}/commits`;
    const { status, data } = await this.call<{ epoch: number; code?: string }>("POST", where, body, [409]);
    if (data.code === "group_closed" || data.code === "group_full") throw new ApiError(status, data, `POST ${where}`);
    return { ok: status !== 409, epoch: data.epoch };
  }

  /** A page of the group's messages, and the epoch the group is in now. */
  async messagesAfter(groupId: string, seq: number, limit = 100): Promise<{ epoch: number; messages: StoredMessage[]; hasMore: boolean }> {
    return (await this.call<{ epoch: number; messages: StoredMessage[]; hasMore: boolean }>("GET", `/groups/${groupId}/messages?after=${seq}&limit=${limit}`)).data;
  }
  /** A message sent too fast waits as long as the server asks and goes again by itself; its `clientId` keeps it from being stored twice. */
  async postMessage(groupId: string, body: { deviceId: string; epoch: number; clientId: string; ciphertext: string; notify?: string[] }): Promise<{ ok: true; seq: number; epoch: number; createdAt: string } | { ok: false; epoch: number }> {
    const where = `/groups/${groupId}/messages`;
    const post = () => this.call<{ seq: number; epoch: number; createdAt: string; code?: string }>("POST", where, body, [409]);
    let answer: Awaited<ReturnType<typeof post>> | undefined;
    for (let tries = 0; !answer; tries++) {
      try {
        answer = await post();
      } catch (error) {
        const seconds = shortWait(error);
        if (seconds === null || tries >= MESSAGE_RETRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      }
    }
    const { status, data } = answer;
    if (data.code === "group_closed") throw new ApiError(status, data, `POST ${where}`);
    return status === 409 ? { ok: false, epoch: data.epoch } : { ok: true, seq: data.seq, epoch: data.epoch, createdAt: data.createdAt };
  }

  /** Says how far this device has come in the group: the last message it has gone through and the epoch it is in. */
  async setCursor(groupId: string, body: { deviceId: string; seq: number; epoch: number }): Promise<void> {
    await this.call("PUT", `/groups/${groupId}/cursor`, body);
  }

  /** The caller's encrypted direct conversations (metadata only) and the group of their own devices. */
  async directList(): Promise<{ conversations: { conversationId: string; groupId: string; otherUserId: string | null; lastSeq: number }[]; selfGroupId: string | null }> {
    return (await this.call<{ conversations: { conversationId: string; groupId: string; otherUserId: string | null; lastSeq: number }[]; selfGroupId: string | null }>("GET", "/direct")).data;
  }
  /** Binds a group to a conversation: `{ ok: true }` when it stands, `{ ok: false, groupId }` when the other person's group was first (409). */
  async bindDirect(conversationId: string, groupId: string, deviceId: string): Promise<{ ok: true } | { ok: false; groupId: string | null }> {
    const { status, data } = await this.call<{ groupId?: string }>("PUT", `/direct/${conversationId}`, { groupId, deviceId }, [409]);
    return status === 409 ? { ok: false, groupId: data.groupId ?? null } : { ok: true };
  }
  async selfGroup(): Promise<string | null> {
    return (await this.call<{ groupId: string | null }>("GET", "/self-group")).data.groupId;
  }
  async bindSelfGroup(groupId: string, deviceId: string): Promise<{ ok: true } | { ok: false; groupId: string | null }> {
    const { status, data } = await this.call<{ groupId?: string }>("PUT", "/self-group", { groupId, deviceId }, [409]);
    return status === 409 ? { ok: false, groupId: data.groupId ?? null } : { ok: true };
  }

  async welcomes(deviceId: string): Promise<WaitingWelcome[]> {
    return (await this.call<{ welcomes: WaitingWelcome[] }>("GET", `/welcomes?deviceId=${deviceId}`)).data.welcomes;
  }
  async deleteWelcome(id: string): Promise<void> {
    await this.call("DELETE", `/welcomes/${id}`);
  }

  async requestJoin(groupId: string, deviceId: string): Promise<void> {
    await this.call("POST", `/groups/${groupId}/pending-joins`, { deviceId });
  }
  async pendingJoins(groupId: string): Promise<{ deviceId: string; userId: string }[]> {
    return (await this.call<{ pending: { deviceId: string; userId: string }[] }>("GET", `/groups/${groupId}/pending-joins`)).data.pending;
  }

  /** Stores an encrypted piece in a group the device is in (the raw body of one request, at most 960 KiB); answers its id. */
  async uploadBlob(groupId: string, deviceId: string, bytes: Uint8Array): Promise<{ id: string; size: number }> {
    const where = `POST /groups/${groupId}/blobs`;
    const response = await this.fetchFn(`${this.base}/groups/${groupId}/blobs?deviceId=${deviceId}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/octet-stream" },
      body: bytes as unknown as BodyInit,
    });
    const data = (await response.json().catch(() => ({}))) as { id?: string; size?: number; error?: string };
    if (!response.ok || typeof data.id !== "string") throw new ApiError(response.status, data, where);
    return { id: data.id, size: data.size ?? bytes.length };
  }
  /** The bytes of a blob in a group the caller is in. */
  async downloadBlob(id: string): Promise<Uint8Array> {
    const response = await this.fetchFn(`${this.base}/blobs/${id}`, { method: "GET", credentials: "same-origin" });
    if (!response.ok) throw new ApiError(response.status, (await response.json().catch(() => ({}))) as ApiError["body"], `GET /blobs/${id}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  /** Deletes a blob the caller stored; one that is already gone is no error. */
  async deleteBlob(id: string): Promise<void> {
    await this.call("DELETE", `/blobs/${id}`, undefined, [404]);
  }
}
