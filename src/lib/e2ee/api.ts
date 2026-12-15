/**
 * The client of the /api/e2ee routes (docs/architecture.md, "End-to-end encryption store"). It speaks the routes' JSON as the
 * routes do: bytes are base64url text. Only what the engine uses is here (not the blobs or the key log). A `fetch` is given to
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
  adds: { deviceId: string; welcome: string }[];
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
  epoch: number;
  lastSeq: number;
  devices: { deviceId: string; userId: string; addedEpoch: number }[];
}
export interface WaitingWelcome {
  id: string;
  groupId: string;
  epoch: number;
  welcome: string;
  createdAt: string;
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
    return (await this.call<{ devices: { deviceId: string; revokedAt: string | null }[] }>("GET", "/devices")).data.devices;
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

  async groups(deviceId: string): Promise<{ groupId: string; serverId: string | null; epoch: number }[]> {
    return (await this.call<{ groups: { groupId: string; serverId: string | null; epoch: number }[] }>("GET", `/groups?deviceId=${deviceId}`)).data.groups;
  }
  async createGroup(deviceId: string, serverId?: string | null): Promise<{ groupId: string; serverId: string | null; epoch: number }> {
    return (await this.call<{ groupId: string; serverId: string | null; epoch: number }>("POST", "/groups", serverId ? { deviceId, serverId } : { deviceId })).data;
  }
  async group(groupId: string): Promise<GroupState> {
    return (await this.call<GroupState>("GET", `/groups/${groupId}`)).data;
  }

  async commitsAfter(groupId: string, epoch: number, limit = 100): Promise<{ epoch: number; commits: StoredCommit[]; hasMore: boolean }> {
    return (await this.call<{ epoch: number; commits: StoredCommit[]; hasMore: boolean }>("GET", `/groups/${groupId}/commits?after=${epoch}&limit=${limit}`)).data;
  }
  /** `{ ok: true, epoch }` when stored, `{ ok: false, epoch }` when the group has moved on (409). */
  async postCommit(groupId: string, body: CommitBody): Promise<{ ok: boolean; epoch: number }> {
    const { status, data } = await this.call<{ epoch: number }>("POST", `/groups/${groupId}/commits`, body, [409]);
    return { ok: status !== 409, epoch: data.epoch };
  }

  async messagesAfter(groupId: string, seq: number, limit = 100): Promise<{ messages: StoredMessage[]; hasMore: boolean }> {
    return (await this.call<{ messages: StoredMessage[]; hasMore: boolean }>("GET", `/groups/${groupId}/messages?after=${seq}&limit=${limit}`)).data;
  }
  async postMessage(groupId: string, body: { deviceId: string; epoch: number; clientId: string; ciphertext: string }): Promise<{ ok: true; seq: number; epoch: number } | { ok: false; epoch: number }> {
    const { status, data } = await this.call<{ seq: number; epoch: number }>("POST", `/groups/${groupId}/messages`, body, [409]);
    return status === 409 ? { ok: false, epoch: data.epoch } : { ok: true, seq: data.seq, epoch: data.epoch };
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
}
