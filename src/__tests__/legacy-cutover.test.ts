// @vitest-environment node
// The cut-over of a server to end-to-end encryption through the real routes over an in-memory database: the owner is told what
// disappears, the switch freezes the legacy history, the purge deletes every legacy row, file, search vector and report copy of
// that server and no other, once, in one transaction, and the backups' window is named in the answer.
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, gate } = await vi.hoisted(async () => {
  const { createFakeCutoverDb } = await import("./fake-cutover-db");
  return { db: createFakeCutoverDb(), session: { userId: null as string | null }, gate: { stale: false } };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async () => ({ user: db.state.users.find((u) => u.id === session.userId) ?? null, refusal: null }),
}));
vi.mock("@/lib/second-factor/gate", () => ({
  requireFreshProof: async () => (gate.stale ? NextResponse.json({ error: "reverification_required" }, { status: 403 }) : null),
}));
vi.mock("@/lib/realtime/bus", () => ({ publish: vi.fn() }));

import { GET as STATUS } from "@/app/api/servers/[id]/e2ee/route";
import { POST as SWITCH } from "@/app/api/servers/[id]/e2ee/switch/route";
import { POST as PURGE } from "@/app/api/servers/[id]/e2ee/purge/route";
import { backupRollAt, LEGACY_BACKUP_WINDOW_DAYS, PURGED_TABLES, toCutoverStatus } from "@/lib/legacy-cutover";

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
const switchIt = (userId: string | null, body: unknown = { acknowledged: true, names: namesOf() }) => call(SWITCH as never, userId, body);
const purge = (userId: string | null, body: unknown = { acknowledged: true }) => call(PURGE as never, userId, body);

let dir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("E2EE_ENABLED", "true");
  dir = await mkdtemp(join(tmpdir(), "thecord-cutover-"));
  vi.stubEnv("UPLOADS_DIR", dir);
  gate.stale = false;
  for (const key of Object.keys(db.state) as (keyof typeof db.state)[]) {
    const value = db.state[key];
    if (Array.isArray(value)) value.length = 0;
  }
  db.state.failVacuum = false;
  for (const u of ["owen", "mona", "gus", "stranger"]) db.addUser(u);
  db.addServer("s1", "owen");
  db.addMember("s1", "mona", "MODERATOR");
  db.addMember("s1", "gus", "GUEST");
  db.addChannel("s1", "s1-second");
  db.addServer("s2", "stranger");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const files = async () => (await readdir(dir)).sort();
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Two servers with history: s1 is the one under test, s2 must come out untouched. */
async function fill() {
  db.addMessage("s1", "s1-general", "the launch code is hunter2", { file: { id: ID(1), size: 1000 } });
  db.addMessage("s1", "s1-second", "second channel text", { file: { id: ID(2), size: 500 } });
  db.addPendingFile("s1-general", ID(3), 250);
  db.addReport("s1", "the launch code is hunter2");
  db.addMessage("s2", "s2-general", "another server's text", { file: { id: ID(4), size: 77 } });
  db.addReport("s2", "another server's reported text");
  for (const n of [1, 2, 3, 4]) await writeFile(join(dir, ID(n)), "bytes");
}

describe("the switch is off unless the encryption is on", () => {
  it("answers 404 on all three routes while E2EE_ENABLED is not true, and changes nothing", async () => {
    vi.stubEnv("E2EE_ENABLED", "false");
    await fill();
    expect((await status("owen")).status).toBe(404);
    expect((await switchIt("owen")).status).toBe(404);
    expect((await purge("owen")).status).toBe(404);
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
    expect(db.state.messages).toHaveLength(3);
  });
});

describe("what the owner is told before the switch", () => {
  it("gives the owner the counts of what disappears and the length of the backup window, and a member only the state", async () => {
    await fill();
    const owner = await status("owen");
    expect(owner.status).toBe(200);
    expect(owner.body.status).toMatchObject({ enabledAt: null, frozen: false, purgedAt: null, backupsRollAt: null, backupsRolled: false });
    expect(owner.body.backupWindowDays).toBe(14);
    expect(owner.body.legacy).toEqual({ messages: 2, files: 3, fileBytes: 1750, editTrails: 2, reactions: 2, reportCopies: 1 });
    const guest = await status("gus");
    expect(guest.status).toBe(200);
    expect(guest.body.legacy).toBeUndefined();
    expect(guest.body.status.frozen).toBe(false);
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
    expect((await switchIt("owen", { acknowledged: true, names })).status).toBe(200);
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
  it("is the owner's alone, needs the acknowledgement and a fresh proof, and deletes nothing", async () => {
    await fill();
    expect((await switchIt("mona")).status).toBe(403);
    expect((await switchIt("gus")).status).toBe(403);
    expect((await switchIt("stranger")).status).toBe(403);
    expect((await switchIt(null)).status).toBe(401);
    expect((await switchIt("owen", {})).status).toBe(400);
    expect((await switchIt("owen", { acknowledged: false, names: namesOf() })).status).toBe(400);
    expect((await switchIt("owen", { acknowledged: true })).status).toBe(400);
    expect((await switchIt("owen", { acknowledged: true, names: namesOf(), extra: 1 })).status).toBe(400);
    expect((await switchIt("owen", { acknowledged: true, names: { ...namesOf(), server: "AAAA" } })).status).toBe(400);
    gate.stale = true;
    expect((await switchIt("owen")).status).toBe(403);
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
    expect(db.state.audit).toEqual([]);
    gate.stale = false;

    const done = await switchIt("owen");
    expect(done.status).toBe(200);
    expect(done.body.status.frozen).toBe(true);
    expect(done.body.status.enabledAt).toBe(db.state.servers[0].e2eeEnabledAt.toISOString());
    expect(db.state.audit.map((a) => [a.action, a.actorId, a.serverId])).toEqual([["E2EE_SWITCH", "owen", "s1"]]);
    expect(db.state.messages).toHaveLength(3);
    expect(await files()).toHaveLength(4);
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

describe("the switch the owner's device makes by itself (emptyOnly)", () => {
  const bySelf = (userId: string | null, body: Record<string, unknown> = {}) => switchIt(userId, { emptyOnly: true, names: namesOf(), ...body });

  it("switches a server with no history with no acknowledgement and no fresh proof, and only for the owner", async () => {
    gate.stale = true;
    expect((await bySelf("mona")).status).toBe(403);
    expect((await bySelf("stranger")).status).toBe(403);
    expect((await bySelf(null)).status).toBe(401);
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();

    expect((await bySelf("owen")).status).toBe(200);
    expect(db.state.servers[0].name).toBe("s1");
    expect(db.state.channels.filter((c) => c.serverId === "s1").map((c) => c.name)).toEqual(["s1-general", "s1-second"]);
    expect(db.state.audit.map((a) => a.action)).toEqual(["E2EE_SWITCH"]);
    expect((await bySelf("owen")).body.error).toBe("already_switched");
  });

  it.each([
    ["a message", () => db.addMessage("s1", "s1-general", "said before")],
    ["a file that was never sent", () => db.addPendingFile("s1-general", ID(9), 10)],
    ["a copy of a reported text", () => db.addReport("s1", "said before")],
  ])("is refused with nothing written for a server that holds %s", async (_what, add) => {
    add();
    const refused = await bySelf("owen");
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("has_history");
    expect(db.state.servers[0]).toMatchObject({ name: "Secret server s1", e2eeEnabledAt: null, nameSealed: null });
    expect(db.state.audit).toEqual([]);

    // That server is still its owner's to switch by hand, with a fresh proof
    gate.stale = true;
    expect((await switchIt("owen")).body.error).toBe("reverification_required");
    gate.stale = false;
    expect((await switchIt("owen")).status).toBe(200);
  });

  it("is one or the other: a body that names both, or neither, is refused", async () => {
    gate.stale = true;
    expect((await bySelf("owen", { acknowledged: true })).status).toBe(400);
    expect((await switchIt("owen", { names: namesOf() })).status).toBe(400);
    expect((await bySelf("owen", { emptyOnly: false })).status).toBe(400);
    expect(db.state.servers[0].e2eeEnabledAt).toBeNull();
  });
});

describe("the names at the switch", () => {
  const dump = () => JSON.stringify({ servers: db.state.servers, channels: db.state.channels, audit: db.state.audit }, (_k, v) => (v && v.type === "Buffer" ? "<bytes>" : v));

  it("replaces every plain name of the server by its id and keeps the sealed ones, so a dump names nothing", async () => {
    db.state.audit.push({ id: "old", serverId: "s1", action: "CHANNEL_ACCESS", reason: "#plain-s1-second: made private" });
    expect(dump()).toContain("Secret server s1");
    const names = namesOf();
    const done = await switchIt("owen", { acknowledged: true, names });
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
      const res = await switchIt("owen", { acknowledged: true, names: bad });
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

describe("the purge", () => {
  it("refuses a server that is not switched, and anyone but the owner", async () => {
    await fill();
    const early = await purge("owen");
    expect(early.status).toBe(409);
    expect(early.body.error).toBe("not_switched");
    await switchIt("owen");
    expect((await purge("mona")).status).toBe(403);
    expect((await purge("gus")).status).toBe(403);
    expect((await purge("stranger")).status).toBe(403);
    expect((await purge("owen", {})).status).toBe(400);
    gate.stale = true;
    expect((await purge("owen")).status).toBe(403);
    expect(db.state.messages).toHaveLength(3);
    expect(db.state.servers[0].legacyPurgedAt).toBeNull();
  });

  it("leaves a migrated server with no plaintext row, file, edit trail, reaction, mention, search vector or report copy", async () => {
    await fill();
    await switchIt("owen");
    const result = await purge("owen");
    expect(result.status).toBe(200);
    expect(result.body.deleted).toEqual({ messages: 2, files: 3, fileBytes: 1750, editTrails: 2, reactions: 2, reportCopies: 1 });
    expect(result.body.backupWindowDays).toBe(14);

    const s1Messages = db.state.messages.filter((m) => m.serverId === "s1");
    expect(s1Messages).toEqual([]);
    expect(db.state.messages.some((m) => m.searchVector?.includes("hunter2"))).toBe(false);
    expect(db.state.attachments.filter((a) => ["s1-general", "s1-second"].includes(a.channelId))).toEqual([]);
    const gone = new Set(["s1-general", "s1-second"]);
    expect(db.state.messageEdits.every((e) => db.state.messages.some((m) => m.id === e.messageId))).toBe(true);
    expect(db.state.reactions.every((r) => db.state.messages.some((m) => m.id === r.messageId))).toBe(true);
    expect(db.state.mentions.every((r) => db.state.messages.some((m) => m.id === r.messageId))).toBe(true);
    void gone;
    const s1Report = db.state.reports.find((r) => r.serverId === "s1")!;
    expect(s1Report.targetText).toBeNull();
    expect(s1Report.note).toBe("my own line");
    expect(JSON.stringify(db.state.messages)).not.toContain("hunter2");

    // The files left the disk, and the other server's file and rows did not
    expect(await files()).toEqual([ID(4)]);
    expect(db.state.messages.map((m) => m.serverId)).toEqual(["s2"]);
    expect(db.state.attachments.map((a) => a.id)).toEqual([ID(4)]);
    expect(db.state.reports.find((r) => r.serverId === "s2")!.targetText).toBe("another server's reported text");
    expect(db.state.servers[1].legacyPurgedAt).toBeNull();
  });

  it("is audited once, vacuums each emptied table by its fixed name, and names when the backups roll over", async () => {
    await fill();
    await switchIt("owen");
    const result = await purge("owen");
    expect(db.state.audit.map((a) => a.action)).toEqual(["E2EE_SWITCH", "LEGACY_PURGE"]);
    expect(db.state.raw).toEqual(PURGED_TABLES.map((t) => `VACUUM (FULL) "${t}"`));
    expect(result.body.vacuumed).toEqual([...PURGED_TABLES]);
    const purgedAt = db.state.servers[0].legacyPurgedAt as Date;
    expect(result.body.status.purgedAt).toBe(purgedAt.toISOString());
    expect(result.body.status.backupsRollAt).toBe(backupRollAt(purgedAt).toISOString());
    expect(backupRollAt(purgedAt).getTime() - purgedAt.getTime()).toBe(LEGACY_BACKUP_WINDOW_DAYS * 24 * 60 * 60_000);
    expect(result.body.status.backupsRolled).toBe(false);
    expect(LEGACY_BACKUP_WINDOW_DAYS).toBe(14);
  });

  it("is once: a second purge is a 409 that deletes nothing and writes nothing", async () => {
    await fill();
    await switchIt("owen");
    await purge("owen");
    db.addMessage("s1", "s1-general", "said after the purge, by a path that should not exist");
    const again = await purge("owen");
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_purged");
    expect(db.state.messages.filter((m) => m.serverId === "s1")).toHaveLength(1);
    expect(db.state.audit.filter((a) => a.action === "LEGACY_PURGE")).toHaveLength(1);
  });

  it("still deletes when a VACUUM is refused: the rows are gone and the answer lists what was vacuumed", async () => {
    await fill();
    await switchIt("owen");
    db.state.failVacuum = true;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await purge("owen");
    spy.mockRestore();
    expect(result.status).toBe(200);
    expect(result.body.vacuumed).toEqual([]);
    expect(db.state.messages.filter((m) => m.serverId === "s1")).toEqual([]);
  });

  it("is one transaction: when a delete fails nothing is deleted, no file is removed and no entry is written", async () => {
    await fill();
    await switchIt("owen");
    db.prisma.attachment.deleteMany.mockRejectedValueOnce(new Error("disk full"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await purge("owen");
    spy.mockRestore();
    expect(result.status).toBe(500);
    expect(db.state.messages.filter((m) => m.serverId === "s1")).toHaveLength(2);
    expect(db.state.servers[0].legacyPurgedAt).toBeNull();
    expect(db.state.audit.map((a) => a.action)).toEqual(["E2EE_SWITCH"]);
    expect(await files()).toHaveLength(4);
    expect(db.state.reports.find((r) => r.serverId === "s1")!.targetText).toBe("the launch code is hunter2");
    // And the owner can try again
    const retry = await purge("owen");
    expect(retry.status).toBe(200);
  });
});

describe("the claim the privacy text makes", () => {
  it("is true only once the backups have rolled past the purge", () => {
    const purgedAt = new Date("2026-12-20T10:00:00Z");
    const server = { e2eeEnabledAt: new Date("2026-12-19T10:00:00Z"), legacyPurgedAt: purgedAt };
    expect(toCutoverStatus(server, new Date("2027-01-03T09:59:59Z")).backupsRolled).toBe(false);
    expect(toCutoverStatus(server, new Date("2027-01-03T10:00:00Z")).backupsRolled).toBe(true);
    expect(toCutoverStatus({ e2eeEnabledAt: new Date(), legacyPurgedAt: null }).backupsRolled).toBe(false);
    expect(toCutoverStatus({ e2eeEnabledAt: null, legacyPurgedAt: null }).frozen).toBe(false);
  });
});
