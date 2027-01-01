// The names of a server on end-to-end encryption through the mounted screens (the cut-over card): a server the owner switched keeps the
// row's id as its plain name and the real names sealed; the page draws the server name, the channel list and the search by name from
// what the device opened with the name key, a member whose device holds no key yet sees a placeholder and never the id, and the
// database holds no readable name. The device is the real one (the wasm engine behind the page's own client) over the real routes.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, openApproved, provision, type Browser, approve, letIn } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { ServerNameText } from "@/components/chat/SealedNames";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import RemovalWatch from "@/components/e2ee/RemovalWatch";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { E2eeApi } from "@/lib/e2ee/api";
import { toB64u } from "@/lib/e2ee/bytes";
import { sealName } from "@/lib/e2ee/names";
import { E2eeClient } from "@/lib/e2ee/client";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { publishToUsers, subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import type { RealtimeChannel } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
const router = vi.hoisted(() => ({ push: () => undefined, replace: () => undefined }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/servers/s1/general" }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const A = people.alice;
const B = people.bob;
const S = "5e5e5e5e-5555-4555-8555-555555555555";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const RANDOM = "22222222-aaaa-4222-8222-222222222222";
const TRIP = "33333333-aaaa-4333-8333-333333333333";
const publicUser = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });
/** What the owner types and the owner's device seals; the database never holds them. */
const SERVER_NAME = "Konrad's secret club";
const NAMES: Record<string, string> = { [GENERAL]: "general", [RANDOM]: "weekend-plans", [TRIP]: "åre-trip" };
/** The channel list as the server sends it after the switch: the row's own id as `name`, the sealed name beside it. */
let CHANNELS: RealtimeChannel[] = [];
let SERVER_SEALED = "";

// ---- what stands in for the browser ----

/** The Worker the page's client talks to, run in this thread over the real handler. */
class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  /** Milliseconds a device call takes to come back, by method: a real worker is never as quick as a function call. */
  static slow: Record<string, number> = {};
  private terminated = false;
  postMessage(request: Request) {
    // A terminated worker runs nothing more and answers nothing
    if (this.terminated) return;
    const lag = InlineWorker.slow[request.method] ?? 0;
    void (lag ? new Promise((r) => setTimeout(r, lag)).then(() => this.handle(request)) : this.handle(request)).then((reply) => setTimeout(() => !this.terminated && this.onmessage?.({ data: reply } as MessageEvent<Reply>), 0));
  }
  terminate() {
    this.terminated = true;
  }
}

/** The person's stream: the real event bus the routes publish to (the server's own stream carries no message, and only opens). */
class BusEventSource {
  static CLOSED = 2;
  static user: string | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(message: { data: string }) => void>>();
  private stop = () => {};
  constructor(readonly url: string) {
    if (url.startsWith("/api/me/stream")) {
      this.stop = subscribeUser(BusEventSource.user!, (event: DirectEvent) => {
        for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
      });
    }
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  addEventListener(type: string, listener: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = BusEventSource.CLOSED;
    this.stop();
  }
}

/** The rest of the server, as far as the screens ask it: lists and files. */
const plaintext = {
  requests: [] as string[],
  files: new Map<string, Uint8Array>(),
  sent: [] as string[],
};

let who: Who = "alice";
const browsers = new Map<string, Browser>();
const mounted: { root: Root; container: HTMLDivElement }[] = [];

/** One `fetch` for the page: the e2ee routes are the real ones, as the person whose screen is on. */
function pageFetch(person: Who) {
  const e2ee = routeFetch(person);
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    plaintext.requests.push(`${method} ${url}`);
    if (url.startsWith("/api/e2ee")) return e2ee(url, init as never);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url === `/api/servers/${S}/channels`) return json({ channels: CHANNELS });
    if (url === `/api/servers/${S}/members`) return json({ members: [{ user: publicUser(A), role: "OWNER" }, { user: publicUser(B), role: "GUEST" }] });
    if (url === `/api/servers/${S}/voice`) return json({ participants: [] });
    const upload = /^\/api\/servers\/[^/]+\/channels\/([^/?]+)\/attachments$/.exec(url);
    if (upload && method === "POST") {
      const id = crypto.randomUUID();
      plaintext.files.set(id, new Uint8Array(init!.body as Uint8Array));
      return json({ attachment: { id } }, 201);
    }
    const file = /^\/api\/attachments\/([^/?]+)(\/sent)?$/.exec(url);
    if (file && method === "GET") return new Response(plaintext.files.get(file[1]) as unknown as BodyInit, { status: 200 });
    if (file && file[2] && method === "POST") return plaintext.sent.push(file[1]), json({ ok: true });
    if (file && method === "DELETE") return plaintext.files.delete(file[1]), json({ ok: true });
    return json({});
  };
}

async function engineFor(person: Who, browser: Browser): Promise<E2eeEngine> {
  return Engine.create({
    enabled: true,
    profile: people[person].id,
    Mls: await loadModule(),
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(routeFetch(person)),
    files: new HttpFileTransport(pageFetch(person) as never),
  });
}

/** The page's client over a device: what `E2eeClient.open` makes in a browser, with the worker in this thread. */
const openDevice = (person: Who, browser: Browser) => () =>
  E2eeClient.open({ enabled: true, profile: people[person].id, createWorker: () => new InlineWorker(createHandler(() => engineFor(person, browser))) as unknown as Worker });

interface Screen {
  container: HTMLElement;
  unmount: () => Promise<void>;
}

/** The channel page for a person as the server draws it: the workspace under the providers, on that person's browser. */
async function mount(person: Who, options: { channel?: string; lang?: Lang } = {}): Promise<Screen> {
  who = person;
  BusEventSource.user = people[person].id;
  if (!browsers.has(person)) browsers.set(person, newBrowser());
  const browser = browsers.get(person)!;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const me = publicUser(people[person]);
  await act(async () =>
    root.render(
      <I18nProvider lang={options.lang ?? "en"}>
          <BlocksProvider initial={[]}>
            <DirectProvider>
              <E2eeProvider enabled profile={people[person].id} open={openDevice(person, browser)}>
                <PresenceProvider>
                  <PanelTrack className="server-chat-page has-panels" initial="chat">
                    <EncryptedServerWorkspace
                      key={options.channel ?? GENERAL}
                      serverId={S}
                      header={<h1><ServerNameText plain="" sealed /></h1>}
                      serverNameSealed={SERVER_SEALED}
                      initialChannels={CHANNELS}
                      channelId={options.channel ?? GENERAL}
                      currentMember={{ id: `member-${person}`, role: person === "alice" ? "OWNER" : "GUEST", user: me }}
                      isRestricted={false}
                      initialMembers={[publicUser(A), publicUser(B)]}
                      initialRoles={{ [A.id]: "OWNER", [B.id]: "GUEST" }}
                      initialUnread={{}}
                    />
                  </PanelTrack>
                </PresenceProvider>
              </E2eeProvider>
            </DirectProvider>
          </BlocksProvider>
      </I18nProvider>,
    ),
  );
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
      mounted.splice(mounted.findIndex((m) => m.root === root), 1);
    },
  };
}

/** Lets what the page started finish: the worker, the routes, the stream. */
async function settle(until: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (until()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  throw new Error(`Never reached: ${what}\n${document.body.textContent}`);
}
const text = () => document.body.textContent ?? "";
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const composer = () => document.querySelector<HTMLTextAreaElement>("textarea.message-input-field");

/** Each person's first device, made the way a screen leaves it (the identity is set up, the device is ready). */
async function provisionBoth() {
  for (const person of ["alice", "bob"] as const) {
    browsers.set(person, newBrowser());
    await provision(await engineFor(person, browsers.get(person)!));
  }
}

/** The channel names the owner's screen shows, in the order of the list. */
const listedNames = () => [...document.querySelectorAll(".channel-column li .channel-name")].map((n) => n.textContent);
const serverTitle = () => document.querySelector(".channel-column h1")?.textContent ?? "";
/** Every opaque id the page was handed in place of a name: none may ever be drawn. */
const ids = () => [S, GENERAL, RANDOM, TRIP];
const drawsNoId = () => ids().every((id) => !text().includes(id));

/**
 * The state the owner's device leaves a server in at the switch, as the database holds it afterwards: the group of the server, the name
 * key on the owner's device, every name sealed under it, the channels' plain \`name\` the row's own id. \`addBob\` puts Bob's device
 * in the group; \`publish\` sends the name key into it.
 */
async function switched(options: { addBob: boolean; publish: boolean }) {
  const alice = await engineFor("alice", browsers.get("alice")!);
  await alice.open();
  const { groupId } = await alice.createGroup(S);
  const payload = await alice.names.switchNames({ id: S, name: SERVER_NAME }, Object.entries(NAMES).map(([id, name]) => ({ id, name })));
  // Alice has decided; without `addBob` her page is what carries it out
  if (options.addBob) await letIn(alice, groupId, B.id);
  else await approve(alice, groupId, B.id);
  if (options.publish) await alice.names.publishKey(groupId, S);
  SERVER_SEALED = payload.server;
  CHANNELS = Object.keys(NAMES).map((id, position) => ({ id, name: id, nameSealed: payload.channels[id], position, topic: null, isPrivate: false, kind: "TEXT", serverId: S, createdAt: "2026-12-14T09:00:00.000Z" }));
  for (const c of CHANNELS) db.current.tables.channel.rows.push({ id: c.id, serverId: S, name: c.id, nameSealed: Buffer.from(c.nameSealed!, "base64url"), isPrivate: false });
  return { alice, groupId };
}

beforeEach(() => {
  // jsdom has no Web Crypto of its own; the device wants the real one
  vi.stubGlobal("crypto", webcrypto);
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: S, role: "OWNER" }, { id: "m2", userId: B.id, serverId: S, role: "GUEST" });
  browsers.clear();
  plaintext.requests = [];
  plaintext.files.clear();
  plaintext.sent = [];
  vi.stubGlobal("EventSource", BusEventSource);
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => pageFetch(who)(input, init));
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  InlineWorker.slow = {};
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a server on end-to-end encryption shows its own name and its channels' names from the members' devices", () => {
  it("draws the names the device opened with the key, for the owner and, from the key sent in the group, for a member", async () => {
    await provisionBoth();
    await switched({ addBob: false, publish: false });

    // The owner's page: the key is on her device from the switch, and the page sends it into the group once the member's device is in it
    const alice = await mount("alice");
    await settle(() => serverTitle() === SERVER_NAME && listedNames().join("|") === "general|weekend-plans|åre-trip", "the owner's names");
    expect(drawsNoId()).toBe(true);
    await alice.unmount();

    // The member's page opens the group, takes the key from it and draws the same names
    const bob = await mount("bob");
    await settle(() => serverTitle() === SERVER_NAME && listedNames().join("|") === "general|weekend-plans|åre-trip", "the member's names");
    expect(drawsNoId()).toBe(true);
    expect(document.querySelector(".chat-channel-name")?.textContent).toBe("general");
    expect(document.querySelector("[data-name-locked]")).toBeNull();

    // The search by name runs on the opened names, on this device, accents and case aside
    const input = document.querySelector<HTMLInputElement>("input.search-input")!;
    await typeInto(input, "weekend");
    await settle(() => !!document.querySelector(`[data-search-channel="${RANDOM}"]`), "the channel found by its name");
    expect(document.querySelector(`[data-search-channel="${RANDOM}"]`)?.textContent).toContain("weekend-plans");
    expect(document.querySelector(`[data-search-channel="${GENERAL}"]`)).toBeNull();
    await typeInto(input, "ARE");
    await settle(() => !!document.querySelector(`[data-search-channel="${TRIP}"]`), "åre-trip found by are");
    expect(document.querySelector(`[data-search-channel="${RANDOM}"]`)).toBeNull();
    await typeInto(input, "zebra");
    await settle(() => !document.querySelector("[data-search-channel]") && /no messages|nothing|No results/i.test(document.querySelector(".search-status")?.textContent ?? ""), "no channel for zebra");
    // The server was never asked: no search route, and nothing of the query
    expect(plaintext.requests.filter((r) => /search|weekend|zebra/.test(r))).toEqual([]);
    await bob.unmount();
  });

  it("shows a member who holds no key yet a neutral placeholder and never the row's id, then the names once the key arrives in the group", async () => {
    await provisionBoth();
    const { alice, groupId } = await switched({ addBob: true, publish: false });

    const bob = await mount("bob");
    await settle(() => !!composer(), "the member's device in the group");
    await settle(() => listedNames().length === 3, "the channel list");
    // The names are sealed and this device holds no key: the placeholder, in the header, the list and the bar over the messages
    expect(serverTitle()).toBe(dictionary.en.sealedChannels.serverNameLocked);
    expect(listedNames()).toEqual(Array(3).fill(dictionary.en.sealedChannels.channelNameLocked));
    expect(document.querySelector(".chat-channel-name")?.textContent).toBe(dictionary.en.sealedChannels.channelNameLocked);
    expect(document.querySelector("[data-name-locked]")).not.toBeNull();
    expect(drawsNoId()).toBe(true);
    for (const id of ids()) expect(text()).not.toContain(id);
    for (const name of [SERVER_NAME, ...Object.values(NAMES)]) expect(text()).not.toContain(name);
    // A search by name finds nothing: there is no name to match
    await typeInto(document.querySelector<HTMLInputElement>("input.search-input")!, "weekend");
    await settle(() => /no messages|nothing|No results/i.test(document.querySelector(".search-status")?.textContent ?? ""), "the search answered");
    expect(document.querySelector("[data-search-channel]")).toBeNull();
    await typeInto(document.querySelector<HTMLInputElement>("input.search-input")!, "");

    // An admin's device sends the key into the group: the open page takes it from the stream's event and the names appear, with no reload
    await alice.names.publishKey(groupId, S);
    await settle(() => serverTitle() === SERVER_NAME && listedNames().join("|") === "general|weekend-plans|åre-trip", "the names after the key arrived");
    expect(document.querySelector("[data-name-locked]")).toBeNull();
    expect(drawsNoId()).toBe(true);
    await bob.unmount();
  });

  it("tells the owner when a name stays closed on their device, with the way to new ones, and tells no member", async () => {
    await provisionBoth();
    await switched({ addBob: true, publish: true });
    const note = () => document.querySelector("[data-closed-names]");

    const open = await mount("alice");
    await settle(() => serverTitle() === SERVER_NAME && !!composer(), "the owner's names");
    expect(note()).toBeNull();
    await open.unmount();

    // One channel's name is under a key that only a lost device held
    const lost = await sealName(webcrypto.getRandomValues(new Uint8Array(32)), 7, "channel", TRIP, NAMES[TRIP]);
    CHANNELS = CHANNELS.map((c) => (c.id === TRIP ? { ...c, nameSealed: toB64u(lost) } : c));
    const alice = await mount("alice");
    await settle(() => !!note(), "the note over the messages");
    expect(note()!.textContent).toContain(dictionary.en.sealedChannels.namesClosed);
    expect(note()!.querySelector("a")?.getAttribute("href")).toContain(`${S}/settings`);
    await alice.unmount();

    const bob = await mount("bob");
    await settle(() => listedNames().join("|") === `general|weekend-plans|${dictionary.en.sealedChannels.channelNameLocked}`, "the member's names");
    expect(note()).toBeNull();
    await bob.unmount();
  });

  it("keeps a key that reached the device before the page knew the server was switched: the owner sends it just before the switch", async () => {
    await provisionBoth();
    const { alice, groupId } = await switched({ addBob: true, publish: false });
    const sealedName = SERVER_SEALED;

    // The member's page is open while the server is still unswitched as far as it knows; the key arrives in the group and the page reads the group
    SERVER_SEALED = "";
    await alice.names.publishKey(groupId, S);
    const first = await mount("bob");
    await settle(() => !!composer(), "the member's device in the group");
    await settle(() => listedNames().length === 3, "the channel list");
    await first.unmount();

    // The page then hears of the switch (a new page stands for the refreshed data): the key was read before, so the names open
    SERVER_SEALED = sealedName;
    const bob = await mount("bob");
    await settle(() => serverTitle() === SERVER_NAME && listedNames().join("|") === "general|weekend-plans|åre-trip", "the names from the key that arrived earlier");
    expect(document.querySelector("[data-name-locked]")).toBeNull();
    expect(drawsNoId()).toBe(true);
    await bob.unmount();
  });

  it("has sent the name key into the group by the time the owner's page draws the names, however slowly the device answers", async () => {
    await provisionBoth();
    await switched({ addBob: false, publish: false });
    // The owner's device is slow to answer, as a real worker is, and the owner leaves the page the moment the names are drawn
    InlineWorker.slow = { "names.hasKey": 300, "names.publishKey": 300 };
    const owner = await mount("alice");
    await settle(() => serverTitle() === SERVER_NAME, "the owner's names");
    await owner.unmount();
    InlineWorker.slow = {};

    // A member opening the server afterwards finds the key in the group, with no owner's page open
    const member = await mount("bob");
    await settle(() => serverTitle() === SERVER_NAME && listedNames().join("|") === "general|weekend-plans|åre-trip", "the member's names");
    expect(document.querySelector("[data-name-locked]")).toBeNull();
    expect(drawsNoId()).toBe(true);
    await member.unmount();
  });

  it("holds no readable name in the database, whoever opened the page", async () => {
    await provisionBoth();
    await switched({ addBob: false, publish: false });
    for (const person of ["alice", "bob"] as const) {
      const screen = await mount(person);
      await settle(() => serverTitle() === SERVER_NAME, `${person}'s names`);
      await screen.unmount();
    }
    const dump = db.current.dump();
    for (const name of [SERVER_NAME, ...Object.values(NAMES), "Konrad", "weekend", "åre", "random", "Crew"]) {
      expect(dump).not.toContain(name);
      expect(dump).not.toContain(Buffer.from(name).toString("hex"));
    }
    // The plain columns hold the rows' own ids, the sealed ones bytes
    for (const row of db.current.tables.channel.rows) expect(row.name).toBe(row.id);
    expect(db.current.tables.e2eeMessage.rows.length).toBeGreaterThan(0);
  });
});

describe("a device let in by the watch every page carries", () => {
  it("is sent the newest key to the names, also by a device that had not read it yet", async () => {
    /** Another device of the owner's, certified by the first. */
    const another = async (first: E2eeEngine) => {
      const engine = await engineFor("alice", newBrowser());
      await engine.open();
      const { code } = await engine.requestEnrolment();
      await first.approveEnrolment(code);
      await engine.completeEnrolment();
      return engine;
    };
    browsers.set("alice", newBrowser());
    const first = await engineFor("alice", browsers.get("alice")!);
    await provision(first);
    const groupId = (await openApproved(first, S, [A.id])).groupId!;
    await first.names.createKey(S);
    const laptop = await another(first);
    await laptop.channels.open(S);
    await first.channels.admit(S);
    expect((await laptop.channels.open(S)).joined).toBe(true);
    await first.names.publishKey(groupId, S);
    await laptop.names.receiveKeys(groupId, S);
    expect(await laptop.names.rotateKey(S)).toBe(2);
    await laptop.names.publishKey(groupId, S);

    const phone = await another(first);
    expect((await phone.channels.open(S)).joined).toBe(false);
    who = "alice";
    BusEventSource.user = A.id;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () =>
      root.render(
        <DirectProvider>
          <RemovalWatch profile={A.id} open={openDevice("alice", browsers.get("alice")!)} />
        </DirectProvider>,
      ),
    );
    await act(async () => publishToUsers([A.id], { type: "e2ee.join.requested", groupId }));
    // The admission tells the group who is in before the key is sent, so the key itself is what is waited for
    for (const end = Date.now() + 10_000; !(await phone.names.hasKey(S)) && Date.now() < end; ) {
      await act(async () => void (await new Promise((done) => setTimeout(done, 25))));
      if ((await phone.channels.open(S)).joined) await phone.names.receiveKeys(groupId, S);
    }
    expect(await phone.names.hasKey(S)).toBe(true);
    // The version it would send on is the newest it holds
    expect((await phone.names.publishKey(groupId, S)).version).toBe(2);
  });
});
