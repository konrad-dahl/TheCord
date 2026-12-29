/**
 * A stand-in for the /api/e2ee routes, kept to their contract (docs/architecture.md, "End-to-end encryption store"): the same
 * paths, JSON, status codes and rules, in memory. It is for the tests of this package and for the two-browser check
 * (e2e/e2ee-browsers.mjs), which cannot have a database. It is not a second implementation of the server: the tests that run
 * the engine against the real routes (src/__tests__/e2ee-engine-routes.test.ts) hold it to the same behaviour.
 *
 * Not mocked: the blobs. The key log, the recovery blob and the enrolment requests are (their rules are the routes': the chain, the
 * acknowledgement, the lock after ten wrong proofs, one answer to a request); the second factor's ten-minute rule is not, since
 * the mock has no session. Who may commit, the five devices of a person, the five registrations a day and the seats kept in a
 * group are the routes' rules. Who is calling is the `x-mock-user` header, or the `mock-user` cookie of a browser; the people of a
 * server are set with `addMember`.
 */
type Json = Record<string, unknown>;

interface Device {
  id: string;
  userId: string;
  certificate: string;
  createdAt: string;
  revokedAt: string | null;
}
interface KeyPackage {
  deviceId: string;
  ref: string;
  keyPackage: string;
  lastResort: boolean;
  expiresAt: number;
  claimed: boolean;
}
interface Group {
  id: string;
  serverId: string | null;
  epoch: number;
  nextSeq: number;
  members: { deviceId: string; userId: string; addedEpoch: number }[];
  commits: { epoch: number; commit: string; createdAt: string }[];
  messages: { id: string; seq: number; epoch: number; clientId: string; ciphertext: string; createdAt: string }[];
  pending: { deviceId: string; userId: string; createdAt: string }[];
}
interface Welcome {
  id: string;
  groupId: string;
  deviceId: string;
  epoch: number;
  welcome: string;
  createdAt: string;
}

interface LogRow {
  seq: number;
  userId: string;
  prevHash: string;
  entry: string;
  hash: string;
}
interface RecoveryRow {
  blob: string;
  verifier: string;
  acknowledgedAt: string;
  failedAttempts: number;
  lockedUntil: number | null;
  wraps: Map<string, { wrap: string; verifier: string }>;
}
interface EnrolmentRow {
  id: string;
  userId: string;
  request: string;
  answer: string | null;
  createdAt: string;
  expiresAt: number;
}

/** The numbers of src/lib/e2ee-server/limits.ts, which the mock does not import: it is built into the browser check's page. */
const LIVE_DEVICES = 5;
const REGISTRATIONS_A_DAY = 5;
const GROUP_DEVICES = 250;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const json = (data: Json, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, error: string, extra: Json = {}) => json({ error, ...extra }, status);
const notFound = (what = "Not found") => fail(404, what);

export class MockE2eeService {
  private devices = new Map<string, Device>();
  private keyPackages: KeyPackage[] = [];
  private groups = new Map<string, Group>();
  private welcomes: Welcome[] = [];
  private keyLog: LogRow[] = [];
  private recoveries = new Map<string, RecoveryRow>();
  private enrolments: EnrolmentRow[] = [];
  private servers = new Map<string, Map<string, "OWNER" | "MODERATOR" | "GUEST">>();
  private counter = 0;
  /** When each person registered their devices of the last day. */
  private registrations = new Map<string, number[]>();
  /** Every request seen, for tests that check what travelled. */
  readonly log: { method: string; path: string; body: unknown }[] = [];

  /** With `enabled: false` it is the server with the switch off: every route answers 404 once there is a person. */
  constructor(private options: { enabled: boolean } = { enabled: true }) {}

  addMember(serverId: string, userId: string, role: "OWNER" | "MODERATOR" | "GUEST" = "GUEST") {
    if (!this.servers.has(serverId)) this.servers.set(serverId, new Map());
    this.servers.get(serverId)!.set(userId, role);
  }

  /** What the server has stored, as text, for a test that looks for plaintext in it. */
  dump(): string {
    return JSON.stringify({
      devices: [...this.devices.values()],
      keyPackages: this.keyPackages,
      groups: [...this.groups.values()],
      welcomes: this.welcomes,
      keyLog: this.keyLog,
      recoveries: [...this.recoveries.values()].map((r) => ({ ...r, wraps: [...r.wraps.values()] })),
      enrolments: this.enrolments,
    });
  }

  private id() {
    this.counter += 1;
    const hex = (this.counter + 0x1000).toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${hex}`;
  }
  private shares(a: string, b: string) {
    if (a === b) return true;
    return [...this.servers.values()].some((m) => m.has(a) && m.has(b));
  }
  private isMember(userId: string, serverId: string) {
    return this.servers.get(serverId)?.has(userId) === true;
  }
  private live(userId: string, deviceId: string) {
    const d = this.devices.get(deviceId);
    return d && d.userId === userId && !d.revokedAt ? d : null;
  }
  private groupFor(userId: string, groupId: string) {
    const g = this.groups.get(groupId);
    if (!g) return null;
    if (!g.members.some((m) => m.userId === userId)) return null;
    if (g.serverId && !this.isMember(userId, g.serverId)) return null;
    return g;
  }

  /** The `fetch` of a page or a worker, answered here. `origin` is only used to read the URL. */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), "http://mock.test"), init);
    return this.handle(request);
  };

  /** Replaces what the server holds of a person's key log (a test of a server that lies about it). */
  rewriteKeyLog(userId: string, rows: { seq: number; prevHash: string; entry: string; hash: string }[]) {
    this.keyLog = [...this.keyLog.filter((r) => r.userId !== userId), ...rows.map((r) => ({ ...r, userId }))].sort((x, y) => x.seq - y.seq);
  }
  /** What the server holds of a person's key log. */
  keyLogOf(userId: string) {
    return this.keyLog.filter((r) => r.userId === userId).map(({ seq, prevHash, entry, hash }) => ({ seq, prevHash, entry, hash }));
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const user = request.headers.get("x-mock-user") ?? /(?:^|;\s*)mock-user=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null;
    if (!user) return fail(401, "Unauthorized");
    if (!this.options.enabled) return notFound();
    if (request.method !== "GET" && request.method !== "HEAD") {
      // The origin guard of the real routes: a write from another origin is refused.
      const fetchSite = request.headers.get("sec-fetch-site");
      if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return fail(403, "Forbidden");
    }
    let body: unknown;
    if (request.method === "POST" || request.method === "PUT") {
      const text = await request.text();
      body = text ? JSON.parse(text) : undefined;
    }
    const path = url.pathname.replace(/^\/api\/e2ee/, "");
    this.log.push({ method: request.method, path: path + url.search, body });
    return this.route(request.method, path, url.searchParams, user, (body ?? {}) as Json);
  }

  private async route(method: string, path: string, q: URLSearchParams, user: string, body: Json): Promise<Response> {
    const parts = path.split(/\/+/).filter(Boolean);
    const [a, b, c, d] = parts;
    const is = (m: string, n: number) => method === m && parts.length === n;

    if (a === "key-log" && is("POST", 1)) return this.appendKeyLog(user, body);
    if (a === "recovery") return this.recovery(method, parts, user, body);
    if (a === "enrolments") return this.enrolmentRoutes(method, parts, user, body);

    if (a === "devices") {
      if (is("GET", 1)) {
        return json({ userId: user, devices: [...this.devices.values()].filter((x) => x.userId === user).map((x) => ({ deviceId: x.id, certificate: x.certificate, createdAt: x.createdAt, revokedAt: x.revokedAt })) });
      }
      if (is("POST", 1)) {
        const deviceId = String(body.deviceId ?? "");
        if (!UUID.test(deviceId) || typeof body.certificate !== "string" || !body.certificate) return fail(400, "Invalid input");
        if ([...this.devices.values()].filter((x) => x.userId === user && !x.revokedAt).length >= LIVE_DEVICES) return fail(409, `A person can have at most ${LIVE_DEVICES} devices`);
        if (this.devices.has(deviceId)) return fail(409, "That device id is taken");
        const today = (this.registrations.get(user) ?? []).filter((at) => Date.now() - at < 86_400_000);
        if (today.length >= REGISTRATIONS_A_DAY) return fail(429, "You have done that too many times. Try again in a while");
        this.registrations.set(user, [...today, Date.now()]);
        const device = { id: deviceId, userId: user, certificate: body.certificate, createdAt: new Date().toISOString(), revokedAt: null };
        this.devices.set(deviceId, device);
        return json({ deviceId, createdAt: device.createdAt }, 201);
      }
      if (is("DELETE", 2)) {
        const device = this.live(user, b);
        if (!device) return notFound("Device not found");
        device.revokedAt = new Date().toISOString();
        this.keyPackages = this.keyPackages.filter((k) => k.deviceId !== b);
        this.welcomes = this.welcomes.filter((w) => w.deviceId !== b);
        for (const g of this.groups.values()) g.members = g.members.filter((m) => m.deviceId !== b);
        return json({ revoked: true });
      }
      if (c === "key-packages" && parts.length === 3) {
        if (!this.live(user, b)) return notFound("Device not found");
        if (method === "GET") {
          const open = this.keyPackages.filter((k) => k.deviceId === b && !k.claimed && k.expiresAt > Date.now());
          return json({ available: open.filter((k) => !k.lastResort).length, lastResort: open.some((k) => k.lastResort) });
        }
        if (method === "POST") {
          const list = body.keyPackages as { ref: string; keyPackage: string; lastResort?: boolean; expiresAt: string }[] | undefined;
          if (!Array.isArray(list) || list.length < 1 || list.length > 50) return fail(400, "Invalid input");
          if (list.filter((p) => p.lastResort).length > 1) return fail(400, "Only one key package can be the last resort one");
          const now = Date.now();
          if (list.some((p) => Date.parse(p.expiresAt) <= now || Date.parse(p.expiresAt) > now + 90 * 86_400_000)) return fail(400, "A key package must expire in the future, within 90 days");
          if (new Set(list.map((p) => p.ref)).size !== list.length || list.some((p) => this.keyPackages.some((k) => k.ref === p.ref))) return fail(409, "A key package with that ref is already stored");
          if (list.some((p) => p.lastResort)) this.keyPackages = this.keyPackages.filter((k) => !(k.deviceId === b && k.lastResort));
          if (this.keyPackages.filter((k) => k.deviceId === b && !k.claimed).length + list.length > 100) return fail(409, "A device holds at most 100 key packages that nobody has claimed");
          for (const p of list) this.keyPackages.push({ deviceId: b, ref: p.ref, keyPackage: p.keyPackage, lastResort: p.lastResort === true, expiresAt: Date.parse(p.expiresAt), claimed: false });
          return json({ stored: list.length }, 201);
        }
      }
    }

    if (a === "users" && parts.length >= 3) {
      if (!this.shares(user, b)) return notFound("Person not found");
      const theirs = [...this.devices.values()].filter((x) => x.userId === b && !x.revokedAt);
      if (is("GET", 3) && c === "key-log") {
        const after = Number(q.get("after") ?? 0);
        const limit = Math.min(Number(q.get("limit") ?? 200), 200);
        if (!Number.isInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1) return fail(400, "Invalid query");
        const rows = this.keyLog.filter((r) => r.userId === b && r.seq > after);
        return json({ entries: rows.slice(0, limit).map(({ seq, prevHash, entry, hash }) => ({ seq, prevHash, entry, hash })), hasMore: rows.length > limit });
      }
      if (is("GET", 3) && c === "devices") return json({ devices: theirs.map((x) => ({ deviceId: x.id, certificate: x.certificate })) });
      if (method === "POST" && c === "key-packages" && d === "claim") {
        const only = body.deviceIds as string[] | undefined;
        const claimed: Json[] = [];
        const missing: string[] = [];
        for (const device of theirs.filter((x) => !only || only.includes(x.id))) {
          const mine = this.keyPackages.filter((k) => k.deviceId === device.id && !k.claimed && k.expiresAt > Date.now());
          const taken = mine.find((k) => !k.lastResort) ?? mine.find((k) => k.lastResort);
          if (!taken) {
            missing.push(device.id);
            continue;
          }
          if (!taken.lastResort) taken.claimed = true;
          claimed.push({ deviceId: device.id, certificate: device.certificate, keyPackage: taken.keyPackage, ref: taken.ref, lastResort: taken.lastResort });
        }
        return json({ devices: claimed, missing });
      }
    }

    if (a === "groups") {
      if (is("GET", 1)) {
        const deviceId = q.get("deviceId") ?? "";
        if (!UUID.test(deviceId)) return fail(400, "A deviceId is needed");
        if (!this.live(user, deviceId)) return notFound("Device not found");
        const list = [...this.groups.values()].filter((g) => g.members.some((m) => m.deviceId === deviceId) && (!g.serverId || this.isMember(user, g.serverId)));
        return json({ groups: list.map((g) => ({ groupId: g.id, serverId: g.serverId, epoch: g.epoch })) });
      }
      if (is("POST", 1)) {
        const deviceId = String(body.deviceId ?? "");
        const serverId = (body.serverId as string | null | undefined) ?? null;
        if (!UUID.test(deviceId)) return fail(400, "Invalid input");
        if (!this.live(user, deviceId)) return notFound("Device not found");
        if (serverId && !this.isMember(user, serverId)) return notFound("Server not found");
        const g: Group = { id: serverId && typeof body.groupId === "string" ? body.groupId : this.id(), serverId, epoch: 0, nextSeq: 1, members: [{ deviceId, userId: user, addedEpoch: 0 }], commits: [], messages: [], pending: [] };
        this.groups.set(g.id, g);
        return json({ groupId: g.id, serverId, epoch: 0 }, 201);
      }
      const g = b ? this.groupFor(user, b) : null;
      if (b && !g && parts.length >= 2 && !(c === "pending-joins" && method === "POST")) return notFound("Group not found");
      if (is("GET", 2) && g) {
        const roles = g.serverId ? this.servers.get(g.serverId) : undefined;
        const admins = [...new Set(g.members.map((m) => m.userId))].filter((id) => ["OWNER", "MODERATOR"].includes(roles?.get(id) ?? ""));
        const pendingRemovals = g.serverId ? g.members.filter((m) => !this.isMember(m.userId, g.serverId!)).map(({ deviceId, userId }) => ({ deviceId, userId })) : [];
        return json({ groupId: g.id, serverId: g.serverId, epoch: g.epoch, lastSeq: g.nextSeq - 1, devices: g.members, admins, pendingRemovals });
      }
      if (c === "commits" && g) return this.commits(method, g, q, user, body);
      if (c === "messages" && g) return this.messages(method, g, q, user, body);
      if (c === "pending-joins") return this.pendingJoins(method, parts, b, user, body);
    }

    if (a === "welcomes") {
      if (is("GET", 1)) {
        const deviceId = q.get("deviceId") ?? "";
        if (!this.live(user, deviceId)) return notFound("Device not found");
        return json({ welcomes: this.welcomes.filter((w) => w.deviceId === deviceId).map((w) => ({ id: w.id, groupId: w.groupId, epoch: w.epoch, welcome: w.welcome, createdAt: w.createdAt })) });
      }
      if (is("DELETE", 2)) {
        const w = this.welcomes.find((x) => x.id === b);
        if (!w || this.devices.get(w.deviceId)?.userId !== user) return notFound("Welcome not found");
        this.welcomes = this.welcomes.filter((x) => x !== w);
        return json({ deleted: true });
      }
    }
    return notFound();
  }

  private async appendKeyLog(user: string, body: Json): Promise<Response> {
    const zero = Buffer.alloc(32).toString("base64url");
    const prevHash = String(body.prevHash ?? "");
    const entry = String(body.entry ?? "");
    if (!entry || prevHash.length !== 43) return fail(400, "Invalid input");
    const mine = this.keyLog.filter((r) => r.userId === user);
    const head = mine[mine.length - 1]?.hash ?? zero;
    if (prevHash !== head) return fail(409, "The key log has moved on", { head });
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from(prevHash, "base64url"), Buffer.from(entry, "base64url")]))).toString("base64url");
    const seq = (this.keyLog[this.keyLog.length - 1]?.seq ?? 0) + 1;
    this.keyLog.push({ seq, userId: user, prevHash, entry, hash });
    return json({ seq, hash }, 201);
  }

  private async recovery(method: string, parts: string[], user: string, body: Json): Promise<Response> {
    const hashOf = async (proof: unknown) => Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(String(proof), "base64url"))).toString("hex");
    const row = this.recoveries.get(user);
    if (parts.length === 1 && method === "GET") {
      return json({ enrolled: !!row, acknowledgedAt: row?.acknowledgedAt ?? null, lockedUntil: row?.lockedUntil && row.lockedUntil > Date.now() ? new Date(row.lockedUntil).toISOString() : null, passkeys: row ? [...row.wraps.keys()].map((id) => ({ passkeyId: id, credentialId: id })) : [] });
    }
    if (parts.length === 1 && method === "POST") {
      if (body.acknowledged !== true) return fail(400, "acknowledgement_required");
      if (typeof body.blob !== "string" || !body.blob || typeof body.proof !== "string" || Buffer.from(body.proof, "base64url").length !== 32) return fail(400, "Invalid input");
      this.recoveries.set(user, { blob: body.blob, verifier: await hashOf(body.proof), acknowledgedAt: new Date().toISOString(), failedAttempts: 0, lockedUntil: null, wraps: new Map() });
      return json({ enrolled: true }, 201);
    }
    if (parts[1] === "blob" && parts.length === 2 && method === "POST") {
      if (!row) return notFound("There is no recovery set up");
      if (row.lockedUntil && row.lockedUntil > Date.now()) return fail(429, "locked", { retryAt: new Date(row.lockedUntil).toISOString() });
      row.failedAttempts += 1;
      const shown = await hashOf(body.proof);
      const passkeyId = body.passkeyId as string | undefined;
      const wrap = passkeyId ? row.wraps.get(passkeyId) : undefined;
      if (shown !== (passkeyId ? wrap?.verifier : row.verifier)) {
        if (row.failedAttempts >= 10) {
          row.lockedUntil = Date.now() + 24 * 3_600_000;
          row.failedAttempts = 0;
          return fail(429, "locked", { retryAt: new Date(row.lockedUntil).toISOString() });
        }
        return fail(403, "invalid_proof");
      }
      row.failedAttempts = 0;
      return json({ blob: row.blob, ...(wrap ? { wrap: wrap.wrap } : {}), acknowledgedAt: row.acknowledgedAt });
    }
    if (parts[1] === "passkeys" && parts.length === 3 && method === "PUT") {
      if (!row) return fail(409, "no_recovery");
      row.wraps.set(parts[2], { wrap: String(body.wrap), verifier: await hashOf(body.proof) });
      return json({ passkeyId: parts[2] }, 201);
    }
    return notFound();
  }

  private enrolmentRoutes(method: string, parts: string[], user: string, body: Json): Response {
    const now = Date.now();
    if (parts.length === 1 && method === "GET") {
      return json({ enrolments: this.enrolments.filter((e) => e.userId === user && !e.answer && e.expiresAt > now).map((e) => ({ id: e.id, request: e.request, createdAt: e.createdAt, expiresAt: new Date(e.expiresAt).toISOString() })) });
    }
    if (parts.length === 1 && method === "POST") {
      if (typeof body.request !== "string" || !body.request) return fail(400, "Invalid input");
      if (this.enrolments.filter((e) => e.userId === user && !e.answer && e.expiresAt > now).length >= 5) return fail(409, "Too many devices are waiting to be added");
      const row = { id: this.id(), userId: user, request: body.request, answer: null, createdAt: new Date().toISOString(), expiresAt: now + 10 * 60_000 };
      this.enrolments.push(row);
      return json({ id: row.id, expiresAt: new Date(row.expiresAt).toISOString() }, 201);
    }
    const row = this.enrolments.find((e) => e.id === parts[1] && e.userId === user && e.expiresAt > now);
    if (parts.length === 2 && method === "GET") return row ? json(row.answer ? { approved: true, answer: row.answer } : { approved: false }) : notFound("Enrolment not found");
    if (parts.length === 2 && method === "DELETE") {
      if (!row) return notFound("Enrolment not found");
      this.enrolments = this.enrolments.filter((e) => e !== row);
      return json({ removed: true });
    }
    if (parts.length === 3 && parts[2] === "approve" && method === "POST") {
      if (!row || row.answer) return notFound("Enrolment not found");
      if (typeof body.answer !== "string" || !body.answer) return fail(400, "Invalid input");
      row.answer = body.answer;
      return json({ approved: true });
    }
    return notFound();
  }

  private commits(method: string, g: Group, q: URLSearchParams, user: string, body: Json): Response {
    if (method === "GET") {
      const after = Number(q.get("after") ?? 0);
      const limit = Math.min(Number(q.get("limit") ?? 100), 100);
      if (!Number.isInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1) return fail(400, "Invalid query");
      const rows = g.commits.filter((c) => c.epoch >= after);
      return json({ epoch: g.epoch, commits: rows.slice(0, limit), hasMore: rows.length > limit });
    }
    const deviceId = String(body.deviceId ?? "");
    const epoch = body.epoch;
    const adds = (body.adds ?? []) as { deviceId: string }[];
    const removes = (body.removes ?? []) as string[];
    const welcome = typeof body.welcome === "string" ? body.welcome : undefined;
    if (!UUID.test(deviceId) || typeof epoch !== "number" || !Number.isInteger(epoch) || typeof body.commit !== "string" || !body.commit) return fail(400, "Invalid input");
    if ((adds.length > 0) !== (welcome !== undefined)) return fail(400, "Invalid input");
    if (!this.live(user, deviceId) || !g.members.some((m) => m.deviceId === deviceId)) return fail(403, "That device is not in the group");
    const addIds = adds.map((x) => x.deviceId);
    if (new Set(addIds).size !== addIds.length || new Set(removes).size !== removes.length || addIds.some((i) => removes.includes(i))) return fail(400, "A device is named twice");
    if (epoch !== g.epoch) return fail(409, "The group has moved on", { epoch: g.epoch });
    const incoming = addIds.map((i) => this.devices.get(i)).filter((x): x is Device => !!x && !x.revokedAt);
    if (incoming.length !== addIds.length) return fail(400, "A device to add does not exist or is revoked");
    for (const device of incoming) {
      const allowed = g.serverId ? this.isMember(device.userId, g.serverId) : device.userId === user;
      if (!allowed) return fail(403, "A device to add belongs to someone who may not join this group");
      if (g.serverId && device.userId !== user && !["OWNER", "MODERATOR"].includes(this.servers.get(g.serverId)?.get(user) ?? "")) return fail(403, "Only the owner or a moderator of the server adds someone else's device");
    }
    const isAdmin = (id: string) => !!g.serverId && this.isMember(id, g.serverId) && ["OWNER", "MODERATOR"].includes(this.servers.get(g.serverId)?.get(id) ?? "");
    const leaving = g.members.filter((m) => removes.includes(m.deviceId));
    if (leaving.length !== removes.length) return fail(400, "A device to remove is not in the group");
    const qualifies = (id: string) => !g.serverId || this.isMember(id, g.serverId);
    if (!isAdmin(user) && leaving.some((m) => m.userId !== user && qualifies(m.userId))) return fail(403, "Only the owner or a moderator of the server removes someone else's device");
    if (g.serverId && !isAdmin(user)) {
      const owed = adds.length === 0 && removes.length > 0 && leaving.every((m) => !qualifies(m.userId));
      const ownWithNoAdmin = adds.length > 0 && removes.length === 0 && incoming.every((x) => x.userId === user) && !g.members.some((m) => isAdmin(m.userId));
      if (!owed && !ownWithNoAdmin) return fail(403, "Only the owner or a moderator of the server commits this change");
    }
    if (incoming.some((x) => g.members.some((m) => m.deviceId === x.id))) return fail(409, "A device to add is already in the group");
    if (incoming.length) {
      const stay = g.members.filter((m) => !removes.includes(m.deviceId));
      const seated = new Set(stay.map((m) => m.userId));
      let further = false;
      for (const device of incoming) {
        if (seated.has(device.userId)) further = true;
        seated.add(device.userId);
      }
      const size = stay.length + incoming.length;
      if (size > GROUP_DEVICES) return fail(409, `A group holds at most ${GROUP_DEVICES} devices`, { code: "group_full" });
      const waiting = g.serverId ? [...(this.servers.get(g.serverId)?.keys() ?? [])].filter((id) => !seated.has(id)).length : 0;
      if (g.serverId && further && size + waiting > GROUP_DEVICES) return fail(409, "The seats left in this group are kept for members who have no device in it", { code: "group_full" });
    }
    g.commits.push({ epoch, commit: body.commit, createdAt: new Date().toISOString() });
    g.epoch = epoch + 1;
    g.members = g.members.filter((m) => !removes.includes(m.deviceId));
    this.welcomes = this.welcomes.filter((w) => !(w.groupId === g.id && removes.includes(w.deviceId)));
    for (const device of incoming) {
      g.members.push({ deviceId: device.id, userId: device.userId, addedEpoch: g.epoch });
      this.welcomes.push({ id: this.id(), groupId: g.id, deviceId: device.id, epoch: g.epoch, welcome: welcome!, createdAt: new Date().toISOString() });
    }
    g.pending = g.pending.filter((p) => !addIds.includes(p.deviceId));
    return json({ epoch: g.epoch }, 201);
  }

  private messages(method: string, g: Group, q: URLSearchParams, user: string, body: Json): Response {
    if (method === "GET") {
      const after = Number(q.get("after") ?? 0);
      const limit = Math.min(Number(q.get("limit") ?? 50), 100);
      if (!Number.isInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1) return fail(400, "Invalid query");
      const rows = g.messages.filter((m) => m.seq > after);
      return json({ epoch: g.epoch, messages: rows.slice(0, limit).map((m) => ({ id: m.id, seq: m.seq, epoch: m.epoch, ciphertext: m.ciphertext, createdAt: m.createdAt })), hasMore: rows.length > limit });
    }
    const { deviceId, epoch, clientId, ciphertext } = body as { deviceId: string; epoch: number; clientId: string; ciphertext: string };
    if (!UUID.test(String(deviceId)) || !UUID.test(String(clientId)) || !Number.isInteger(epoch) || typeof ciphertext !== "string" || !ciphertext) return fail(400, "Invalid input");
    if (!this.live(user, deviceId) || !g.members.some((m) => m.deviceId === deviceId)) return fail(403, "That device is not in the group");
    const again = g.messages.find((m) => m.clientId === clientId);
    if (again) return json({ id: again.id, seq: again.seq, epoch: again.epoch, createdAt: again.createdAt });
    if (epoch !== g.epoch) return fail(409, "The group has moved on", { epoch: g.epoch });
    const m = { id: this.id(), seq: g.nextSeq++, epoch, clientId, ciphertext, createdAt: new Date().toISOString() };
    g.messages.push(m);
    return json({ id: m.id, seq: m.seq, epoch: m.epoch, createdAt: m.createdAt }, 201);
  }

  private pendingJoins(method: string, parts: string[], groupId: string, user: string, body: Json): Response {
    const g = this.groups.get(groupId);
    if (method === "GET" && parts.length === 3) {
      const own = this.groupFor(user, groupId);
      if (!own) return notFound("Group not found");
      return json({ pending: own.pending });
    }
    if (method === "POST" && parts.length === 3) {
      const deviceId = String(body.deviceId ?? "");
      if (!UUID.test(deviceId)) return fail(400, "Invalid input");
      if (!g || !g.serverId || !this.isMember(user, g.serverId)) return notFound("Group not found");
      if (!this.live(user, deviceId)) return notFound("Device not found");
      if (g.members.some((m) => m.deviceId === deviceId)) return fail(409, "That device is already in the group");
      if (!g.pending.some((p) => p.deviceId === deviceId)) g.pending.push({ deviceId, userId: user, createdAt: new Date().toISOString() });
      return json({ deviceId });
    }
    if (method === "DELETE" && parts.length === 4) {
      if (!g) return notFound("Group not found");
      const target = g.pending.find((p) => p.deviceId === parts[3]);
      if (!target) return notFound("Not waiting");
      g.pending = g.pending.filter((p) => p !== target);
      return json({ deleted: true });
    }
    return notFound();
  }
}
