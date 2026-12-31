// @vitest-environment node
// The invite while the encryption is on: the link is `/invite#<token>.<key>`, the card of the link is sealed under the key (which the
// server never receives), and every link is a request to join that an owner or a moderator approves; a link that leaks yields a
// pending request and no membership. The routes and lib/invites.ts run over the in-memory database of the invite tests.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session } = await vi.hoisted(async () => {
  const { createFakeInvites } = await import("./fake-invites-db");
  return { db: createFakeInvites(), session: { userId: null as string | null } };
});

vi.mock("@/lib/realtime/presence", async () => (await import("./no-presence")).noPresence());
vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: async (headers: Headers) => ({ user: db.state.users.find((u) => u.id === (headers.get("x-test-user") ?? session.userId)) ?? null, refusal: null }),
  isServerMember: async (userId: string, serverId: string) => db.state.members.some((m) => m.userId === userId && m.serverId === serverId),
}));

import { POST as PREVIEW } from "@/app/api/invites/preview/route";
import { POST as JOIN } from "@/app/api/servers/join/route";
import { POST as REPLACE } from "@/app/api/servers/[id]/invite/regenerate/route";
import { PUT as CARD } from "@/app/api/servers/[id]/invite/card/route";
import { POST as DECIDE } from "@/app/api/servers/[id]/join-requests/[userId]/route";
import { inviteFragment, newInviteKey, openInviteCard, parseInviteFragment, sealInviteCard } from "@/lib/e2ee/invite";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { toB64u } from "@/lib/e2ee/bytes";

const url = "http://localhost/api";
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const json = (method: string, payload?: unknown) => ({
  method,
  headers: { "content-type": "application/json", origin: "http://localhost" },
  body: payload === undefined ? undefined : JSON.stringify(payload),
});
const as = (userId: string | null) => {
  session.userId = userId;
};
const isMember = (userId: string) => db.state.members.some((m) => m.userId === userId && m.serverId === "s1");

beforeEach(() => {
  db.reset();
  for (const [id, name] of [["alice", "Alice"], ["carla", "Carla"], ["eve", "Eve"]] as const) db.addUser(id, name);
  db.addServer("s1");
  db.join("alice", "s1", "OWNER");
  db.join("carla", "s1", "MODERATOR");
  as(null);
});
afterEach(() => vi.unstubAllEnvs());

/** The owner makes a link the way a client does: the key stays with the link, the sealed card goes to the server. */
async function makeLink(name = "The Reading Room") {
  as("alice");
  const key = newInviteKey();
  const preview = await sealInviteCard(key, { name });
  const made = await REPLACE(new NextRequest(url, json("POST", { preview: toB64u(preview) })), ctx({ id: "s1" }));
  expect(made.status).toBe(200);
  const { inviteCode: token } = await made.json();
  return { token, key, preview };
}

describe("the sealed card of a link", () => {
  it("is opened by the key in the fragment and by nothing else, and is bound to its link", async () => {
    const key = newInviteKey();
    const sealed = await sealInviteCard(key, { name: "The Reading Room" });
    expect(await openInviteCard(key, toB64u(sealed))).toEqual({ v: 1, name: "The Reading Room" });
    await expect(openInviteCard(newInviteKey(), toB64u(sealed))).rejects.toThrow();
    const flipped = Uint8Array.from(sealed);
    flipped[20] ^= 1;
    await expect(openInviteCard(key, toB64u(flipped))).rejects.toThrow();
    await expect(openInviteCard(key, toB64u(sealed.slice(0, 20)))).rejects.toThrow();
    // two cards of one name are not the same bytes
    expect(toB64u(await sealInviteCard(key, { name: "x" }))).not.toBe(toB64u(await sealInviteCard(key, { name: "x" })));
  });

  it("is written into the fragment as <token>.<key> and read back, and a link of the first kind has no key", () => {
    const key = newInviteKey();
    const fragment = inviteFragment({ token: "Yc5JfA8uQeAbCdEfGhIjKlMn", key });
    expect(fragment).toMatch(/^Yc5JfA8uQeAbCdEfGhIjKlMn\.[A-Za-z0-9_-]{43}$/);
    expect(parseInviteFragment(`#${fragment}`)).toEqual({ token: "Yc5JfA8uQeAbCdEfGhIjKlMn", key });
    expect(parseInviteFragment("#Yc5JfA8uQeAbCdEfGhIjKlMn")).toBeNull();
    expect(parseInviteFragment("#Yc5JfA8uQeAbCdEfGhIjKlMn.short")).toBeNull();
  });
});

describe("a link while the encryption is on", () => {
  beforeEach(() => vi.stubEnv("E2EE_ENABLED", "true"));

  it("stores the sealed card and answers a preview with it in place of the server's name and size", async () => {
    const { token, key, preview } = await makeLink();
    const stored = db.state.invites.find((i) => i.token === token)!;
    expect(Buffer.from(stored.preview).equals(Buffer.from(preview))).toBe(true);

    as("eve");
    const seen = await (await PREVIEW(new NextRequest(url, json("POST", { token })))).json();
    expect(seen).toMatchObject({ state: "ok", serverName: "", memberCount: 0, needsApproval: true });
    // the answer names no server and holds the sealed bytes only; whoever holds the key in the fragment reads the name
    expect(JSON.stringify(seen)).not.toContain("The Reading Room");
    expect(JSON.stringify(seen)).not.toContain(db.state.servers[0].name);
    expect(await openInviteCard(key, seen.encryptedPreview)).toEqual({ v: 1, name: "The Reading Room" });
    // someone with the token and not the key cannot open the card
    await expect(openInviteCard(newInviteKey(), seen.encryptedPreview)).rejects.toThrow();
  });

  it("refuses a sealed card while the switch is off, and a card that is not canonical bytes", async () => {
    as("alice");
    const body = { preview: toB64u(await sealInviteCard(newInviteKey(), { name: "x" })) };
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await REPLACE(new NextRequest(url, json("POST", body)), ctx({ id: "s1" }))).status).toBe(400);
    vi.stubEnv("E2EE_ENABLED", "true");
    expect((await REPLACE(new NextRequest(url, json("POST", { preview: "not base64!" })), ctx({ id: "s1" }))).status).toBe(400);
    expect((await REPLACE(new NextRequest(url, json("POST", { preview: toB64u(new Uint8Array(4)) })), ctx({ id: "s1" }))).status).toBe(400);
  });

  it("makes a leaked link yield a pending request and nothing else, though the server asks for no approval", async () => {
    const { token } = await makeLink();
    expect(db.state.servers[0].requireApproval ?? false).toBe(false);
    as("eve");
    const joined = await (await JOIN(new NextRequest(url, json("POST", { token })))).json();
    expect(joined).toMatchObject({ outcome: "pending" });
    expect(isMember("eve")).toBe(false);
    expect(db.state.requests.some((r) => r.userId === "eve" && r.serverId === "s1")).toBe(true);
    // asking again changes nothing, and the answer reads the same
    expect((await (await JOIN(new NextRequest(url, json("POST", { token })))).json()).outcome).toBe("pending");
    expect(isMember("eve")).toBe(false);
  });

  it("lets a person in only when an owner or a moderator approves, and tells their devices on their own stream", async () => {
    const { token } = await makeLink();
    as("eve");
    await JOIN(new NextRequest(url, json("POST", { token })));
    const heard: DirectEvent[] = [];
    const stop = subscribeUser("eve", (event) => heard.push(event));
    as("carla");
    const approved = await DECIDE(new NextRequest(url, json("POST", { decision: "accept" })), ctx({ id: "s1", userId: "eve" }));
    stop();
    expect(approved.status).toBe(200);
    expect(isMember("eve")).toBe(true);
    expect(heard).toEqual([{ type: "e2ee.join.approved", serverId: "s1" }]);
  });

  it("tells a refused person nothing: they read as waiting, and are never told", async () => {
    const { token } = await makeLink();
    as("eve");
    await JOIN(new NextRequest(url, json("POST", { token })));
    const heard: DirectEvent[] = [];
    const stop = subscribeUser("eve", (event) => heard.push(event));
    as("alice");
    await DECIDE(new NextRequest(url, json("POST", { decision: "refuse" })), ctx({ id: "s1", userId: "eve" }));
    stop();
    expect(heard).toEqual([]);
    expect(isMember("eve")).toBe(false);
    as("eve");
    expect((await (await JOIN(new NextRequest(url, json("POST", { token })))).json()).outcome).toBe("pending");
  });
});

describe("a server whose name is sealed", () => {
  const ROW_ID = "5e5e5e5e-5555-4555-8555-555555555555";
  const putCard = (inviteCode: string, preview: Uint8Array) => CARD(new NextRequest(url, json("PUT", { inviteCode, preview: toB64u(preview) })), ctx({ id: "s1" }));
  beforeEach(() => {
    vi.stubEnv("E2EE_ENABLED", "true");
    Object.assign(db.state.servers[0], { name: ROW_ID, nameSealed: new Uint8Array(40) });
    db.invite("firstLinkOfTheServer1234", "s1");
  });

  it("never answers with the row's id as a name, on a link that has no card", async () => {
    const token = "firstLinkOfTheServer1234";
    const answers: unknown[] = [];
    const preview = async () => answers.push(await (await PREVIEW(new NextRequest(url, json("POST", { token })))).json());
    const join = async () => answers.push(await (await JOIN(new NextRequest(url, json("POST", { token })))).json());
    as("eve");
    await preview();
    await join();
    await preview();
    await join();
    db.ban("eve", "s1");
    await preview();
    await join();
    expect(answers).toMatchObject([
      { state: "ok", serverName: "", memberCount: 0 },
      { outcome: "pending", serverName: "" },
      { state: "pending", serverName: "" },
      { outcome: "pending", serverName: "" },
      { state: "banned", serverName: "" },
      { outcome: "banned", serverName: "" },
    ]);
    expect(JSON.stringify(answers)).not.toContain(ROW_ID);
  });

  it("takes a card for the link it was made with, once, from an owner or a moderator", async () => {
    const token = "firstLinkOfTheServer1234";
    const key = newInviteKey();
    const card = await sealInviteCard(key, { name: "The Reading Room" });
    as("eve");
    expect((await putCard(token, card)).status).toBe(403);
    as("carla");
    expect(await (await putCard(token, card)).json()).toMatchObject({ inviteCode: token, inviteUses: 0, invitePreview: toB64u(card) });
    // a second card replaces nothing: the answer is the one that was there first
    as("alice");
    const second = await sealInviteCard(newInviteKey(), { name: "Another name" });
    expect((await (await putCard(token, second)).json()).invitePreview).toBe(toB64u(card));

    as("eve");
    const seen = await (await PREVIEW(new NextRequest(url, json("POST", { token })))).json();
    expect(await openInviteCard(key, seen.encryptedPreview)).toEqual({ v: 1, name: "The Reading Room" });
    // somebody who waits and opens the link again is given the card too
    await JOIN(new NextRequest(url, json("POST", { token })));
    const again = await (await PREVIEW(new NextRequest(url, json("POST", { token })))).json();
    expect(again).toMatchObject({ state: "pending", serverName: "", encryptedPreview: toB64u(card) });
  });

  it("takes no card for a link that is replaced, expired or another server's, for a readable name, or with the encryption off", async () => {
    const card = await sealInviteCard(newInviteKey(), { name: "x" });
    db.addServer("s2", { nameSealed: new Uint8Array(40) });
    db.invite("linkOfAnotherServer12345", "s2");
    db.invite("replacedLinkOfServer1234", "s1", { revokedAt: new Date() });
    db.invite("expiredLinkOfTheServer12", "s1", { expiresAt: new Date(Date.now() - 1000) });
    as("alice");
    for (const token of ["linkOfAnotherServer12345", "replacedLinkOfServer1234", "expiredLinkOfTheServer12"]) expect((await putCard(token, card)).status).toBe(404);
    expect((await putCard("firstLinkOfTheServer1234", new Uint8Array(4))).status).toBe(400);
    vi.stubEnv("E2EE_ENABLED", "false");
    expect((await putCard("firstLinkOfTheServer1234", card)).status).toBe(404);
    vi.stubEnv("E2EE_ENABLED", "true");
    db.state.servers[0].nameSealed = null;
    expect((await putCard("firstLinkOfTheServer1234", card)).status).toBe(404);
    expect(db.state.invites.every((i) => i.preview === null)).toBe(true);
  });
});

describe("a link while the encryption is off", () => {
  it("behaves as before: a server without approval admits at once, and a preview names the server", async () => {
    as("alice");
    const made = await (await REPLACE(new NextRequest(url, json("POST", {})), ctx({ id: "s1" }))).json();
    as("eve");
    const seen = await (await PREVIEW(new NextRequest(url, json("POST", { token: made.inviteCode })))).json();
    expect(seen.state).toBe("ok");
    expect(seen.serverName).not.toBe("");
    expect(seen.encryptedPreview).toBeUndefined();
    expect((await (await JOIN(new NextRequest(url, json("POST", { token: made.inviteCode })))).json()).outcome).toBe("joined");
  });
});
