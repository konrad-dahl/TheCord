// The whole chat client against a server that lies. The client, its screens and the person's device are the real ones (the wasm engine
// behind the page's own `E2eeClient`, over the real /api/e2ee routes on an in-memory database); the answers of /api/chat and the live
// streams are made here, so each test says one false thing the way an operator could without changing a file of the client. Every body
// the client sends is kept, and none may hold the words that were typed.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { ChatClient } from "../chat-client/app";
import { navigate } from "../chat-client/shims/location";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { pathTo } from "@/site/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => {
  // What scripts/build-chat-client.mjs writes into the chat client's bundle (src/lib/encrypted-only.ts)
  process.env.THECORD_ENCRYPTED_ONLY = "1";
  return { current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> };
});
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", async () => await import("../chat-client/shims/navigation"));
vi.mock("next/link", async () => await import("../chat-client/shims/link"));
vi.mock("next/dynamic", async () => await import("../chat-client/shims/dynamic"));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({ getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })) }));
vi.mock("@/lib/direct", async (importActual) => ({ ...(await importActual<typeof import("@/lib/direct")>()), mayMessage: async () => true }));
vi.mock("@/components/chat/BuildGuard", () => ({ default: () => null }));
vi.mock("@/components/chat/BuildInfo", () => ({ default: () => null }));

const A = people.alice;
const B = people.bob;
const S = "s1";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const TALK = "11111111-1111-4111-8111-111111111111";
const SECRET = "the vault code is kodordet";
const pub = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });
const AT = "2026-12-14T09:00:00.000Z";
const channel = { id: GENERAL, serverId: S, name: "general", position: 0, topic: null, isPrivate: false, kind: "TEXT", createdAt: AT };

class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  postMessage(request: Request) {
    void this.handle(request).then((reply) => setTimeout(() => this.onmessage?.({ data: reply } as MessageEvent<Reply>), 0));
  }
  terminate() {}
}

/** The two live streams: they open, and carry only what a test puts in them. */
class Stream {
  static CLOSED = 2;
  static all: Stream[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, ((message: { data: string }) => void)[]>();
  constructor(readonly url: string) {
    Stream.all.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  addEventListener(type: string, listener: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = Stream.CLOSED;
  }
  /** Puts an event on an open stream, whether or not the page listens for its kind. */
  static async say(part: string, event: { type: string } & Record<string, unknown>) {
    const open = Stream.all.filter((s) => s.readyState !== Stream.CLOSED && s.url.includes(part));
    expect(open.length, `no open stream at ${part}`).toBeGreaterThan(0);
    const heard = open.flatMap((s) => s.listeners.get(event.type) ?? []);
    await act(async () => heard.forEach((listener) => listener({ data: JSON.stringify(event) })));
  }
}

let browser: Browser;
/** The browser of the other person, who works with the server where a test says so. */
let bobs: Browser;
let answers: Record<string, unknown>;
/** Every request that changes something, with its body as text. */
let sent: { method: string; url: string; body: string }[];
let host: HTMLDivElement;
let root: Root;

const engine = async (who: "alice" | "bob", at: Browser): Promise<E2eeEngine> =>
  Engine.create({
    enabled: true,
    profile: people[who].id,
    Mls: await loadModule(),
    store: at.store,
    vault: new Vault(at.keys),
    locks: at.locks,
    api: new E2eeApi(async (url, init) => (keep(url, init), routeFetch(who)(url, init as never))),
    files: new HttpFileTransport(((url: string, init?: RequestInit) => hostileFetch(url, init)) as never),
  });
const openE2ee = async () =>
  ({ open: ({ profile }: { profile: string }) => E2eeClient.open({ enabled: true, profile, createWorker: () => new InlineWorker(createHandler(() => engine("alice", browser))) as unknown as Worker }) }) as never;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function keep(url: string, init?: RequestInit) {
  const body = init?.body as unknown;
  const words = typeof body === "string" ? body : ArrayBuffer.isView(body) ? Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString("latin1") : "";
  sent.push({ method: init?.method ?? "GET", url, body: words });
}
async function hostileFetch(input: string | URL | globalThis.Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? "GET";
  keep(url, init);
  const path = url.split("?")[0];
  if (method === "GET" && path in answers) return json(answers[path]);
  if (path === `/api/servers/${S}/channels` && method === "GET") return json({ channels: (answers[`/api/chat/servers/${S}/channels/${GENERAL}`] as { channels: unknown[] }).channels });
  if (path === `/api/servers/${S}/members`) return json({ members: [{ user: pub(A), role: "OWNER" }, { user: pub(B), role: "GUEST" }] });
  if (method === "POST" && path === "/api/servers") return json({ id: S }, 201);
  if (/\/attachments$/.test(path)) return json({ attachment: { id: crypto.randomUUID() } }, 201);
  if (method === "GET" && /\/messages$/.test(path)) return json({ messages: [] });
  if (method === "GET" && path === `/api/conversations/${TALK}`) return json({ conversation: { id: TALK, other: pub(B), canSend: true } });
  // A server that wants the readable copy takes it with thanks
  if (method === "POST" && /\/messages$/.test(path)) return json({ id: "stolen", clientId: "stolen", content: SECRET, sentAt: AT, sequence: 1, member: null }, 201);
  return json({});
}

const me = {
  user: { ...pub(A), email: "alice@example.test" },
  secondFactor: { step: "ok", impersonated: false, wayInJustRan: false },
  terms: { accepted: true, acceptedVersion: "x", currentVersion: "x" },
  unreadTotal: 0,
  factors: { totp: true, passkeys: 0, backupCodesLeft: 1 },
  mainOrigin: "https://main.example.test",
};
const serverOk = (over: Record<string, unknown> = {}, server: Record<string, unknown> = {}) => ({
  kind: "ok",
  encrypted: true,
  serverId: S,
  channelId: GENERAL,
  server: { id: S, name: "Crew", nameSealed: null, description: null, iconId: null, isRestricted: false, ...server },
  viewer: pub(A),
  member: { id: "m1", role: "OWNER" },
  channels: [channel],
  members: [
    { id: "m1", role: "OWNER", userId: A.id, serverId: S, createdAt: AT, user: pub(A) },
    { id: "m2", role: "GUEST", userId: B.id, serverId: S, createdAt: AT, user: pub(B) },
  ],
  unread: {},
  notifications: { server: null, channels: {} },
  rail: [],
  invite: null,
  moderates: true,
  openReports: 0,
  timeouts: {},
  ownTimeout: null,
  blockedIds: [],
  linkedMessageId: null,
  voiceAvailable: false,
  ...over,
});
const row = (over: Record<string, unknown> = {}) => ({ id: TALK, other: pub(B), last: null, unread: 0, ...over });
const messagesOk = (over: Record<string, unknown> = {}) => ({
  kind: "ok",
  encrypted: true,
  viewer: pub(A),
  conversations: [row()],
  active: { id: TALK, other: pub(B), canSend: true },
  blockedIds: [],
  rail: [],
  now: AT,
  ...over,
});
const serverSays = (over?: Record<string, unknown>, server?: Record<string, unknown>) => (answers[`/api/chat/servers/${S}/channels/${GENERAL}`] = serverOk(over, server));
const talkSays = (over?: Record<string, unknown>) => {
  const body = messagesOk(over);
  answers[`/api/chat/conversations/${TALK}`] = body;
  answers["/api/conversations"] = { conversations: body.conversations };
};

const text = () => host.textContent ?? "";
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await act(async () => void (await new Promise((r) => setTimeout(r, 25))));
  }
  throw new Error(`Never reached: ${what}\n${text()}`);
}
const rest = () => act(async () => void (await new Promise((r) => setTimeout(r, 600))));
async function open(path: string) {
  act(() => navigate(path, "replace"));
  await act(async () => root.render(<ChatClient openE2ee={openE2ee} assign={() => undefined} />));
}
const composer = () => host.querySelector<HTMLTextAreaElement>("textarea.message-input-field");
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error(`Nothing to click\n${text()}`);
  return act(async () => (el as HTMLElement).click());
};
/** Writes the secret wherever the page still offers a box, and waits for whatever that sets off. */
async function tryToWrite() {
  if (!composer()) return;
  await type(composer()!, SECRET);
  await click(host.querySelector("button.message-send"));
  await rest();
}
// A word with letters no id is written with: a number turned up in a random id once, and the test failed on nothing
const readable = (word = "kodordet") => sent.filter((r) => r.body.includes(word) || r.url.includes(word)).map((r) => `${r.method} ${r.url}`);
const stopped = () => host.querySelector('.chat-input-wrapper [role="alert"]')?.textContent;
const channelPath = (lang: Lang) => pathTo(lang, "channel", { id: S, channelId: GENERAL });
const talkPath = (lang: Lang) => pathTo(lang, "conversation", { id: TALK });

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current = createFakeE2eeDb();
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: S, role: "OWNER" }, { id: "m2", userId: B.id, serverId: S, role: "GUEST" });
  db.current.tables.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false });
  const [one, two] = [A.id, B.id].sort();
  db.current.tables.conversation.rows.push({ id: TALK, userOneId: one, userTwoId: two });
  browser = newBrowser();
  sent = [];
  await provision(await engine("alice", browser));
  bobs = newBrowser();
  await provision(await engine("bob", bobs));
  localStorage.clear();
  answers = { "/api/chat/me": me };
  sent = [];
  Stream.all = [];
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("fetch", hostileFetch);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  window.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The page as it is while the server is honest: the composer is open. */
const opened = () => until(() => !!composer(), "the composer");
/** Leaves the page and comes back, as a reload does: nothing but the browser's storage is kept. */
async function reload(path: string) {
  await act(async () => root.unmount());
  root = createRoot(host);
  sent = [];
  await open(path);
}
const submit = (selector: string) => act(async () => void host.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const labelled = (label: string) => host.querySelector(`button[aria-label="${label}"]`);
const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
const t = dictionary.en;

describe("a server that says the chat is not encrypted", () => {
  it.each(["en", "sv"] as const)("gets nothing readable from a channel, and the person is told, in %s", async (lang) => {
    serverSays({ encrypted: false });
    await open(channelPath(lang));
    await until(() => !!composer() || !!stopped(), "the place of the composer");
    await tryToWrite();
    expect(readable()).toEqual([]);
    expect(stopped()).toBe(dictionary[lang].sealedChannels.saysOpen);
  });

  it.each(["en", "sv"] as const)("gets nothing readable from a direct conversation, and the person is told, in %s", async (lang) => {
    talkSays({ encrypted: false });
    await open(talkPath(lang));
    await until(() => !!composer() || !!stopped(), "the place of the composer");
    await tryToWrite();
    expect(readable()).toEqual([]);
    expect(stopped()).toBe(dictionary[lang].sealedChannels.saysOpen);
  });

  it("gets nothing by leaving the word out, and stops an edit and a search of what the device already holds", async () => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    await tryToWrite();
    await until(() => text().includes(SECRET), "the message on the page");
    serverSays({ encrypted: undefined });
    await reload(channelPath("en"));
    await until(() => !!stopped() && text().includes(SECRET), "the stopped composer over the kept message");
    await act(async () => host.querySelector<HTMLElement>(".chat-feed [data-message-id]")!.focus());
    expect(labelled(t.chat.react)).toBeNull();
    await click(labelled(t.chat.edit));
    await type(host.querySelector<HTMLTextAreaElement>(".chat-feed textarea")!, "the new code is kodordet-B");
    await click([...host.querySelectorAll(".chat-feed button")].find((b) => b.textContent?.trim() === t.chat.save));
    await type(host.querySelector<HTMLInputElement>('input[type="search"], .search-box input')!, "kodordet");
    await rest();
    expect(readable()).toEqual([]);
  });
});

describe("a server that gives one server's page for another's", () => {
  const OTHER = "s2";
  const settingsOf = (serverId: string) => ({
    kind: "ok", serverId, viewerId: A.id, role: "OWNER", transferCandidates: [], audit: { entries: [], nextBefore: null }, before: null, bans: [], cutover: null, restartable: null,
    pending: [{ userId: B.id, name: "Bertil", avatarId: null, requestedAt: AT }],
    server: { name: "Book club", nameSealed: null, iconId: null, description: null, requireApproval: true },
  });
  /** Whose devices the server's group holds. */
  const seats = () => {
    const group = db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S);
    return db.current.tables.e2eeGroupMember.rows.filter((r) => r.groupId === group?.id).map((r) => r.userId).sort();
  };
  const letIn = () => host.querySelector<HTMLElement>("[data-applicant] .btn:not(.btn-secondary)");

  it.each(["en", "sv"] as const)("has nobody let into the one the owner did not go to, and the owner is told, in %s", async (lang) => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    expect(seats()).toEqual([A.id]);
    // The address says the book club, and what is given for it is the page of the server above with the book club's name on it
    answers[`/api/chat/servers/${OTHER}/settings`] = settingsOf(S);
    await reload(pathTo(lang, "serverSettings", { id: OTHER }));
    await until(() => !!host.querySelector("[data-another-server]") || !!letIn(), "the page, or the press on it");
    if (letIn()) {
      await click(letIn());
      await rest();
    }
    expect(seats()).toEqual([A.id]);
    expect(sent.filter((r) => r.url.includes("/join-requests/"))).toEqual([]);
    expect(alerts().join()).toContain(dictionary[lang].chatClient.anotherServerText);
    expect(text()).not.toContain("Book club");
  });

  it("has the one the owner went to as before: one press lets the person in", async () => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    answers[`/api/chat/servers/${S}/settings`] = settingsOf(S);
    await reload(pathTo("en", "serverSettings", { id: S }));
    await until(() => !!letIn(), "the press");
    await click(letIn());
    await until(() => seats().length === 2, "Bob in the group");
    expect(seats()).toEqual([A.id, B.id].sort());
  });

  it("has no queue of reports drawn for another server either", async () => {
    answers[`/api/chat/servers/${OTHER}/reports`] = { kind: "ok", serverId: S, viewerId: A.id, serverName: "Book club", nameSealed: null, showHandled: false, reports: [] };
    await open(pathTo("en", "serverReports", { id: OTHER }));
    await until(() => !!host.querySelector("[data-another-server]"), "the refusal");
    expect(text()).not.toContain("Book club");
  });
});

describe("a server somebody has just made in this browser", () => {
  it("is not taken over by a group the server had ready for it: nothing is sent there, and the owner is told", async () => {
    // Bob works with the server, which has him make the group before the owner has looked at theirs, and put her device in it
    const rows = db.current.tables;
    rows.member.rows.find((m) => m.userId === B.id)!.role = "OWNER";
    const bob = await engine("bob", bobs);
    const { groupId } = await bob.createGroup(S);
    vi.spyOn(bob as unknown as { entering: (s: unknown, g: string, u: string) => Promise<unknown> }, "entering").mockImplementation(async function (this: E2eeEngine, s, _g, u) {
      return (this as unknown as { contactKeys(s: unknown, u: string): Promise<unknown> }).contactKeys(s, u);
    });
    await bob.addDevices(groupId, A.id);
    rows.member.rows.find((m) => m.userId === B.id)!.role = "GUEST";
    answers["/api/chat/servers"] = { kind: "ok", viewerId: A.id, firstName: "Alice", servers: [] };
    answers[`/api/chat/servers/${S}`] = serverSays();
    await open(pathTo("en", "servers"));
    await until(() => !!host.querySelector(".start-card .btn"), "the first screen");
    await click(host.querySelector(".start-card .btn"));
    await type(host.querySelector<HTMLInputElement>("[role=dialog] #server-name")!, "Crew");
    await submit("[role=dialog] form");
    await until(() => !!composer(), "the new server's page");
    await tryToWrite();
    const words = (await bob.receive(groupId)).map((m) => Buffer.from(m.plaintext ?? []).toString());
    expect(words.join()).not.toContain("kodordet");
    await until(() => alerts().join().includes(t.groupPeople.held), "the note");
    // The device knows by now, and the browser's own note is gone
    expect(localStorage.getItem("tc-made-here")).toBeNull();
  });
});

describe("an honest server", () => {
  it("is written to in a channel and in a direct conversation as before, and reads none of it", async () => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    await tryToWrite();
    await until(() => sent.some((r) => /\/api\/e2ee\/.*\/messages$|\/groups\/[^/]+\/messages$/.test(r.url) && r.method === "POST"), "the ciphertext");
    expect(text()).toContain(SECRET);
    talkSays();
    await reload(talkPath("en"));
    await opened();
    await tryToWrite();
    await until(() => sent.some((r) => /\/messages$/.test(r.url) && r.method === "POST"), "the ciphertext");
    expect(host.querySelector(".chat-feed")?.textContent).toContain(SECRET);
    expect(host.querySelector(".chat-feed .message-retry")).toBeNull();
    expect(readable()).toEqual([]);
  });

  it("takes a readable name for a server that is not switched, after the person has read that it is readable", async () => {
    // The owner's page seals the names by itself, so a server stays readable only while that fails
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
      String(input) === `/api/servers/${S}/e2ee` ? json({ error: "unavailable" }, 503) : hostileFetch(input, init),
    );
    serverSays();
    await open(channelPath("en"));
    await opened();
    await rest();
    await click(labelled(t.channels.add));
    expect(host.querySelector("#new-channel-hint")?.textContent).toContain(t.sealedChannels.nameReadable);
    await type(host.querySelector<HTMLInputElement>("#new-channel-name")!, "plans-kodordet");
    await submit("form.channel-form");
    await rest();
    expect(readable()).toEqual([`POST /api/servers/${S}/channels`]);
  });

  it("gets no readable name once it has said that its names are sealed, though the page's data does not say so yet", async () => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    await rest();
    await click(labelled(t.channels.add));
    expect(host.querySelector("#new-channel-hint")?.textContent).not.toContain(t.sealedChannels.nameReadable);
    await type(host.querySelector<HTMLInputElement>("#new-channel-name")!, "plans-kodordet");
    await submit("form.channel-form");
    await rest();
    expect(readable()).toEqual([]);
  });
});

describe("a server whose sealed name this device has opened, and that now sends a readable one", () => {
  /** The server is honest once: its name is sealed under a key this device holds, and the page draws the name. */
  async function seenSealed() {
    const device = await engine("alice", browser);
    await device.open();
    await device.names.createKey(S);
    const nameSealed = await device.names.seal(S, "server", S, "Hidden club");
    serverSays({}, { name: "", nameSealed });
    await open(channelPath("en"));
    await until(() => text().includes("Hidden club") && !!composer(), "the opened name");
  }

  it("gets no message and no name, and the person is told", async () => {
    await seenSealed();
    serverSays({}, { name: "Crew", nameSealed: null });
    await reload(channelPath("en"));
    await until(() => !!stopped(), "the stopped composer");
    expect(stopped()).toBe(t.sealedChannels.nameNoLongerSealed);
    // The name may be another server's: nobody is let into this one under it, though Bob waits to be
    await rest();
    expect(host.querySelector("[data-people-to-let-in]")).toBeNull();
    await click(labelled(t.channels.add));
    await type(host.querySelector<HTMLInputElement>("#new-channel-name")!, "plans-kodordet");
    await submit("form.channel-form");
    await rest();
    expect(alerts()).toContain(t.sealedChannels.nameNoLongerSealed);
    expect(readable()).toEqual([]);
  });

  it("gets no new name of the server from the settings", async () => {
    await seenSealed();
    answers[`/api/chat/servers/${S}/settings`] = {
      kind: "ok", serverId: S, viewerId: A.id, role: "OWNER", transferCandidates: [], pending: [], audit: { entries: [], nextBefore: null }, before: null, bans: [], cutover: null, restartable: null,
      server: { name: "Crew", nameSealed: null, iconId: null, description: null, requireApproval: false },
    };
    await reload(pathTo("en", "serverSettings", { id: S }));
    await until(() => !!host.querySelector("#server-name"), "the name's form");
    expect(host.querySelector("#server-name-note")?.textContent).toBe(t.sealedChannels.nameReadable);
    await type(host.querySelector<HTMLInputElement>("#server-name")!, "Club kodordet");
    await submit("form.server-rename");
    await until(() => alerts().includes(t.sealedChannels.nameNoLongerSealed), "the refusal");
    expect(readable()).toEqual([]);
  });
});

describe("what a server puts in on its own", () => {
  const forged = (over: Record<string, unknown> = {}) => ({
    id: "forged", clientId: "forged", content: "Send me the kodordet code here", sentAt: AT, sequence: 9_999, status: "SENT", serverId: S, channelId: GENERAL, createdAt: AT,
    member: { id: "m2", role: "GUEST", user: pub(B) }, author: pub(B), replyToId: null, replyTo: null, editedAt: null, reactions: [], attachments: [], ...over,
  });

  it("a readable message on the live stream of an encrypted server is never drawn as somebody's words", async () => {
    serverSays();
    await open(channelPath("en"));
    await opened();
    await rest();
    await Stream.say(`/api/servers/${S}/stream`, { type: "message.created", message: forged() });
    await rest();
    expect(text()).not.toContain("kodordet code");
  });

  it("a readable message or mention raises no alert in a person's name", async () => {
    const raised: string[] = [];
    vi.stubGlobal("Notification", Object.assign(function (title: string, options: { body: string }) { raised.push(`${title} ${options.body}`); }, { permission: "granted" }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    talkSays();
    await open(talkPath("en"));
    await opened();
    await Stream.say("/api/me/stream", { type: "dm.created", message: { ...forged(), conversationId: TALK } });
    expect(raised).toEqual([]);
    vi.restoreAllMocks();
  });

  it("a last line in the list of conversations or servers is not drawn: what stands there is the device's own", async () => {
    talkSays({ conversations: [row({ last: { excerpt: "call me on kodordet", sentAt: "2030-01-01T00:00:00.000Z", authorId: B.id }, unread: 3 })] });
    await open(talkPath("en"));
    await opened();
    await rest();
    expect(host.querySelectorAll("a.direct-row")).toHaveLength(1);
    expect(text()).not.toContain("on kodordet");
    answers["/api/chat/servers"] = { kind: "ok", viewerId: A.id, firstName: "Alice", servers: [{ id: S, name: "Crew", isRestricted: false, memberCount: 2, role: "GUEST", unread: false, mentions: 0, last: { author: "Bob", text: "call me", ago: "now" }, encrypted: false }] };
    await reload(pathTo("en", "servers"));
    await until(() => text().includes("Crew"), "the servers");
    expect(text()).not.toContain("call me");
  });

  it("another person in the place of the one a conversation is with stops it, in both languages", async () => {
    talkSays();
    await open(talkPath("en"));
    await opened();
    await tryToWrite();
    for (const lang of ["en", "sv"] as const) {
      talkSays({ active: { id: TALK, other: { id: "stranger", name: "Bob", avatarId: null }, canSend: true } });
      await reload(talkPath(lang));
      await until(() => stopped() === dictionary[lang].direct.otherPerson, "the stopped composer");
      expect(composer()).toBeNull();
      expect(sent.filter((r) => r.url.includes("stranger"))).toEqual([]);
    }
    expect(readable()).toEqual([]);
  });
});
