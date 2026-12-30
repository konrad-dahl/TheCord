// A preview with one rigged client (src/lib/e2ee/builds.ts): two members' devices are the real ones (the wasm engine behind the page's
// own client) over the real routes. Each client puts its pinned build into the server's encrypted group; the honest member's screen
// shows a warning when the other's report is signed by another key or is not the build it pinned, names that member, and clears it
// when the report matches. Nothing is polled: the report arrives on the stream's content-free event, as any message does.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, letIn } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { setBuildPinFrom } from "@/lib/build-pin";
import type { BuildPin } from "@/lib/build-pin";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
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
const publicUser = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });
/** The channel list as the server sends it (this server was never switched, so the names are plain). */
const NAMES: Record<string, string> = { [GENERAL]: "general", [RANDOM]: "random" };
let CHANNELS: RealtimeChannel[] = [];

// ---- what stands in for the browser ----

/** The Worker the page's client talks to, run in this thread over the real handler. */
class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  /** Milliseconds a device call takes to come back, by method: a real worker is never as quick as a function call. */
  static slow: Record<string, number> = {};
  postMessage(request: Request) {
    const lag = InlineWorker.slow[request.method] ?? 0;
    void (lag ? new Promise((r) => setTimeout(r, lag)).then(() => this.handle(request)) : this.handle(request)).then((reply) => setTimeout(() => this.onmessage?.({ data: reply } as MessageEvent<Reply>), 0));
  }
  terminate() {}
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

/** The plaintext half of the server, as far as the screens ask it. */
const plaintext = {
  legacy: [] as { id: string; content: string; author: { id: string; name: string; avatarId: null }; sentAt: string }[],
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
    if (url.startsWith(`/api/servers/${S}/channels/${GENERAL}/messages`) && method === "GET") {
      return json({ messages: plaintext.legacy.map((m) => ({ ...m, clientId: m.id, status: "SENT", sequence: 1, serverId: S, channelId: GENERAL, createdAt: m.sentAt, member: null, editedAt: null, attachments: [], reactions: [] })) });
    }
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
        <DebugProvider>
          <BlocksProvider initial={[]}>
            <DirectProvider initialUnread={0}>
              <E2eeProvider enabled profile={people[person].id} open={openDevice(person, browser)}>
                <PresenceProvider>
                  <PanelTrack className="server-chat-page has-panels" initial="chat">
                    <EncryptedServerWorkspace
                      key={options.channel ?? GENERAL}
                      serverId={S}
                      header={<h1>The crew</h1>}
                      initialChannels={CHANNELS}
                      channelId={options.channel ?? GENERAL}
                      currentMember={{ id: `member-${person}`, role: person === "alice" ? "OWNER" : "GUEST", user: me }}
                      isRestricted={false}
                      initialMembers={[publicUser(A), publicUser(B)]}
                      initialRoles={{ [A.id]: "OWNER", [B.id]: "GUEST" }}
                      initialUnread={{}}
                      otherMentions={0}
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
const composer = () => document.querySelector<HTMLTextAreaElement>("textarea.message-input-field");

/** Each person's first device, made the way a screen leaves it (the identity is set up, the device is ready). */
async function provisionBoth() {
  for (const person of ["alice", "bob"] as const) {
    browsers.set(person, newBrowser());
    await provision(await engineFor(person, browsers.get(person)!));
  }
}

const warning = () => document.querySelector<HTMLElement>("[data-build-warning]");
const warnedKinds = () => [...document.querySelectorAll("[data-build-warning-kind]")].map((n) => n.getAttribute("data-build-warning-kind"));

/** The build the honest client's service worker pinned (sequence 10 of the owner's key), and the one a rigged client reports. */
const hashOf = (letter: string) => "sha384-" + Buffer.alloc(48, letter.charCodeAt(0)).toString("base64");
const HONEST: BuildPin = { sequence: 10, hash: hashOf("m"), key: hashOf("k") };
const RIGGED: BuildPin = { sequence: 10, hash: hashOf("e"), key: hashOf("x") };

/** The server's group with both devices in it, as the owner's device leaves it (no names are sealed here). */
async function grouped() {
  const alice = await engineFor("alice", browsers.get("alice")!);
  await alice.open();
  const { groupId } = await alice.createGroup(S);
  await letIn(alice, groupId, B.id);
  CHANNELS = Object.keys(NAMES).map((id, position) => ({ id, name: NAMES[id], position, topic: null, isPrivate: false, kind: "TEXT", serverId: S, createdAt: "2026-12-14T09:00:00.000Z" }));
  for (const c of CHANNELS) db.current.tables.channel.rows.push({ id: c.id, serverId: S, name: c.name, isPrivate: false });
  // Bob's device, the one a rigged client is: in the group, with no page of its own
  const rigged = await engineFor("bob", browsers.get("bob")!);
  await rigged.open();
  await rigged.joinWelcomesNow();
  await rigged.channels.open(S);
  return { alice, rigged, groupId };
}

beforeEach(() => {
  // jsdom has no Web Crypto of its own; the device wants the real one
  vi.stubGlobal("crypto", webcrypto);
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: S, role: "OWNER" }, { id: "m2", userId: B.id, serverId: S, role: "GUEST" });
  browsers.clear();
  plaintext.legacy = [];
  plaintext.requests = [];
  plaintext.files.clear();
  plaintext.sent = [];
  setBuildPinFrom(HONEST);
  vi.stubGlobal("EventSource", BusEventSource);
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => pageFetch(who)(input, init));
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  setBuildPinFrom(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("clients that check each other's build in the encrypted group", () => {
  it("shows the honest member a warning naming the member whose client reports a build signed by another key, with no action from anyone", async () => {
    await provisionBoth();
    const { rigged, groupId } = await grouped();

    const alice = await mount("alice");
    await settle(() => !!composer(), "the honest member's device in the group");
    // Both run what the owner signed so far: the page says nothing
    await rigged.builds.publish(groupId, HONEST);
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    expect(warning()).toBeNull();

    // The rigged client reports a build another key signed: the open page takes it from the stream's event and warns, with no reload
    await rigged.builds.publish(groupId, RIGGED);
    await settle(() => !!warning(), "the warning on the honest member's screen");
    expect(warning()?.getAttribute("role")).toBe("alert");
    expect(warning()?.textContent).toContain(dictionary.en.buildCheck.title);
    expect(warning()?.textContent).toContain(B.name);
    expect(warnedKinds()).toEqual(["key"]);
    expect(text()).not.toContain(A.name + ": running");

    // The honest client told the group its own build too: the rigged device reads it and compares it with the build it claims
    await rigged.channels.receive(S);
    expect((await rigged.builds.warnings(S, RIGGED)).map((w) => [w.userId, w.kind])).toEqual([[A.id, "key"]]);
    expect((await rigged.builds.warnings(S, HONEST)).map((w) => w.userId)).toEqual([]);

    // The member's client reports the pinned build again: the warning goes
    await rigged.builds.publish(groupId, HONEST);
    await settle(() => !warning(), "the warning gone once the report matches");
    await alice.unmount();
  });

  it("warns of an unknown build (same sequence, another manifest) and, in the page's own words, of a lower one", async () => {
    await provisionBoth();
    const { rigged, groupId } = await grouped();
    await mount("alice");
    await settle(() => !!composer(), "the device in the group");

    await rigged.builds.publish(groupId, { ...HONEST, hash: hashOf("e") });
    await settle(() => warnedKinds().join() === "unknown", "the unknown build");
    expect(warning()?.getAttribute("role")).toBe("alert");
    expect(text()).toContain(dictionary.en.buildCheck.unknown(B.name));

    await rigged.builds.publish(groupId, { sequence: 7, hash: hashOf("o"), key: HONEST.key });
    await settle(() => warnedKinds().join() === "behind", "the lower build");
    // An older build under the owner's key may only be out of date: a note, not an alert
    expect(warning()?.getAttribute("role")).toBe("status");
    expect(text()).toContain(dictionary.en.buildCheck.behind(B.name));
  });

  it("compares nothing and sends nothing while this client has no pinned build", async () => {
    await provisionBoth();
    const { rigged, groupId } = await grouped();
    setBuildPinFrom(null);
    await mount("alice");
    await settle(() => !!composer(), "the device in the group");
    await rigged.builds.publish(groupId, RIGGED);
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(warning()).toBeNull();
    // Nothing the page sent: the rigged device finds no report of the owner's
    await rigged.channels.receive(S);
    expect(await rigged.builds.warnings(S, RIGGED)).toEqual([]);

    // The worker pins a build later (the page is told): the page now sends it and compares
    await act(async () => setBuildPinFrom(HONEST));
    await settle(() => !!warning(), "the warning once a build is pinned");
    await rigged.channels.receive(S);
    expect((await rigged.builds.warnings(S, RIGGED)).map((w) => w.userId)).toEqual([A.id]);
  });

  it("words the warning in Swedish as well", async () => {
    await provisionBoth();
    const { rigged, groupId } = await grouped();
    await mount("alice", { lang: "sv" });
    await settle(() => !!composer(), "the device in the group");
    await rigged.builds.publish(groupId, RIGGED);
    await settle(() => !!warning(), "the warning");
    expect(warning()?.textContent).toContain(dictionary.sv.buildCheck.title);
    expect(warning()?.textContent).toContain(dictionary.sv.buildCheck.key(B.name));
  });
});
