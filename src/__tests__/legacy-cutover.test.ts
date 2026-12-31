// @vitest-environment node
// The switch of a server to end-to-end encryption through the real routes over an in-memory database: the owner's device gets the names
// to seal, the switch replaces every plain name of that server and of no other, once, in one transaction, and the status says until
// when a backup can hold what an owner had deleted before.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeCutoverDb } = await import("./fake-cutover-db");
  return { db: createFakeCutoverDb(), session: { userId: null as string | null } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.state.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));
vi.mock("@/lib/realtime/bus", () => ({ publish: vi.fn() }));

import { GET as STATUS } from "@/app/api/servers/[id]/e2ee/route";
import { POST as SWITCH } from "@/app/api/servers/[id]/e2ee/switch/route";
import { toCutoverStatus } from "@/lib/legacy-cutover";

const ctx = (id = "s1") => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new NextRequest("http://localhost/api", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(body) });

async function call(handler: (req: NextRequest, c: ReturnType<typeof ctx>) => Promise<Response>, userId: string | null, body?: unknown, serverId = "s1") {
  session.userId = userId;
  const res = await handler(body === undefined ? new NextRequest("http://localhost/api") : post(body), ctx(serverId));
  return { status: res.status, body: await res.json() };
}
const status = (userId: string | null, serverId = "s1") => call(STATUS as never, userId, undefined, serverId);
/** What the owner's device sends: the sealed name of the server and of each of its channels (opaque bytes to the server). */
const sealed = (n: number) => Buffer.alloc(40, n).toString("base64url");
const namesOf = (serverId = "s1") => ({
  server: sealed(1),
  channels: Object.fromEntries(db.state.channels.filter((c) => c.serverId === serverId).map((c, i) => [c.id, sealed(10 + i)])),
});
const switchIt = (userId: string | null, body: unknown = { emptyOnly: true, names: namesOf() }) => call(SWITCH as never, userId, body);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (const rows of Object.values(db.state)) rows.length = 0;
  for (const u of ["owen", "mona", "gus", "stranger"]) db.addUser(u);
  db.addServer("s1", "owen");
  db.addMember("s1", "mona", "MODERATOR");
  db.addMember("s1", "gus", "GUEST");
  db.addChannel("s1", "s1-second");
  db.addServer("s2", "stranger");
});

afterEach(() => vi.unstubAllEnvs());

describe("the switch is off unless the encryption is on", () => {
  it("answers 404 on both routes while E2EE_ENABLED is not true, and changes nothing", async () => {
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await status("owen")).status).toBe(404);
    expect((await switchIt("owen")).status).toBe(404);
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
  });
});

describe("the status", () => {
  it("tells every member where the server stands, and gives the owner counts of a history that are always zero", async () => {
    const owner = await status("owen");
    expect(owner.status).toBe(200);
    expect(owner.body.status).toEqual({ enabledAt: null, frozen: false, purgedAt: null, backupsRollAt: null, backupsRolled: false });
    expect(owner.body.backupWindowDays).toBe(14);
    // A browser with an older build seals the names of a server only where it reads that nothing was written before
    expect(owner.body.legacy).toEqual({ messages: 0, files: 0, fileBytes: 0, editTrails: 0, reactions: 0, reportCopies: 0 });
    const guest = await status("gus");
    expect(guest.status).toBe(200);
    expect(guest.body.legacy).toBeUndefined();
  });

  it("gives the owner of a server not yet switched the names to seal: its own and every channel's, a private channel the owner is not listed on included", async () => {
    db.state.channels.find((c) => c.id === "s1-second")!.isPrivate = true;
    const owner = await status("owen");
    expect(owner.body.names.server).toEqual({ id: "s1", name: "Secret server s1" });
    expect(owner.body.names.channels).toEqual([
      { id: "s1-general", name: "general" },
      { id: "s1-second", name: "plain-s1-second" },
    ]);
    // The list is the one the switch checks against: sealing exactly these is accepted
    const names = { server: sealed(1), channels: Object.fromEntries(owner.body.names.channels.map((c: { id: string }, i: number) => [c.id, sealed(20 + i)])) };
    expect((await switchIt("owen", { emptyOnly: true, names })).status).toBe(200);
  });

  it("gives no names to a moderator or a guest, and none once the server is switched", async () => {
    for (const who of ["mona", "gus"]) expect((await status(who)).body.names).toBeUndefined();
    await switchIt("owen");
    const after = await status("owen");
    expect(after.status).toBe(200);
    expect(after.body.names).toBeUndefined();
    expect(JSON.stringify(after.body)).not.toContain("Secret server");
  });

  it("is a missing server to a person who is not in it", async () => {
    expect((await status("stranger")).status).toBe(404);
    expect((await status(null)).status).toBe(401);
  });
});

describe("the switch", () => {
  it("is the owner's alone and takes only the body the owner's device sends", async () => {
    for (const who of ["mona", "gus", "stranger"]) expect((await switchIt(who)).status, who).toBe(403);
    expect((await switchIt(null)).status).toBe(401);
    const names = namesOf();
    for (const body of [{}, { names }, { emptyOnly: false, names }, { emptyOnly: true }, { acknowledged: true, names }, { emptyOnly: true, names, extra: 1 }, { emptyOnly: true, names: { ...names, server: "AAAA" } }]) {
      expect((await switchIt("owen", body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
    expect(db.state.audit).toEqual([]);

    const done = await switchIt("owen");
    expect(done.status).toBe(200);
    expect(done.body.status.frozen).toBe(true);
    expect(done.body.status.enabledAt).toBe(db.state.servers[0].e2eeEnabledAt.toISOString());
    expect(db.state.audit.map((a) => [a.action, a.actorId, a.serverId])).toEqual([["E2EE_SWITCH", "owen", "s1"]]);
    expect(db.state.servers[1].e2eeEnabledAt).toBeNull();
  });

  it("is one way: a second switch is a 409 and writes no second entry", async () => {
    await switchIt("owen");
    const at = db.state.servers[0].e2eeEnabledAt;
    const again = await switchIt("owen");
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_switched");
    expect(db.state.servers[0].e2eeEnabledAt).toBe(at);
    expect(db.state.audit).toHaveLength(1);
  });
});

describe("the names at the switch", () => {
  const dump = () => JSON.stringify({ servers: db.state.servers, channels: db.state.channels, audit: db.state.audit }, (_k, v) => (v && v.type === "Buffer" ? "<bytes>" : v));

  it("replaces every plain name of the server by its id and keeps the sealed ones, so a dump names nothing", async () => {
    db.state.audit.push({ id: "old", serverId: "s1", action: "CHANNEL_ACCESS", reason: "#plain-s1-second: made private" });
    expect(dump()).toContain("Secret server s1");
    const names = namesOf();
    const done = await switchIt("owen", { emptyOnly: true, names });
    expect(done.status).toBe(200);
    const [server, other] = db.state.servers;
    expect(server.name).toBe("s1");
    expect(Buffer.from(server.nameSealed).toString("base64url")).toBe(names.server);
    for (const c of db.state.channels.filter((c) => c.serverId === "s1")) {
      expect(c.name).toBe(c.id);
      expect(Buffer.from(c.nameSealed).toString("base64url")).toBe(names.channels[c.id]);
    }
    expect(db.state.audit.find((a) => a.id === "old")!.reason).toBeNull();
    const text = dump();
    expect(text).not.toContain("Secret server s1");
    expect(text).not.toContain("plain-");
    // Another server's names are not touched
    expect(other.name).toBe("Secret server s2");
    expect(db.state.channels.find((c) => c.serverId === "s2")!.name).toBe("general");
  });

  it("is refused, with nothing written, when the names do not match the server's channels", async () => {
    const names = namesOf();
    const [first] = Object.keys(names.channels);
    const missing = { ...names, channels: Object.fromEntries(Object.entries(names.channels).filter(([id]) => id !== first)) };
    const extra = { ...names, channels: { ...names.channels, "not-a-channel-of-this-server": sealed(99) } };
    for (const bad of [missing, extra, { ...names, channels: {} }]) {
      const res = await switchIt("owen", { emptyOnly: true, names: bad });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("names_mismatch");
    }
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
    expect(db.state.servers[0].name).toBe("Secret server s1");
    expect(db.state.servers[0].nameSealed).toBeNull();
    expect(db.state.channels.filter((c) => c.serverId === "s1").every((c) => c.nameSealed === null && c.name !== c.id)).toBe(true);
    expect(db.state.audit).toEqual([]);
    // With the right names it goes through
    expect((await switchIt("owen")).status).toBe(200);
  });
});

describe("the claim the privacy text makes", () => {
  it("is true only once the backups have rolled past the deletion", () => {
    const purgedAt = new Date("2026-12-20T10:00:00Z");
    const server = { e2eeEnabledAt: new Date("2026-12-19T10:00:00Z"), legacyPurgedAt: purgedAt };
    expect(toCutoverStatus(server, new Date("2027-01-03T09:59:59Z")).backupsRolled).toBe(false);
    expect(toCutoverStatus(server, new Date("2027-01-03T10:00:00Z")).backupsRolled).toBe(true);
    expect(toCutoverStatus({ e2eeEnabledAt: new Date(), legacyPurgedAt: null }).backupsRolled).toBe(false);
    expect(toCutoverStatus({ e2eeEnabledAt: null, legacyPurgedAt: null }).frozen).toBe(false);
  });
});
