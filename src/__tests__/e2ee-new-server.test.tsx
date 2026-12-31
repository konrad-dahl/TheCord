// A server made while the encryption is on: the create route stores the typed name, and the owner's first open of the server seals it
// and the channel's name with nothing pressed. A try that could not finish (the page closed, no identity set up yet) is finished at
// the owner's next open, and a server with something written before the encryption is left for its owner to switch by hand. The
// whole path: the real create and switch routes, the page's own workspace and the real device (the wasm engine) over one in-memory
// database.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSwitchedDb } from "./fake-switched-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { ServerNameText } from "@/components/chat/SealedNames";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import * as cutover from "@/app/api/servers/[id]/e2ee/route";
import * as switching from "@/app/api/servers/[id]/e2ee/switch/route";
import * as serverList from "@/app/api/servers/route";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-switched-db").createFakeSwitchedDb> }));
const router = vi.hoisted(() => ({ push: () => undefined, replace: () => undefined, refresh: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/servers/s1/general" }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const A = people.alice;
const B = people.bob;
const SERVER_NAME = "Konrad's secret club";
const publicUser = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });

/** The Worker the page's client talks to, run in this thread over the real handler. */
class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  private terminated = false;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  postMessage(request: Request) {
    if (this.terminated) return;
    void this.handle(request).then((reply) => setTimeout(() => !this.terminated && this.onmessage?.({ data: reply } as MessageEvent<Reply>), 0));
  }
  terminate() {
    this.terminated = true;
  }
}

/** The streams only open: nothing in these tests depends on an event, so each open of the page does its own work. */
class QuietEventSource {
  static CLOSED = 2;
  readyState = 1;
  addEventListener() {}
  close() {}
}

let who: Who = "alice";
const browsers = new Map<string, Browser>();
const mounted: { root: Root; container: HTMLDivElement }[] = [];
/** The switch requests the page sent, and whether the next ones are lost on the way (a tab closed, no network). */
let switches: unknown[] = [];
let lost = false;
/** Holds the switch back until it is let go, and the bodies the page sent to make a channel. */
let held: Promise<void> | null = null;
let made: Record<string, unknown>[] = [];

function pageFetch(person: Who) {
  const e2ee = routeFetch(person);
  return async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.startsWith("/api/e2ee")) return e2ee(url, init as never);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const cut = /^\/api\/servers\/([^/]+)\/e2ee(\/switch)?$/.exec(url);
    if (cut) {
      if (cut[2]) {
        switches.push(JSON.parse(String(init!.body)));
        if (lost) throw new TypeError("Failed to fetch");
        await held;
      }
      const result = await call(cut[2] ? switching.POST : cutover.GET, person, {
        method,
        url: `http://localhost${url}`,
        params: { id: cut[1] },
        headers: { origin: "http://localhost" },
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return json(result.data, result.status);
    }
    if (/\/channels$/.test(url) && method === "POST") {
      made.push(JSON.parse(String(init!.body)));
      return json({ channel: { ...listedRows()[0], id: crypto.randomUUID(), name: "", position: 1 } }, 201);
    }
    if (/\/channels$/.test(url)) return json({ channels: listedRows() });
    if (url.endsWith("/members")) return json({ members: [{ user: publicUser(A), role: "OWNER" }, { user: publicUser(B), role: "GUEST" }] });
    if (url.endsWith("/voice")) return json({ participants: [] });
    if (url.includes("/messages")) return json({ messages: [] });
    return json({});
  };
}

async function engineFor(person: Who): Promise<E2eeEngine> {
  if (!browsers.has(person)) browsers.set(person, newBrowser());
  const browser = browsers.get(person)!;
  return Engine.create({ enabled: true, profile: people[person].id, Mls: await loadModule(), store: browser.store, vault: new Vault(browser.keys), locks: browser.locks, api: new E2eeApi(routeFetch(person)) });
}

/** POST /api/servers as Alice, then Bob joins; answers the new server's id and the id of its general channel. */
async function create(): Promise<{ serverId: string; general: string }> {
  const made = await call(serverList.POST, "alice", { method: "POST", url: "http://localhost/api/servers", headers: { origin: "http://localhost" }, body: { name: SERVER_NAME, isRestricted: false } });
  expect(made.status).toBe(201);
  const serverId = (made.data as { id: string }).id;
  db.current.tables.member.rows.push({ id: "m-bob", userId: B.id, serverId, role: "GUEST" });
  return { serverId, general: db.current.tables.channel.rows.find((c) => c.serverId === serverId)!.id };
}

/** Alice lets Bob in, as her press does: the decision, his devices, and the name key for them. */
async function letBobIn(serverId: string) {
  const alice = await engineFor("alice");
  const [bob] = await alice.people.waiting(serverId, { members: [A.id, B.id] });
  await alice.people.approve(serverId, B.id, bob.key!);
  expect(await alice.people.carryOut(serverId, B.id)).toEqual({ inside: true });
}

const serverRow = () => db.current.servers[0];
const channelRows = () => db.current.tables.channel.rows;
const onWire = (bytes: Buffer | null | undefined) => (bytes ? Buffer.from(bytes).toString("base64url") : null);

/** The channel list as the server sends it. */
const listedRows = () => channelRows().map((c) => ({ id: c.id, name: c.name, nameSealed: onWire(c.nameSealed), position: c.position, topic: null, isPrivate: false, kind: "TEXT" as const, serverId: serverRow().id, createdAt: "2026-12-29T09:00:00.000Z" }));

/** The server's page, drawn from the database as its loader draws it, on that person's own browser. */
async function mount(person: Who) {
  who = person;
  const server = serverRow();
  const me = publicUser(people[person]);
  const sealed = onWire(server.nameSealed);
  const channels = listedRows();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const device = () => E2eeClient.open({ enabled: true, profile: people[person].id, createWorker: () => new InlineWorker(createHandler(() => engineFor(person))) as unknown as Worker });
  await act(async () =>
    root.render(
      <I18nProvider lang="en">
        <DebugProvider>
          <BlocksProvider initial={[]}>
            <DirectProvider>
              <E2eeProvider enabled profile={people[person].id} open={device}>
                <PresenceProvider>
                  <PanelTrack className="server-chat-page has-panels" initial="chat">
                    <EncryptedServerWorkspace
                      serverId={server.id}
                      header={<h1>{sealed ? <ServerNameText plain="" sealed /> : server.name}</h1>}
                      serverNameSealed={sealed}
                      initialChannels={channels}
                      channelId={channels[0].id}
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
        </DebugProvider>
      </I18nProvider>,
    ),
  );
  return async () => {
    await act(async () => root.unmount());
    container.remove();
    mounted.splice(mounted.findIndex((m) => m.root === root), 1);
  };
}

async function settle(until: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (until()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  throw new Error(`Never reached: ${what}\n${document.body.textContent}`);
}
const pause = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 300));
  });
const title = () => document.querySelector(".channel-column h1")?.textContent ?? "";
const listed = () => [...document.querySelectorAll(".channel-column li .channel-name")].map((n) => n.textContent);

/** The database names the server and its channel by their rows' own ids, and holds no typed text. */
function expectSealed() {
  const server = serverRow();
  expect(server.name).toBe(server.id);
  expect(server.nameSealed).toBeTruthy();
  expect(server.e2eeEnabledAt).toBeInstanceOf(Date);
  for (const channel of channelRows()) {
    expect(channel.name).toBe(channel.id);
    expect(channel.nameSealed).toBeTruthy();
  }
  const dump = db.current.dump();
  for (const typed of [SERVER_NAME, "Konrad", "general"]) {
    expect(dump).not.toContain(typed);
    expect(dump).not.toContain(Buffer.from(typed).toString("hex"));
  }
}
function expectReadable() {
  expect(serverRow().name).toBe(SERVER_NAME);
  expect(serverRow().e2eeEnabledAt ?? null).toBeNull();
  expect(channelRows().map((c) => c.name)).toEqual(["general"]);
}

beforeEach(() => {
  // jsdom has no Web Crypto of its own; the device wants the real one
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current = createFakeSwitchedDb();
  db.current.users.push(...Object.values(people));
  // What the create route asks of the database on top of the fake: the count of the owner's servers and the one nested write
  Object.assign(db.current.prisma.server, {
    count: async () => db.current.servers.length,
    create: async ({ data }: { data: Record<string, any> }) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const id = crypto.randomUUID();
      const row = { id, name: data.name, ownerId: data.ownerId, isRestricted: data.isRestricted, nameSealed: null, e2eeEnabledAt: null, legacyPurgedAt: null, description: null, iconId: null, requireApproval: false, createdAt: new Date() };
      db.current.servers.push(row);
      const member = { id: "m-alice", serverId: id, createdAt: new Date(), ...data.members.create };
      db.current.tables.member.rows.push(member);
      const channel = { id: crypto.randomUUID(), serverId: id, nameSealed: null, isPrivate: false, kind: "TEXT", topic: null, createdAt: new Date(), ...data.channels.create };
      db.current.tables.channel.rows.push(channel);
      return { ...row, owner: A, members: [{ ...member, user: A }], channels: [channel], invites: [] };
    },
  });
  browsers.clear();
  switches = [];
  lost = false;
  held = null;
  made = [];
  router.refresh.mockReset();
  vi.stubGlobal("EventSource", QuietEventSource);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => pageFetch(who)(input, init));
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a server made while the encryption is on", () => {
  it("has its name and its channel's name sealed by the owner's first open, with nothing pressed, and members read them", async () => {
    await provision(await engineFor("alice"));
    await provision(await engineFor("bob"));
    await create();

    const close = await mount("alice");
    await settle(() => router.refresh.mock.calls.length > 0, "the switch");
    expectSealed();
    expect(switches).toEqual([{ emptyOnly: true, names: expect.any(Object) }]);
    expect(db.current.audit.map((a) => [a.action, a.actorId])).toEqual([["E2EE_SWITCH", A.id]]);
    // The header never falls back to the placeholder while the page reads its data again
    expect(title()).toBe(SERVER_NAME);
    await close();

    await letBobIn(serverRow().id);
    // The member's page takes the key from the group and draws both names
    const closeBob = await mount("bob");
    await settle(() => title() === SERVER_NAME && listed().join() === "general", "the member's names");
    await closeBob();

    // Opening the sealed server again asks for nothing
    await mount("alice");
    await settle(() => title() === SERVER_NAME && listed().join() === "general", "the owner's names");
    await pause();
    expect(switches).toHaveLength(1);
  });

  it("is finished at the owner's next open when the page closed before the switch reached the server", async () => {
    await provision(await engineFor("alice"));
    await provision(await engineFor("bob"));
    await create();

    lost = true;
    const close = await mount("alice");
    await settle(() => switches.length === 1, "the try");
    await pause();
    await close();
    expectReadable();

    lost = false;
    const again = await mount("alice");
    await settle(() => router.refresh.mock.calls.length > 0, "the switch");
    expectSealed();
    await again();
    await letBobIn(serverRow().id);

    await mount("bob");
    await settle(() => title() === SERVER_NAME && listed().join() === "general", "the member's names");
  });

  /** The owner opens "Add a channel", types a name and presses Create. */
  async function addChannel(name: string) {
    await act(async () => document.querySelector<HTMLElement>('button[aria-label="Add a channel"]')!.click());
    const field = document.querySelector<HTMLInputElement>("#new-channel-name")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, name);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => document.querySelector("form.channel-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  }

  it("takes a channel made right after the sealing, before the page has read its data again, with a sealed name", async () => {
    await provision(await engineFor("alice"));
    await create();
    await mount("alice");
    // The page's data is never read again here, so it still says that the server has a readable name
    await settle(() => router.refresh.mock.calls.length > 0, "the switch");
    await addChannel("second");
    await settle(() => made.length > 0, "the channel");
    expect(made).toEqual([{ id: expect.any(String), sealedName: expect.any(String), kind: "TEXT" }]);
  });

  it("lets a channel made during the sealing wait for it, and sends no readable name", async () => {
    await provision(await engineFor("alice"));
    await create();
    let go = () => {};
    held = new Promise((resolve) => (go = resolve));
    await mount("alice");
    await settle(() => switches.length === 1, "the switch on its way");
    await addChannel("second");
    await pause();
    expect(made).toEqual([]);
    go();
    await settle(() => made.length > 0, "the channel");
    expect(made).toEqual([{ id: expect.any(String), sealedName: expect.any(String), kind: "TEXT" }]);
  });

  it("waits while the owner has no identity on any device, and is sealed at the open that has one", async () => {
    await create();

    const close = await mount("alice");
    await settle(() => !!document.querySelector(".channel-column h1") && document.body.textContent!.includes("recovery key"), "the set-up screen");
    await pause();
    expect(switches).toEqual([]);
    expectReadable();
    await close();

    browsers.clear();
    await provision(await engineFor("alice"));
    await mount("alice");
    await settle(() => router.refresh.mock.calls.length > 0, "the switch");
    expectSealed();
  });

  it("is not sealed by a member's open: only the owner's device switches it", async () => {
    await provision(await engineFor("alice"));
    await provision(await engineFor("bob"));
    await create();

    await mount("bob");
    await settle(() => document.body.textContent!.length > 0 && listed().length === 1, "the member's page");
    await pause();
    expect(switches).toEqual([]);
    expectReadable();
  });
});
